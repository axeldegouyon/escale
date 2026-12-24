import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { HostApp } from '../helpers/host-app.ts';
import { HOST_SECRET, TestServer, type Loose } from '../helpers/server.ts';

const EMAIL_SECRET = 'the-secret-of-the-email-service-of-the-store';
let server: TestServer;
const service = new HostApp();
before(async () => {
  await service.start();
  service.on('POST /emails', () => ({ json: { id: 'sent-1' } }));
  server = await TestServer.start({
    ESCALE_INSTANCE_NAME: 'Store of the environment',
    ESCALE_TICKET_NUMBER_PREFIX: 'SHOP',
    ESCALE_EMAIL_FROM_ADDRESS: 'help@example.com',
    ESCALE_SMTP_PASSWORD: 'smtp-password',
    ESCALE_HOST_TOKEN_SECRET: HOST_SECRET,
    ESCALE_EMAIL_DRIVER: 'http',
    ESCALE_EMAIL_HTTP_URL: `${service.url}/emails`,
    ESCALE_EMAIL_HTTP_SECRET: EMAIL_SECRET,
    ESCALE_PASSWORD_MIN_LENGTH: '20',
  });
});
after(async () => {
  await server.stop();
  await service.stop();
});
const admin = () => ({ token: server.admin });

describe('settings from the environment', () => {
  test('are used like the others, and the admin app learns their variable', async () => {
    const shown = await server.ok('getPublicConfig');
    assert.equal(shown.instanceName, 'Store of the environment');
    assert.equal(shown.passwordMinLength, 20);
    const general = await server.ok('getGeneralSettings', admin());
    assert.deepEqual(general.managedFields, {
      instanceName: 'ESCALE_INSTANCE_NAME',
      ticketNumberPrefix: 'ESCALE_TICKET_NUMBER_PREFIX',
    });
    const email = await server.ok('getEmailSettings', admin());
    assert.equal(email.driver, 'http');
    assert.equal(email.hasSmtpPassword, true);
    assert.equal(email.managedFields.smtpPassword, 'ESCALE_SMTP_PASSWORD');
    assert.ok(!JSON.stringify([general, email]).includes('smtp-password'));
  });

  test('cannot be changed in the admin app, while the others can', async () => {
    const problem = await server.fails(409, 'updateGeneralSettings', {
      ...admin(),
      body: { instanceName: 'Other' },
    });
    assert.match(problem.detail ?? '', /ESCALE_INSTANCE_NAME/);
    await server.fails(409, 'updateEmailSettings', { ...admin(), body: { smtpPassword: 'x' } });
    const general = await server.ok('updateGeneralSettings', {
      ...admin(),
      body: { ticketReopenDays: 3 },
    });
    assert.equal(general.ticketReopenDays, 3);
    const { rows } = await server.pool.query('SELECT instance_name FROM settings');
    assert.notEqual(rows[0].instance_name, 'Store of the environment');
  });

  test('open the sessions of the host app, and set the rules of the passwords', async () => {
    const body = { token: await server.hostToken('c1') };
    assert.ok((await server.ok('startCustomerSession', { body })).tokens.accessToken);
    const { invitation } = await server.ok('createStaff', {
      ...admin(),
      body: { email: 'ann@example.com', name: 'Ann', role: 'support', language: 'en' },
    });
    const problem = await server.fails(400, 'acceptInvitation', {
      body: { token: invitation.token, name: 'Ann', password: 'only sixteen ch.' },
    });
    assert.match(JSON.stringify(problem.fields), /20 characters/);
  });
});

test('another email service gets signed emails, and the same ID for every try', async () => {
  service.requests.length = 0;
  let failing = true;
  service.on('POST /emails', () => (failing ? { status: 503 } : { json: { id: 'sent-2' } }));
  const { tokens } = await server.ok('startCustomerSession', {
    body: { token: await server.hostToken('c1') },
  });
  const ticket = await server.ok('createTicket', {
    token: tokens.accessToken,
    body: { category: 'order', subject: 'Lost parcel', description: 'It never came.' },
  });
  await server.drain();
  failing = false;
  await server.drain('email.send');
  const tries = service.requests.filter((request) => request.body!['to'] === 'ada@example.com');
  const [first, second] = tries;
  assert.equal(tries.length, 2);
  assert.equal(first!.body!['id'], second!.body!['id']);
  assert.equal(first!.headers['idempotency-key'], first!.body!['id']);
  assert.deepEqual(second!.body!['from'], { name: '', address: 'help@example.com' });
  assert.ok(second!.raw.includes(ticket.label));
  assert.match(ticket.label, /^SHOP-/);
  const [, time, signature] = /^t=(\d+),v1=(\w+)$/.exec(
    second!.headers['escale-signature'] as string,
  )!;
  const expected = createHmac('sha256', EMAIL_SECRET)
    .update(`${time}.${second!.raw}`)
    .digest('hex');
  assert.equal(signature, expected);
  const { items } = await server.ok('listEmails', admin());
  const sent = items.find((item: Loose) => item.id === second!.body!['id']);
  assert.equal(sent.status, 'sent');
});
