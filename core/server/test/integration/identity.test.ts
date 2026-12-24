import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { SignJWT } from 'jose';
import { totpCode } from '../../src/domain/totp.ts';
import { HOST_SECRET, PASSWORD, TestServer } from '../helpers/server.ts';

let server: TestServer;
before(async () => {
  server = await TestServer.start();
});
after(() => server.stop());

/** Computes the current code of the secret an authenticator app was given. */
function codeOf(secret: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret].map((char) => alphabet.indexOf(char).toString(2).padStart(5, '0'));
  const bytes = bits.join('').match(/.{8}/g)!;
  const key = Buffer.from(bytes.map((byte) => Number.parseInt(byte, 2)));
  return totpCode(key, Math.floor(server.clock.now().getTime() / 30_000));
}
const signIn = (email: string, password = PASSWORD, second = {}) =>
  server.call('signInStaff', { body: { email, password, ...second } });

describe('staff accounts', () => {
  test('the setup link makes the first administrator once', async () => {
    assert.equal(await server.app.staff.createSetupLink(), null);
    const me = await server.ok('getMe', { token: server.admin });
    assert.equal(me.role, 'admin');
  });

  test('a support member cannot call an operation of the administrators', async () => {
    const token = await server.staff('Bob');
    await server.ok('listStaff', { token });
    await server.fails(403, 'getGeneralSettings', { token });
    await server.fails(403, 'createStaff', {
      token,
      body: { email: 'x@example.com', name: 'X', role: 'admin', language: 'en' },
    });
  });

  test('the wrong password and an unknown email give the same answer', async () => {
    const wrong = await signIn('ada@example.com', 'not the password');
    const unknown = await signIn('nobody@example.com');
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.detail, unknown.body.detail);
  });

  test('five wrong passwords make the account wait', async () => {
    await server.staff('Carl');
    for (let index = 0; index < 5; index += 1) await signIn('carl@example.com', 'not this one!');
    const locked = await signIn('carl@example.com');
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get('retry-after')) > 0);
    await server.advance({ hours: 1 });
    assert.equal((await signIn('carl@example.com')).status, 200);
  });

  test('an invitation works once, and a deactivated account stops at once', async () => {
    const { staff, invitation } = await server.ok('createStaff', {
      token: server.admin,
      body: { email: 'dan@example.com', name: 'Dan', role: 'support', language: 'fr' },
    });
    assert.equal(staff.invited, true);
    const body = { token: invitation.token, name: 'Dan', password: PASSWORD };
    const session = await server.ok('acceptInvitation', { body });
    await server.fails(409, 'acceptInvitation', { body });
    const token = session.tokens.accessToken;
    await server.ok('getMe', { token });
    await server.ok('updateStaff', {
      token: server.admin,
      path: { id: staff.id },
      body: { active: false },
    });
    await server.fails(401, 'getMe', { token });
    assert.equal((await signIn('dan@example.com')).status, 401);
  });

  test('the last administrator cannot be removed', async () => {
    const { id } = await server.ok('getMe', { token: server.admin });
    await server.fails(409, 'updateStaff', {
      token: server.admin,
      path: { id },
      body: { role: 'support' },
    });
  });

  test('a password change closes the other sessions', async () => {
    const token = await server.staff('Eve');
    const other = await signIn('eve@example.com');
    const next = 'another long password';
    await server.fails(400, 'changePassword', {
      token,
      body: { current: PASSWORD, next: 'short' },
    });
    await server.ok('changePassword', { token, body: { current: PASSWORD, next } });
    const { refreshToken } = other.body.tokens;
    await server.fails(401, 'refreshSession', { body: { refreshToken } });
    assert.equal((await signIn('eve@example.com', next)).status, 200);
  });
});

