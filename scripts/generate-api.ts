/**
 * Writes the code that comes from the API contract: the types of the server and of the SDK, and
 * the table of operations of the SDK. With --check, fails when a file is out of date instead.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import openapiTS, { astToString } from 'openapi-typescript';
import { format, resolveConfig } from 'prettier';
import ts from 'typescript';
import { parse } from 'yaml';

interface Operation {
  'x-access': string[];
  operationId: string;
  requestBody?: { content: Record<string, unknown> };
  responses: Record<string, { content?: Record<string, unknown> }>;
}
interface Contract {
  paths: Record<string, Record<string, Operation>>;
}

const ROOT = new URL('../', import.meta.url);
const HEADER = '// Written by `npm run generate` from api/openapi.yaml. Do not edit.\n\n';
const contractUrl = new URL('api/openapi.yaml', ROOT);
const contract = parse(await readFile(contractUrl, 'utf8')) as Contract;

/** Writes the types of the contract. The server gives dates as they are, JSON makes them text. */
async function types(dates: 'text' | 'date'): Promise<string> {
  const date = ts.factory.createTypeReferenceNode('Date');
  const nodes = await openapiTS(contractUrl, {
    alphabetize: false,
    ...(dates === 'date'
      ? {
          transform(schema) {
            if (!('format' in schema) || schema.format !== 'date-time') return undefined;
            const text = ts.factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword);
            const kinds: ts.TypeNode[] = [date, text];
            if (Array.isArray(schema.type) && schema.type.includes('null')) {
              kinds.push(ts.factory.createLiteralTypeNode(ts.factory.createNull()));
            }
            return ts.factory.createUnionTypeNode(kinds);
          },
        }
      : {}),
  });
  return astToString(nodes);
}

/** Writes how the SDK calls each operation. */
function operations(): string {
  const lines = Object.entries(contract.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => {
      const body = Object.keys(operation.requestBody?.content ?? {})[0];
      const success = Object.keys(operation.responses).find((status) => status.startsWith('2'))!;
      const reply = Object.keys(operation.responses[success]?.content ?? {})[0];
      const kind =
        reply === undefined
          ? 'none'
          : reply === 'text/event-stream'
            ? 'events'
            : reply === 'application/json'
              ? 'json'
              : 'file';
      const upload = body === 'multipart/form-data' ? ', upload: true' : '';
      const open = operation['x-access'].includes('public') ? ', public: true' : '';
      return `  ${operation.operationId}: { method: '${method.toUpperCase()}', path: '${path}', reply: '${kind}'${upload}${open} },`;
    }),
  );
  return `/** How each operation of the API is called. */
export const OPERATIONS = {
${lines.join('\n')}
} as const;
`;
}

const outputs: [string, string][] = [
  ['core/server/src/rest/generated/contract.ts', await types('date')],
  ['core/sdk/src/generated/contract.ts', await types('text')],
  ['core/sdk/src/generated/operations.ts', operations()],
];

const check = process.argv.includes('--check');
let outdated = false;
for (const [path, content] of outputs) {
  const file = fileURLToPath(new URL(path, ROOT));
  const options = await resolveConfig(file);
  const text = await format(HEADER + content, { ...options, parser: 'typescript' });
  if (!check) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  } else if ((await readFile(file, 'utf8').catch(() => '')) !== text) {
    outdated = true;
    console.error(`${path} is out of date: run "npm run generate"`);
  }
}
if (outdated) process.exit(1);
