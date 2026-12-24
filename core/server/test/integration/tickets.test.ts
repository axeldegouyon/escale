import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { eventOf, TestServer, type Loose } from '../helpers/server.ts';
import { publishAgent } from '../helpers/tools.ts';

let server: TestServer;
let support = '';
before(async () => {
  server = await TestServer.start();
  await server.connectLlm();
  await server.connectEmail();
  support = await server.staff('Ann');
  await server.drain();
});
after(async () => {
  try {
    assert.deepEqual(await server.failedJobs(), []);
  } finally {
    await server.stop();
  }
});
beforeEach(() => {
  server.llm.reset();
  server.smtp.emails.length = 0;
});

const NEW = { category: 'order', subject: 'Lost parcel', description: 'It never came.' };
async function open(customer = 'c1', body: object = NEW): Promise<Loose> {
  return server.ok('createTicket', { token: await server.customer(customer), body });
}
const read = (token: string, id: string) => server.ok('getTicket', { token, path: { id } });
const reply = (token: string, id: string, body: string, more = {}) =>
  server.ok('replyToTicket', { token, path: { id }, body: { body, ...more } });
const setStatus = (token: string, id: string, status: string) =>
  server.call('setTicketStatus', { token, path: { id }, body: { status } });
const staffIdOf = async (token: string) => (await server.ok('getMe', { token })).id as string;

describe('a ticket', () => {
  test('keeps the message, shows its number, and is told to the staff once', async () => {
    const ticket = await open();
    assert.match(ticket.label, /^[A-Z]+-\d+$/);
    assert.equal(ticket.staff, undefined, 'the customer does not see the part of the staff');
    const { messages } = await read(await server.customer('c1'), ticket.id);
    assert.equal(messages[0].body, 'It never came.');
    await server.drain();
    const told = server.smtp.emails.filter((email) => email.to.includes('ann@example.com'));
    assert.equal(told.length, 1);
    assert.ok(told[0]!.raw.includes(ticket.label));
  });

  test('refuses a description that is too long and an unknown category', async () => {
    const token = await server.customer('c1');
    const long = { ...NEW, description: 'x'.repeat(10_001) };
    const problem = await server.fails(400, 'createTicket', { token, body: long });
    assert.ok(problem.fields?.['description']);
    await server.fails(400, 'createTicket', { token, body: { ...NEW, category: 'nothing' } });
  });

  test('belongs to one customer only', async () => {
    const ticket = await open();
    const token = await server.customer('c2');
    const path = { id: ticket.id };
    await server.fails(404, 'getTicket', { token, path });
    await server.fails(404, 'replyToTicket', { token, path, body: { body: 'Hi' } });
    await server.fails(404, 'setTicketStatus', { token, path, body: { status: 'solved' } });
    await server.fails(404, 'rateTicket', { token, path, body: { helpful: true } });
    const { items } = await server.ok('listTickets', { token });
    assert.ok(!items.some((item: Loose) => item.id === ticket.id));
    const followed = await server.send('followTicket', { token, path });
    const text = await followed.text();
    assert.ok(followed.status === 404 || text.includes('not_found'));
  });
});