describe('second factor', () => {
  test('it is asked at sign-in, and a recovery code works once', async () => {
    const token = await server.staff('Fay');
    const { secret, url } = await server.ok('startTotp', { token });
    assert.match(url, /^otpauth:\/\/totp\//);
    await server.fails(400, 'confirmTotp', { token, body: { code: '000000' } });
    const code = codeOf(secret);
    const { recoveryCodes } = await server.ok('confirmTotp', { token, body: { code } });
    const without = await signIn('fay@example.com');
    assert.equal(without.body.reason, 'totp_required');
    await server.advance({ minutes: 2 });
    const second = { totp: codeOf(secret) };
    assert.equal((await signIn('fay@example.com', PASSWORD, second)).status, 200);
    assert.equal((await signIn('fay@example.com', PASSWORD, second)).status, 401, 'used once');
    const recovery = { recoveryCode: recoveryCodes[0] };
    assert.equal((await signIn('fay@example.com', PASSWORD, recovery)).status, 200);
    assert.equal((await signIn('fay@example.com', PASSWORD, recovery)).status, 401);
  });

  test('when it is required, nothing else works before its setup', async () => {
    const admin = await server.staff('Gus', 'admin');
    await server.ok('updateGeneralSettings', { token: admin, body: { staffTotpRequired: true } });
    try {
      const problem = await server.fails(403, 'listTickets', { token: admin });
      assert.equal(problem.reason, 'totp_enrollment_required');
      assert.equal((await server.ok('getMe', { token: admin })).mustEnrollTotp, true);
      await server.ok('startTotp', { token: admin });
    } finally {
      await server.pool.query('UPDATE settings SET staff_totp_required = false');
      await server.advance({ minutes: 1 });
    }
  });
});

describe('sessions', () => {
  test('a refresh token is used once, and its reuse closes the session', async () => {
    await server.staff('Hal');
    const { tokens } = (await signIn('hal@example.com')).body;
    const refresh = (refreshToken: string) =>
      server.call('refreshSession', { body: { refreshToken } });
    const next = (await refresh(tokens.refreshToken)).body;
    await server.advance({ minutes: 1 });
    assert.equal((await refresh(tokens.refreshToken)).status, 401);
    assert.equal((await refresh(next.refreshToken)).status, 401);
  });

  test('a revoked session stops, and an old access token expires', async () => {
    const { tokens } = (await signIn('hal@example.com')).body;
    await server.ok('revokeSession', { body: { refreshToken: tokens.refreshToken } });
    await server.fails(401, 'getMe', { token: tokens.accessToken });
    const visitor = await server.visitor();
    await server.advance({ days: 2 });
    await server.fails(401, 'getMe', { token: visitor });
  });
});

describe('customers', () => {
  test('a host token creates then updates the customer, with the declared attributes', async () => {
    await server.ok('updateHostSettings', {
      token: server.admin,
      body: {
        customerAttributes: [
          { name: 'plan', type: 'string', allowed: ['free', 'pro'], use: 'prompt' },
          { name: 'risk', type: 'number', use: 'rules' },
        ],
      },
    });
    await server.customer('u-1', { plan: 'pro', risk: 3, shoeSize: 42 });
    const { items } = await server.ok('listCustomers', {
      token: server.admin,
      query: { q: 'u-1' },
    });
    assert.deepEqual(items[0].attributes, { plan: 'pro', risk: 3 });
    await server.customer('u-1', { name: 'New name', plan: 'gold' });
    const after = await server.ok('getCustomer', {
      token: server.admin,
      path: { id: items[0].id },
    });
    assert.equal(after.name, 'New name');
    assert.deepEqual(after.attributes, {});
  });

  test('a token that is expired, unsigned, or badly signed creates nobody', async () => {
    const now = Math.floor(server.clock.now().getTime() / 1000);
    const sign = (secret: string, expiresAt: number) =>
      new SignJWT({})
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject('intruder')
        .setIssuedAt(now)
        .setExpirationTime(expiresAt)
        .sign(Buffer.from(secret));
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${encode({ alg: 'none' })}.${encode({ sub: 'intruder', exp: now + 60 })}.`;
    for (const token of [
      await sign(HOST_SECRET, now - 600),
      await sign('another-secret-of-at-least-32-bytes!', now + 60),
      unsigned,
    ]) {
      await server.fails(401, 'startCustomerSession', { body: { token } });
    }
    const { items } = await server.ok('listCustomers', {
      token: server.admin,
      query: { q: 'intruder' },
    });
    assert.equal(items.length, 0);
  });

  test('a visitor cannot create a ticket', async () => {
    const token = await server.visitor();
    const body = { category: 'other', subject: 'Hi', description: 'Hello' };
    await server.fails(403, 'createTicket', { token, body });
    await server.fails(403, 'uploadAttachment', { token, file: { name: 'a.txt', data: 'a' } });
  });
});

describe('API keys', () => {
  test('a key is shown once, stored as a hash, limited to its scopes, and revocable', async () => {
    const { key, secret } = await server.ok('createApiKey', {
      token: server.admin,
      body: { name: 'Import', scopes: ['tickets:read'] },
    });
    assert.match(secret, /^esk_/);
    const { rows } = await server.pool.query('SELECT * FROM api_keys WHERE id = $1', [key.id]);
    assert.ok(!JSON.stringify(rows).includes(secret));
    await server.ok('listTickets', { token: secret });
    await server.fails(403, 'listCollections', { token: secret });
    await server.fails(403, 'listStaff', { token: secret });
    await server.ok('revokeApiKey', { token: server.admin, path: { id: key.id } });
    await server.fails(401, 'listTickets', { token: secret });
  });

  test('a key stops at its expiry date', async () => {
    const expiresAt = new Date(server.clock.now().getTime() + 3_600_000).toISOString();
    const { secret } = await server.ok('createApiKey', {
      token: server.admin,
      body: { name: 'Short', scopes: ['reports:read'], expiresAt },
    });
    await server.ok('getUsage', { token: secret, query: { from: '2026-01-01', to: '2026-01-31' } });
    await server.advance({ hours: 2 });
    await server.fails(401, 'getUsage', {
      token: secret,
      query: { from: '2026-01-01', to: '2026-01-31' },
    });
  });
});

test('the audit log keeps the sign-ins and the changes, without any secret', async () => {
  const { rows } = await server.pool.query<{ action: string }>('SELECT * FROM audit_log');
  const actions = new Set(rows.map((row) => row.action));
  for (const action of ['staff.signed_in', 'api_key.created', 'api_key.revoked']) {
    assert.ok(actions.has(action), action);
  }
  const text = JSON.stringify(rows) + JSON.stringify(server.logs);
  for (const secret of [HOST_SECRET, PASSWORD]) assert.ok(!text.includes(secret));
});
