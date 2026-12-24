import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { EscaleClient, type Schemas } from '@escale/sdk';
import pg from 'pg';
import { CONNECTOR_NAME } from './store.ts';
import { DOCUMENTS, PROCEDURES, REFUND_ORDER, SHOW_SECTION } from './tools.ts';

/**
 * Configures a new Escale for the demo store, with the public API only. Everything here can be
 * done by hand in the admin app.
 */
export interface SetupOptions {
  coreUrl: string;
  /** Printed by `node src/cli.ts setup-link`. */
  setupToken: string;
  admin: { name: string; email: string; password: string };
  /** Address of the Web template and of the store, as the browser sees them. */
  webUrl: string;
  storeUrl: string;
  /** The rest is seen from the Core. */
  storeApiUrl: string;
  storeReadUrl: string;
  storeWriteUrl: string;
  /** Seen from this script, to give the store its key. */
  storeDatabaseUrl: string;
  hostSecret: string;
  storeCredential: string;
  model: { kind: 'openai' | 'anthropic'; baseUrl: string; apiKey: string | null; name: string };
}

/** Runs the setup. @returns the client, signed in as the first administrator. */
export async function setUp(options: SetupOptions): Promise<EscaleClient> {
  const escale = new EscaleClient({ baseUrl: options.coreUrl });
  await escale.acceptInvitation({ token: options.setupToken, ...options.admin });
  await escale.call('updateGeneralSettings', {
    body: {
      instanceName: 'Demo store',
      publicBaseUrl: options.webUrl,
      corsAllowedOrigins: [options.webUrl, options.storeUrl],
    },
  });
  await escale.call('updateHostSettings', {
    body: { tokenAlgorithm: 'HS256', tokenSecret: options.hostSecret, tokenIssuer: 'demo-store' },
  });
  await connectModel(escale, options.model);

  const { connector: api, assertionKey } = await escale.call('createConnector', {
    body: {
      name: CONNECTOR_NAME,
      kind: 'http',
      baseUrl: options.storeApiUrl,
      credential: options.storeCredential,
      allowPrivateNetwork: true,
    },
  });
  await giveKeyToStore(options.storeDatabaseUrl, assertionKey);
  await publishTool(escale, 'refund_order', 'http', api.id, REFUND_ORDER);
  await publishTool(escale, 'show_section', 'client', null, SHOW_SECTION);

  const { connector: database } = await escale.call('createConnector', {
    body: {
      name: 'Demo store database',
      kind: 'database',
      readDatabaseUrl: options.storeReadUrl,
      writeDatabaseUrl: options.storeWriteUrl,
      allowPrivateNetwork: true,
    },
  });
  await publishPolicy(escale, database.id);

  const collection = await escale.call('createCollection', { body: { name: 'Help' } });
  await escale.call('saveDocuments', {
    body: {
      documents: DOCUMENTS.map((document) => ({
        ...document,
        collectionId: collection.id,
        status: 'published' as const,
      })),
    },
  });
  for (const audience of ['visitor', 'customer', 'admin'] as const) {
    await publishAgent(escale, audience, collection.id);
  }
  return escale;
}

async function connectModel(escale: EscaleClient, model: SetupOptions['model']): Promise<void> {
  const provider = await escale.call('createLlmProvider', {
    body: { name: 'Model', kind: model.kind, baseUrl: model.baseUrl, apiKey: model.apiKey },
  });
  for (const task of ['agent', 'guard', 'summary', 'simulation'] as const) {
    await escale.call('setTaskModel', {
      path: { task },
      body: {
        ...{ providerId: provider.id, model: model.name },
        // Set the prices of a real model to follow the budget
        ...{ inputPriceMicros: null, outputPriceMicros: null },
      },
    });
  }
}