describe('the exchange with the staff', () => {
  test('replies move the state, and those within two minutes share one email', async () => {
    const ticket = await open();
    await server.drain();
    server.smtp.emails.length = 0;
    await reply(support, ticket.id, 'We look at it.');
    await reply(support, ticket.id, 'It comes tomorrow.');
    const customer = await server.customer('c1');
    assert.equal((await read(customer, ticket.id)).ticket.status, 'waiting_for_customer');
    await server.drain();
    assert.equal(server.smtp.emails.length, 0);
    await server.drain('email.ticket_reply');
    const emails = server.smtp.emails.filter((email) => email.to.includes('c1@example.com'));
    assert.equal(emails.length, 1);
    await reply(customer, ticket.id, 'Thank you');
    assert.equal((await read(customer, ticket.id)).ticket.status, 'open');
  });

  test('an internal note is for the staff only', async () => {
    const ticket = await open();
    await reply(support, ticket.id, 'This customer is angry', { internal: true });
    const seen = JSON.stringify(await read(await server.customer('c1'), ticket.id));
    assert.ok(!seen.includes('angry'));
    assert.ok(JSON.stringify(await read(support, ticket.id)).includes('angry'));
  });

  test('the staff assigns, sorts and finds tickets', async () => {
    const ticket = await open('c7', { ...NEW, subject: 'Zebra umbrella' });
    const staffId = await staffIdOf(support);
    await server.ok('assignTicket', { token: support, path: { id: ticket.id }, body: { staffId } });
    const list = async (query: Record<string, string>) =>
      (await server.ok('listTickets', { token: support, query })).items.map(
        (item: Loose) => item.id,
      );
    assert.deepEqual(await list({ assignee: 'me' }), [ticket.id]);
    assert.deepEqual(await list({ q: 'zebra' }), [ticket.id]);
    assert.deepEqual(await list({ q: ticket.label }), [ticket.id]);
    assert.ok(!(await list({ assignee: 'none', limit: '100' })).includes(ticket.id));
    const waiting = (await server.ok('listTickets', { token: support, query: { tab: 'waiting' } }))
      .items as Loose[];
    const times = waiting.map((item) => item.staff.waitingSince);
    assert.deepEqual(times, times.toSorted());
    const first = await server.ok('listTickets', { token: support, query: { limit: '2' } });
    const next = await server.ok('listTickets', {
      token: support,
      query: { limit: '2', cursor: first.nextCursor },
    });
    assert.ok(!next.items.some((item: Loose) => item.id === first.items[0].id));
  });

  test('a page that follows the ticket learns that something changed, without its content', async () => {
    const ticket = await open();
    const response = await server.send('followTicket', {
      token: await server.customer('c1'),
      path: { id: ticket.id },
    });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    assert.match(decoder.decode((await reader.read()).value), /open/);
    await reply(support, ticket.id, 'Something secret');
    const update = decoder.decode((await reader.read()).value);
    assert.match(update, /event: update/);
    assert.ok(update.includes(ticket.id) && !update.includes('secret'));
    await reader.cancel();
  });

  test('a saved reply is filled for the ticket', async () => {
    const ticket = await open();
    const saved = await server.ok('createSavedReply', {
      token: support,
      body: { title: 'Hello', body: 'Hi {{customer_name}} ({{ticket_number}})', language: 'en' },
    });
    const { body } = await server.ok('renderSavedReply', {
      token: support,
      path: { id: saved.id },
      body: { ticketId: ticket.id },
    });
    assert.equal(body, `Hi c1 (${ticket.label})`);
  });
});

