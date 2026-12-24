import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const ADMIN_URL =
  process.env['ESCALE_TEST_DATABASE_URL'] ??
  'postgres://postgres:postgres@127.0.0.1:55440/postgres';

/** Runs statements on a database, one after the other. */
export async function runSql(url: string, ...statements: string[]): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    for (const statement of statements) await client.query(statement);
  } finally {
    await client.end();
  }
}

/** Creates an empty database, with the rights of a real installation. */
export async function createDatabase(): Promise<{
  url: string;
  name: string;
  drop: () => Promise<void>;
}> {
  const name = `test_${randomBytes(6).toString('hex')}`;
  // Several test files start at the same time: only one may create the role
  await runSql(
    ADMIN_URL,
    `DO $$ BEGIN
       PERFORM pg_advisory_xact_lock(7241);
       IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'escale') THEN
         CREATE ROLE escale LOGIN PASSWORD 'escale' NOSUPERUSER;
       END IF;
     END $$`,
    `CREATE DATABASE ${name} OWNER escale`,
  );
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  await runSql(url.href, 'CREATE EXTENSION vector', 'ALTER SCHEMA public OWNER TO escale');
  url.username = 'escale';
  url.password = 'escale';
  return {
    url: url.href,
    name,
    drop: () => runSql(ADMIN_URL, `DROP DATABASE ${name} WITH (FORCE)`),
  };
}

const STORE = new URL('../../../../examples/demo-store/', import.meta.url);

interface Store {
  ownerUrl: string;
  readUrl: string;
  writeUrl: string;
  /** Runs a query as the owner of the database. */
  query: (statement: string) => Promise<Record<string, unknown>[]>;
  drop: () => Promise<void>;
}

/** Creates the database of the demo store, with its two roles for Escale. */
export async function createStore(): Promise<Store> {
  const { drop, name } = await createDatabase();
  const url = (user: string, password: string): string => {
    const address = new URL(ADMIN_URL);
    address.pathname = `/${name}`;
    address.username = user;
    address.password = password;
    return address.href;
  };
  const owner = url('postgres', 'postgres');
  for (const file of ['schema.sql', 'roles.sql']) {
    await runSql(owner, await readFile(new URL(file, STORE), 'utf8'));
  }
  return {
    ownerUrl: owner,
    readUrl: url('escale_read', 'escale_read'),
    writeUrl: url('escale_write', 'escale_write'),
    query: async (statement) => {
      const client = new pg.Client({ connectionString: owner });
      await client.connect();
      try {
        return (await client.query<Record<string, unknown>>(statement)).rows;
      } finally {
        await client.end();
      }
    },
    drop,
  };
}
