import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { createDatabase } from '../../core/server/test/helpers/database.ts';
import { TestServer } from '../../core/server/test/helpers/server.ts';

const POLICIES = new URL('../data-policies/', import.meta.url);
const read = (name: string): Promise<string> => readFile(new URL(name, POLICIES), 'utf8');

let server: TestServer;
let database: Awaited<ReturnType<typeof createDatabase>>;
before(async () => {
  [server, database] = await Promise.all([TestServer.start(), createDatabase()]);
});
after(async () => {
  await server.stop();
  await database.drop();
});

test('the example policy of a SaaS fits its schema, and gives the tools it promises', async () => {
  const address = new URL(database.url);
  address.username = 'postgres';
  address.password = 'postgres';
  const client = new pg.Client({ connectionString: address.href });
  await client.connect();
  // Roles belong to the whole server, which may have them from a run that was cut
  await client.query('DROP ROLE IF EXISTS saas_read, saas_write');
  await client.query(await read('saas-schema.sql'));
  const url = (role: string): string => {
    const target = new URL(database.url);
    target.username = role;
    target.password = role;
    return target.href;
  };
  try {
    const { connector } = await server.ok('createConnector', {
      token: server.admin,
      body: {
        ...{ name: 'SaaS', kind: 'database', allowPrivateNetwork: true },
        ...{ readDatabaseUrl: url('saas_read'), writeDatabaseUrl: url('saas_write') },
      },
    });
    const review = await server.ok('createDataPolicy', {
      token: server.admin,
      path: { id: connector.id },
      body: JSON.parse(await read('saas.json')),
    });
    assert.deepEqual([review.problems, review.warnings], [[], []]);
    const names = review.tools.map((tool: { name: string }) => tool.name);
    for (const name of ['get_account', 'update_project', 'add_project', 'find_plans']) {
      assert.ok(names.includes(name), names.join());
    }
    assert.ok(!names.some((name: string) => /delete|update_(plan|subscription)/.test(name)));
  } finally {
    await client.query('DROP OWNED BY saas_read, saas_write; DROP ROLE saas_read, saas_write');
    await client.end();
  }
});