describe('the life of a ticket', () => {
  test('it is rated once solved, and reopened within the time', async () => {
    const ticket = await open();
    const customer = await server.customer('c1');
    const path = { id: ticket.id };
    await server.fails(409, 'rateTicket', { token: customer, path, body: { helpful: true } });
    assert.equal((await setStatus(support, ticket.id, 'solved')).body.status, 'solved');
    await server.ok('rateTicket', { token: customer, path, body: { helpful: false } });
    await server.ok('rateTicket', { token: customer, path, body: { helpful: true } });
    assert.equal((await read(customer, ticket.id)).rating.helpful, true);
    const { rows } = await server.pool.query(
      `SELECT sum(value)::int AS total FROM report_counters WHERE metric = 'ratings'`,
    );
    assert.equal(rows[0].total, 1, 'a changed opinion is still one opinion');
    assert.equal((await setStatus(customer, ticket.id, 'open')).body.status, 'open');
  });

  test('a state that is not allowed is refused', async () => {
    const ticket = await open();
    const customer = await server.customer('c1');
    assert.equal((await setStatus(customer, ticket.id, 'closed')).status, 409);
    assert.equal((await setStatus(support, ticket.id, 'closed')).status, 409);
    await setStatus(support, ticket.id, 'solved');
    await setStatus(support, ticket.id, 'closed');
    assert.equal((await setStatus(support, ticket.id, 'solved')).status, 409);
  });

  test('without an answer it is solved, then closed; a late reopening makes a linked one', async () => {
    const ticket = await open('c8');
    await reply(support, ticket.id, 'Is it fine now?');
    // A message Escale writes itself is no reply: it must not put the deadline off for ever
    server.clock.advance({ hours: 1 });
    await server.pool.query(
      `INSERT INTO ticket_messages (id, ticket_id, author_kind, visibility, origin, body, created_at)
       VALUES (gen_random_uuid(), $1, 'support', 'public', 'system', 'Refund done', $2)`,
      [ticket.id, server.clock.now()],
    );
    await server.advance({ days: 8 });
    await server.drain('ticket.autosolve');
    support = (
      await server.ok('signInStaff', {
        body: { email: 'ann@example.com', password: 'correct horse battery' },
      })
    ).tokens.accessToken;
    const solved = await read(support, ticket.id);
    assert.equal(solved.ticket.status, 'solved');
    assert.equal(solved.ticket.staff.solvedBy, 'system');
    await server.drain();
    assert.ok(server.smtp.emails.some((email) => email.to.includes('c8@example.com')));
    await server.advance({ days: 8 });
    await server.drain('ticket.close');
    const customer = await server.customer('c8');
    assert.equal((await read(customer, ticket.id)).ticket.status, 'closed');
    // The category may have been turned off since: the request still gets through
    await server.pool.query(`UPDATE ticket_categories SET active = false WHERE key = 'order'`);
    const again = (await setStatus(customer, ticket.id, 'open')).body;
    await server.pool.query(`UPDATE ticket_categories SET active = true WHERE key = 'order'`);
    assert.notEqual(again.id, ticket.id);
    assert.equal(again.previousTicketId, ticket.id);
    support = (
      await server.ok('signInStaff', {
        body: { email: 'ann@example.com', password: 'correct horse battery' },
      })
    ).tokens.accessToken;
  });

  test('it is overdue once, until somebody answers', async () => {
    await server.ok('updateGeneralSettings', {
      token: server.admin,
      body: { ticketOverdueHours: 1 },
    });
    const ticket = await open('c9');
    await server.drain();
    server.smtp.emails.length = 0;
    server.clock.advance({ minutes: 61 });
    await server.drain('ticket.overdue');
    await server.drain();
    await server.advance({});
    const overdue = await read(server.admin, ticket.id);
    assert.equal(overdue.ticket.staff.overdue, true);
    const counts = await server.ok('getInboxCounts', { token: server.admin });
    assert.ok(counts.overdue >= 1);
    const told = server.smtp.emails.filter((email) => email.to.includes('ada@example.com'));
    assert.equal(told.filter((email) => email.raw.includes(ticket.label)).length, 1);
    await reply(server.admin, ticket.id, 'Sorry for the wait');
    assert.equal((await read(server.admin, ticket.id)).ticket.staff.overdue, false);
  });

  test('two tickets of one customer are merged, never those of two customers', async () => {
    const [first, second, foreign] = [await open('m1'), await open('m1'), await open('m2')];
    const merge = (id: string, intoId: string) =>
      server.call('mergeTicket', { token: server.admin, path: { id }, body: { intoId } });
    assert.ok((await merge(first.id, foreign.id)).status >= 400);
    assert.equal((await merge(second.id, first.id)).status, 200);
    const customer = await server.customer('m1');
    const merged = await read(customer, first.id);
    assert.equal(merged.messages.filter((item: Loose) => item.body === NEW.description).length, 2);
    // The old number leads to the ticket that is left
    assert.equal((await read(customer, second.id)).ticket.id, first.id);
    const [over, late] = [await open('m1'), await open('m1')];
    await setStatus(server.admin, over.id, 'solved');
    await setStatus(server.admin, over.id, 'closed');
    assert.equal((await merge(late.id, over.id)).status, 409, 'nobody can answer there');
  });

  test('a merged ticket goes at the end of its retention, like the others', async () => {
    const [kept, merged] = [await open('m3'), await open('m3')];
    await server.ok('mergeTicket', {
      token: server.admin,
      path: { id: merged.id },
      body: { intoId: kept.id },
    });
    await server.pool.query(
      `UPDATE tickets SET closed_at = now() - interval '20 years' WHERE id = $1`,
      [merged.id],
    );
    await server.drain('nightly');
    const { rows } = await server.pool.query('SELECT id FROM tickets WHERE id = ANY($1)', [
      [kept.id, merged.id],
    ]);
    assert.deepEqual(
      rows.map((row: Loose) => row.id),
      [kept.id],
    );
  });
});

