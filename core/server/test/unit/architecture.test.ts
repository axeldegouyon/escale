import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { test } from 'node:test';

const SOURCE = join(import.meta.dirname, '../../src');
/** What each layer may import. The composition root and the entry points may import everything. */
const LAYERS: Record<string, { layers: string[]; packages: RegExp }> = {
  domain: { layers: ['domain'], packages: /^node:crypto$/ },
  app: { layers: ['app', 'domain'], packages: /^(node:|ajv)/ },
  infra: { layers: ['infra', 'domain', 'config', 'logging'], packages: /./ },
  rest: {
    layers: ['rest', 'app', 'domain', 'config', 'logging'],
    packages: /^(node:|hono|@hono|ajv|yaml)/,
  },
  mcp: { layers: ['mcp', 'app', 'domain'], packages: /^@modelcontextprotocol\// },
};

test('each layer imports only the ones below it', async () => {
  const files = (await readdir(SOURCE, { recursive: true })).filter((file) => file.endsWith('.ts'));
  const problems: string[] = [];
  for (const file of files) {
    const rule = LAYERS[file.split(sep)[0]!];
    if (!rule) continue;
    const text = await readFile(join(SOURCE, file), 'utf8');
    for (const [, target] of text.matchAll(/^(?:import|export|\}) .*?from '([^']+)'/gm)) {
      const isLocal = target!.startsWith('.');
      const path = relative(SOURCE, join(SOURCE, dirname(file), target!));
      const allowed = isLocal
        ? rule.layers.includes(path.split(sep)[0]!)
        : rule.packages.test(target!);
      if (!allowed) problems.push(`${file} imports ${target}`);
    }
  }
  assert.deepEqual(problems, []);
});