/** The store checks with this key that a request comes from Escale. */
async function giveKeyToStore(databaseUrl: string, key: string): Promise<void> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO escale_integration (assertion_key) VALUES ($1)
       ON CONFLICT (id) DO UPDATE SET assertion_key = excluded.assertion_key`,
      [key],
    );
  } finally {
    await client.end();
  }
}

async function publishTool(
  escale: EscaleClient,
  name: string,
  kind: 'http' | 'client',
  connectorId: string | null,
  spec: Schemas['ToolSpec'],
): Promise<void> {
  const version = await escale.call('saveTool', { body: { name, kind, connectorId, spec } });
  await escale.call('publishTool', { path: { id: version.toolId, versionId: version.id } });
}

/** Publishes the example policy, which publishes the tools that read and change the orders. */
async function publishPolicy(escale: EscaleClient, connectorId: string): Promise<void> {
  const file = new URL('../data-policies/online-store.json', import.meta.url);
  const body = JSON.parse(await readFile(file, 'utf8')) as Schemas['DataPolicyInput'];
  const policy = await escale.call('createDataPolicy', { path: { id: connectorId }, body });
  if (policy.problems.length > 0) throw new Error(policy.problems.join('\n'));
  await escale.call('publishDataPolicy', { path: { id: policy.id } });
}

/** Publishes an agent with the tools of its audience and the help documents. */
async function publishAgent(
  escale: EscaleClient,
  audience: Schemas['Audience'],
  collectionId: string,
): Promise<void> {
  const versions = await escale.call('listAgentVersions', { path: { audience } });
  const live = versions.items.find((version) => version.published);
  if (!live) throw new Error(`The ${audience} agent has no published version`);
  const { items } = await escale.call('listTools');
  const toolIds = items
    .filter(({ kind, published }) => kind !== 'builtin' && published?.audiences.includes(audience))
    .map((tool) => tool.id);
  const version = await escale.call('saveAgent', {
    path: { audience },
    body: {
      ...live.config,
      toolIds: [...new Set([...live.config.toolIds, ...toolIds])],
      collectionIds: [collectionId],
      procedures: audience === 'customer' ? PROCEDURES : [],
    },
  });
  await escale.call('publishAgent', { path: { id: version.id }, body: {} });
}

if (import.meta.main) {
  const { env } = process;
  const link = process.argv.slice(2).join(' ');
  const setupToken = /token=([\w-]+)/.exec(link)?.[1] ?? /[\w-]{20,}/.exec(link)?.[0];
  if (!setupToken) {
    console.error('Usage: node examples/demo-store/setup.ts "<setup link>"');
    process.exit(1);
  }
  const password = env['DEMO_ADMIN_PASSWORD'] || randomBytes(12).toString('base64url');
  const admin = { name: 'Ada', email: 'admin@example.com', password };
  const webUrl = env['ESCALE_WEB_URL'] ?? 'http://localhost:8081';
  await setUp({
    coreUrl: env['ESCALE_CORE_URL'] ?? 'http://localhost:8080',
    setupToken,
    admin,
    webUrl,
    storeUrl: env['STORE_URL'] ?? 'http://localhost:8090',
    storeApiUrl: env['STORE_API_URL'] ?? 'http://store:8090',
    storeReadUrl: env['STORE_READ_URL'] ?? '',
    storeWriteUrl: env['STORE_WRITE_URL'] ?? '',
    storeDatabaseUrl: env['STORE_DATABASE_URL'] ?? '',
    hostSecret: env['DEMO_HOST_SECRET'] ?? '',
    storeCredential: `Bearer ${env['DEMO_API_KEY'] ?? ''}`,
    model: {
      kind: env['DEMO_MODEL_KIND'] === 'anthropic' ? 'anthropic' : 'openai',
      baseUrl: env['DEMO_MODEL_URL'] || 'http://model:8099/v1',
      apiKey: env['DEMO_MODEL_KEY'] || null,
      name: env['DEMO_MODEL_NAME'] || 'scripted',
    },
  });
  console.log(`Escale is ready for the demo store.
  Admin app: ${webUrl}/admin/
  Email:     ${admin.email}
  Password:  ${env['DEMO_ADMIN_PASSWORD'] ? 'the one you set in DEMO_ADMIN_PASSWORD' : password}`);
}