describe('the files', () => {
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );

  test('a file is checked, attached, and opened by its owner through a short link', async () => {
    const token = await server.customer('c1');
    const file = await server.ok('uploadAttachment', { token, file: { name: 'a.png', data: PNG } });
    const ticket = await open('c1', { ...NEW, attachmentIds: [file.id] });
    assert.equal((await read(token, ticket.id)).attachments[0].fileName, 'a.png');
    const other = await server.customer('c2');
    await server.fails(404, 'createFileLink', { token: other, path: { id: file.id } });
    const { path } = await server.ok('createFileLink', { token, path: { id: file.id } });
    const opened = await server.app.router.request(path);
    assert.equal(opened.status, 200);
    assert.deepEqual(Buffer.from(await opened.arrayBuffer()), PNG);
    assert.equal(opened.headers.get('x-content-type-options'), 'nosniff');
    server.clock.advance({ minutes: 6 });
    assert.ok((await server.app.router.request(path)).status >= 400);
    await server.advance({});
  });

  test('a wrong type, a false extension or a size over the limit is refused', async () => {
    const token = await server.customer('c1');
    const upload = (name: string, data: Buffer | string) =>
      server.call('uploadAttachment', { token, file: { name, data } });
    assert.equal((await upload('run.exe', 'MZ')).status, 400);
    assert.equal((await upload('page.html', '<script>1</script>')).status, 400);
    assert.equal((await upload('false.pdf', PNG)).status, 400);
    assert.equal((await upload('big.txt', 'x'.repeat(10_500_000))).status, 413);
    assert.equal((await upload('../../notes.txt', 'hello')).body.fileName, 'notes.txt');
  });

  test('a file that joins no ticket is deleted after a day', async () => {
    const token = await server.customer('c1');
    const file = await server.ok('uploadAttachment', { token, file: { name: 'b.png', data: PNG } });
    server.clock.advance({ hours: 25 });
    await server.drain('attachment.expire');
    await server.advance({});
    await server.fails(404, 'createFileLink', {
      token: await server.customer('c1'),
      path: { id: file.id },
    });
  });
});

describe('the agent on tickets', () => {
  const jobs = () => server.drain();

  test('it answers alone in the categories it was given, and is marked as an AI', async () => {
    await publishAgent(server, 'customer', () => ({ autonomousTicketCategories: ['technical'] }));
    server.llm.respond(() => ({ text: 'Restart the app.' }));
    const ticket = await open('t1', { ...NEW, category: 'technical' });
    await jobs();
    const { messages } = await read(await server.customer('t1'), ticket.id);
    assert.equal(messages.at(-1).body, 'Restart the app.');
    assert.equal(messages.at(-1).author, 'ai_agent');
    assert.equal(messages.at(-1).aiGenerated, true);
  });

  test('elsewhere it writes a draft that only the staff sees, edits and sends', async () => {
    const token = (
      await server.ok('signInStaff', {
        body: { email: 'ann@example.com', password: 'correct horse battery' },
      })
    ).tokens.accessToken;
    server.llm.respond(() => ({ text: 'We could refund you.' }));
    const ticket = await open('t2', { ...NEW, category: 'billing' });
    await jobs();
    const customer = await server.customer('t2');
    assert.ok(!JSON.stringify(await read(customer, ticket.id)).includes('could refund'));
    const draft = (await read(token, ticket.id)).messages.find((item: Loose) => item.draft);
    assert.equal(draft.body, 'We could refund you.');
    await server.ok('sendDraft', {
      token,
      path: { id: ticket.id, messageId: draft.id },
      body: { body: 'We will refund you.' },
    });
    const { messages } = await read(customer, ticket.id);
    assert.equal(messages.at(-1).body, 'We will refund you.');
    assert.equal(messages.at(-1).author, 'support');
  });

  test('a customer goes on with a ticket from the chat', async () => {
    const ticket = await open('t3');
    const chat = await server.chat(await server.customer('t3'), { ticketId: ticket.id });
    server.llm.plan({ text: 'It is on its way.' });
    eventOf(await chat.send('Any news?'), 'message');
    assert.match(JSON.stringify(server.llm.calls.at(-1)), /never came/);
    const { messages } = await read(await server.customer('t3'), ticket.id);
    assert.ok(messages.some((item: Loose) => item.body === 'Any news?'));
  });
});

test('the email log tells what was sent, and a failure ends as failed', async () => {
  server.smtp.failing = true;
  await open('e1');
  await server.drain();
  for (let index = 0; index < 6; index += 1) await server.drain('email.send');
  const { items } = await server.ok('listEmails', {
    token: server.admin,
    query: { status: 'failed' },
  });
  assert.ok(items.length > 0);
  server.smtp.failing = false;
  await server.pool.query(`DELETE FROM jobs WHERE kind = 'email.send'`);
});

test('a visitor leaves a message, sent to the staff with their address', async () => {
  const token = await server.visitor();
  server.smtp.emails.length = 0;
  const body = { email: 'visitor@example.org', message: 'Do you ship to Spain?' };
  await server.ok('contactSupport', { token, body });
  await server.drain();
  const email = server.smtp.emails.find((item) => item.raw.includes('Do you ship to Spain?'));
  assert.match(email!.raw, /Reply-To:.*visitor@example\.org/i);
});
