import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { eventOf, TestServer, type Loose } from '../helpers/server.ts';
import { publishAgent } from '../helpers/tools.ts';

let server: TestServer;
let collectionId = '';
let providerId = '';
let key = '';
before(async () => {
  server = await TestServer.start();
  providerId = await server.connectLlm('agent', 'guard', 'summary', 'embedding');
  await server.connectEmail();
  key = (
    await server.ok('createApiKey', {
      token: server.admin,
      body: { name: 'Import', scopes: ['knowledge:write'] },
    })
  ).secret;
  collectionId = (await server.ok('createCollection', { token: key, body: { name: 'Help' } })).id;
  await publishAgent(server, 'customer', () => ({ collectionIds: [collectionId] }));
});
after(async () => {
  try {
    assert.deepEqual(await server.failedJobs(), []);
  } finally {
    await server.stop();
  }
});
beforeEach(() => server.llm.reset());

const write = async (...documents: object[]) => {
  const { items } = await server.ok('saveDocuments', {
    token: key,
    body: {
      documents: documents.map((item) => ({
        collectionId,
        language: 'en',
        status: 'published',
        ...item,
      })),
    },
  });
  await server.drain();
  return items as Loose[];
};
const search = async (query: string, language = 'en', collectionIds = [collectionId]) =>
  (
    await server.ok('searchKnowledge', {
      token: server.admin,
      body: { query, language, collectionIds },
    })
  ).passages as Loose[];
const ask = (query: string) => ({ calls: [{ name: 'search_knowledge', args: { query } }] });

describe('documents', () => {
  test('are found by their words and their meaning, in the language of the reader', async () => {
    await write(
      {
        externalRef: 'returns',
        title: 'Returning a product',
        body: '# Delay\n\nYou have 30 days to return a product.',
      },
      {
        ...{ externalRef: 'returns', language: 'fr', title: 'Retourner un produit' },
        body: 'Vous avez 30 jours pour retourner un produit.',
      },
      { title: 'Delivery', body: 'We deliver in three days.' },
    );
    const [first] = await search('return a product');
    assert.equal(first!['title'], 'Returning a product');
    assert.ok(first!['score'] > 0);
    const [french] = await search('retourner un produit', 'fr');
    assert.match(french!['content'], /30 jours/);
  });

  test('are replaced by their external reference, not doubled', async () => {
    await write({ externalRef: 'hours', title: 'Opening hours', body: 'Open from 9 to 17.' });
    await write({ externalRef: 'hours', title: 'Opening hours', body: 'Open from 8 to 20.' });
    const found = (await search('opening hours')).filter((item) => item.title === 'Opening hours');
    assert.equal(found.length, 1);
    assert.match(found[0].content, /8 to 20/);
  });

  test('leave the search once unpublished', async () => {
    const [document] = await write({ title: 'Zeppelin tours', body: 'Fly with a zeppelin.' });
    assert.equal((await search('zeppelin'))[0].title, 'Zeppelin tours');
    await server.ok('updateDocument', {
      token: key,
      path: { id: document!.id },
      body: { status: 'draft' },
    });
    assert.ok(!(await search('zeppelin')).some((item) => item.title === 'Zeppelin tours'));
  });

  test('come from HTML without its scripts', async () => {
    const body =
      '<h1>Care</h1><p>Wash <b>cold</b></p><script>alert(1)</script><a href="javascript:x">y</a>';
    const [saved] = await write({ title: 'Care', body, format: 'html' });
    const document = await server.ok('getDocument', { token: key, path: { id: saved!.id } });
    assert.match(document.body, /# Care/);
    assert.ok(!/script|javascript/.test(document.body));
  });
});

describe('the agent', () => {
  test('answers from the documents of its collections, and names its source', async () => {
    const chat = await server.chat(await server.customer('c1'));
    server.llm.plan(ask('return a product'), { text: 'You have 30 days.' });
    const events = await chat.send('Can I return it?');
    const { last } = server.llm.calls.at(-1)!;
    assert.match(last, /30 days to return/);
    const sources = eventOf(events, 'message')['sources'] as Loose[];
    assert.equal(sources[0].title, 'Returning a product');
  });

  test('of the visitors does not see a collection it was not given', async () => {
    const chat = await server.chat(await server.visitor());
    server.llm.plan(ask('return a product'), { text: 'I do not know.' });
    await chat.send('Can I return it?');
    assert.ok(!server.llm.calls.at(-1)!.last.includes('30 days to return'));
  });

  test('leaves a gap when nothing answers, without the personal details of the question', async () => {
    const chat = await server.chat(await server.customer('c1'));
    server.llm.plan(ask('quantum warranty for joe@example.com'), { text: 'I do not know.' });
    await chat.send('A strange question');
    const { items } = await server.ok('listGaps', { token: server.admin });
    const gap = items.find((item: Loose) => item.query.includes('quantum'));
    assert.ok(gap);
    assert.ok(!gap.query.includes('joe@example.com'));
  });
});

test('the night turns a ticket solved by a person into a suggestion, never published alone', async () => {
  const token = await server.customer('c2');
  const ticket = await server.ok('createTicket', {
    token,
    body: { category: 'other', subject: 'Voltage', description: 'Does the lamp work in Japan?' },
  });
  await server.ok('replyToTicket', {
    token: server.admin,
    path: { id: ticket.id },
    body: { body: 'Yes, the lamp takes from 100 to 240 volts.' },
  });
  await server.ok('setTicketStatus', {
    token: server.admin,
    path: { id: ticket.id },
    body: { status: 'solved' },
  });
  server.llm.structure((name, input) => {
    if (/volts/.test(input) && name !== 'classification') {
      return {
        useful: true,
        title: 'Voltage',
        body: 'The lamp takes 100 to 240 volts.',
        topics: [],
      };
    }
    return undefined;
  });
  await server.drain('nightly');
  const { items } = await server.ok('listSuggestions', { token: server.admin });
  const suggestion = items.find((item: Loose) => item.sourceTicketId === ticket.id);
  assert.ok(suggestion, JSON.stringify(server.llm.structuredCalls.map((item) => item.name)));
  assert.ok(!(await search('voltage lamp')).some((item) => item.title === 'Voltage'));
  const document = await server.ok('acceptSuggestion', {
    token: server.admin,
    path: { id: suggestion.id },
    body: { status: 'published' },
  });
  assert.equal(document.status, 'published');
});

test('a new embedding model builds a new index while the old one answers', async () => {
  await server.ok('setTaskModel', {
    token: server.admin,
    path: { task: 'embedding' },
    body: { providerId, model: 'fake-embedding-2', inputPriceMicros: 1, outputPriceMicros: null },
  });
  assert.equal((await server.ok('getIndexStatus', { token: server.admin })).outdated, true);
  await server.ok('rebuildIndex', { token: server.admin });
  assert.ok((await search('return a product')).length > 0);
  await server.drain();
  const status = await server.ok('getIndexStatus', { token: server.admin });
  assert.equal(status.active.model, 'fake-embedding-2');
  assert.equal(status.outdated, false);
  assert.ok((await search('return a product')).length > 0);
});

test('a source is a web address, never a script', async () => {
  for (const sourceUrl of ['javascript:alert(1)', 'data:text/html,x']) {
    const document = { collectionId, language: 'en', title: 'T', body: 'B', sourceUrl };
    await server.fails(400, 'saveDocuments', { token: key, body: { documents: [document] } });
  }
});
