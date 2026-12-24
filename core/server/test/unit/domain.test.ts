import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { contrastRatio, readableShade } from '../../src/domain/contrast.ts';
import { canonicalJson, pickPointers, valuesAt } from '../../src/domain/json.ts';
import { retryDelay, WEBHOOK_MAX_ATTEMPTS } from '../../src/domain/job.ts';
import { splitIntoChunks } from '../../src/domain/knowledge.ts';
import { holdsSecret, redactSecrets, removePersonalDetails } from '../../src/domain/redaction.ts';
import type { Condition } from '../../src/domain/rules.ts';
import { totpCode, verifyTotp } from '../../src/domain/totp.ts';
import { RuleEvaluator } from '../../src/app/tools/rule-evaluator.ts';
import { limitedMarkdownToHtml } from '../../src/app/events/limited-markdown.ts';

describe('rules', () => {
  const now = new Date('2026-06-30T12:00:00Z');
  const facts = {
    args: { amount: 120, tags: ['a', 'b'], ref: null },
    customer: { plan: 'pro' },
    results: { get_order: { delivered_at: '2026-06-01T12:00:00Z', total: '80.50' } },
  };
  const holds = (condition: Condition): boolean =>
    new RuleEvaluator().evaluate(condition, facts, now);
  const compare = (fact: string, op: string, value?: unknown): Condition =>
    ({ op, left: { fact }, ...(value === undefined ? {} : { right: { value } }) }) as Condition;

  for (const [condition, expected] of [
    [compare('args.amount', 'lte', 120), true],
    [compare('args.amount', 'lt', 120), false],
    [compare('results.get_order.total', 'gt', 80), true],
    [compare('customer.plan', 'in', ['pro', 'team']), true],
    [compare('customer.plan', 'not_in', ['pro']), false],
    [compare('args.tags', 'contains', 'b'), true],
    [compare('results.get_order.delivered_at', 'within_days', 30), true],
    [compare('results.get_order.delivered_at', 'older_than_days', 28), true],
    [compare('args.ref', 'exists'), false],
    [compare('args.nothing', 'eq', 1), false],
    [compare('constructor.name', 'exists'), false],
    [compare('args.__proto__', 'exists'), false],
  ] as const) {
    test(`${JSON.stringify(condition)} is ${expected}`, () => {
      assert.equal(holds(condition), expected);
    });
  }

  test('what is unknown stays refused, even inside a "not"', () => {
    const unknown = compare('results.get_order.missing', 'older_than_days', 30);
    assert.equal(holds({ op: 'not', condition: unknown }), false);
    assert.equal(
      holds({ op: 'and', conditions: [unknown, compare('args.amount', 'gt', 1)] }),
      false,
    );
    assert.equal(holds({ op: 'or', conditions: [unknown, compare('args.amount', 'gt', 1)] }), true);
    assert.equal(holds({ op: 'and', conditions: [] }), false);
  });
});

describe('one-time codes', () => {
  test('match the published values of RFC 6238', () => {
    const secret = Buffer.from('12345678901234567890');
    assert.equal(totpCode(secret, Math.floor(59 / 30)), '287082');
    assert.equal(totpCode(secret, Math.floor(1_111_111_109 / 30)), '081804');
  });

  test('are accepted one step around the current one only', () => {
    const secret = Buffer.from('12345678901234567890');
    const now = new Date(3_000_000);
    const at = (offset: number): string => totpCode(secret, 100 + offset);
    assert.deepEqual(
      [-2, -1, 0, 1, 2].map((offset) => verifyTotp(secret, at(offset), now)),
      [false, true, true, true, false],
    );
  });
});

describe('JSON', () => {
  test('the same value has one canonical text, whatever the order of its fields', () => {
    assert.equal(
      canonicalJson({ b: 1, a: { d: 2, c: 3 } }),
      canonicalJson({ a: { c: 3, d: 2 }, b: 1 }),
    );
    assert.notEqual(canonicalJson({ a: '1' }), canonicalJson({ a: 1 }));
  });

  test('pointers pick the allowed fields, in lists too', () => {
    const value = {
      rows: [
        { id: 1, secret: 'x' },
        { id: 2, secret: 'y' },
      ],
      total: 2,
      other: true,
    };
    assert.deepEqual(pickPointers(value, ['/rows/*/id', '/total']), {
      rows: [{ id: 1 }, { id: 2 }],
      total: 2,
    });
    assert.deepEqual(valuesAt(value, '/rows/*/id'), [1, 2]);
    assert.deepEqual(valuesAt(value, '/__proto__/toString'), [undefined]);
  });
});

describe('redaction', () => {
  test('secrets are hidden wherever they are', () => {
    for (const secret of [
      'sk-abcdefghijklmnopqrstuvwxyz0123456789',
      'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      'AKIAIOSFODNN7EXAMPLE',
      '4242 4242 4242 4242',
      '-----BEGIN PRIVATE KEY-----',
    ]) {
      const text = `Here: ${secret} end`;
      assert.equal(holdsSecret(text), true, secret);
      assert.ok(!redactSecrets(text).includes(secret), secret);
    }
    assert.equal(holdsSecret('Order 1042 of 12 June, 3 items for 89.00 EUR'), false);
  });

  test('personal details leave a text before it becomes general knowledge', () => {
    const text = removePersonalDetails('Write to joe@example.com or call +33 6 12 34 56 78');
    assert.ok(!text.includes('joe@') && !text.includes('12 34'));
  });
});

describe('knowledge', () => {
  test('a document is cut at its headings, and a long part into several', () => {
    const chunks = splitIntoChunks(
      `Intro\n\n# One\n\nFirst.\n\n## Two\n\n${'A sentence. '.repeat(600)}`,
    );
    assert.equal(chunks[0]!.content, 'Intro');
    assert.match(chunks[1]!.heading ?? '', /One/);
    assert.ok(chunks.length > 4);
    assert.ok(chunks.every((chunk) => chunk.content.length < 4_000 && chunk.content.trim() !== ''));
  });
});

test('colours: a pair that is hard to read gets a readable shade', () => {
  assert.equal(Math.round(contrastRatio('#000000', '#FFFFFF')), 21);
  assert.ok(contrastRatio('#FFEE00', '#FFFFFF') < 4.5);
  assert.ok(contrastRatio(readableShade('#FFEE00', '#FFFFFF'), '#FFFFFF') >= 4.5);
});

test('retries wait longer each time, and those of webhooks cover a day', () => {
  assert.deepEqual(
    [1, 2, 3].map((attempt) => retryDelay('email.send', attempt)),
    [10, 20, 40],
  );
  let seconds = 0;
  for (let index = 1; index < WEBHOOK_MAX_ATTEMPTS; index += 1) {
    seconds += retryDelay('webhook.deliver', index);
  }
  assert.ok(seconds >= 86_400);
});

test('the text of an email shows links and emphasis, and never raw HTML', () => {
  const html = limitedMarkdownToHtml(
    '**Bold** <img src=x onerror=alert(1)> [ok](https://example.com) [no](javascript:alert(1))',
  );
  assert.match(html, /<strong>Bold<\/strong>/);
  assert.ok(!html.includes('<img') && !html.includes('href="javascript'));
});
