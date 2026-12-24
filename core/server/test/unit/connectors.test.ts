import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { describe, test } from 'node:test';
import { EgressError, EgressGuard } from '../../src/infra/connectors/egress-guard.ts';
import { bindNamedParameters, savedQueryProblem } from '../../src/infra/connectors/sql-builder.ts';
import { ClamAvScanner } from '../../src/infra/files/clamav-scanner.ts';
import { LocalFileStorage } from '../../src/infra/files/local-file-storage.ts';
import { S3FileStorage } from '../../src/infra/files/s3-file-storage.ts';
import { HostApp } from '../helpers/host-app.ts';

describe('outgoing requests', () => {
  const guard = new EgressGuard(null, false);
  const internal = new EgressGuard(null, true);

  test('never reach a private, local or reserved address', () => {
    for (const address of [
      ...['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0'],
      ...['100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1'],
      ...['not an address', ''],
    ]) {
      assert.equal(guard.checkResolvedAddress(address), false, address);
    }
    for (const address of ['93.184.215.14', '2606:4700::1111']) {
      assert.equal(guard.checkResolvedAddress(address), true, address);
    }
  });

  test('never reach the metadata of a cloud, even in an allowed private network', () => {
    assert.equal(internal.checkResolvedAddress('10.1.2.3'), true);
    for (const address of ['169.254.169.254', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe']) {
      assert.equal(internal.checkResolvedAddress(address), false, address);
    }
  });

  test('stay on the allowed hosts, over HTTP, without credentials in the address', () => {
    const store = new EgressGuard(['api.example.com'], false);
    store.assertUrl(new URL('https://API.example.com/orders'));
    for (const url of [
      ...['https://evil.example', 'https://api.example.com.evil.example', 'file:///etc/passwd'],
      ...['https://a:b@api.example.com', 'http://127.0.0.1', 'http://2130706433', 'http://[::1]'],
    ]) {
      assert.throws(() => store.assertUrl(new URL(url)), EgressError, url);
      if (/127|213|::1/.test(url)) assert.throws(() => guard.assertUrl(new URL(url)), EgressError);
    }
  });
});

describe('saved queries', () => {
  test('bind their parameters and leave the rest of the text alone', () => {
    const { text, values } = bindNamedParameters(
      `SELECT ':no', a::text FROM t -- :no\n WHERE x = :x AND y = :y AND z = :x`,
      { x: 1, y: "'; DROP TABLE t" },
    );
    assert.equal(text, `SELECT ':no', a::text FROM t -- :no\n WHERE x = $1 AND y = $2 AND z = $1`);
    assert.deepEqual(values, [1, "'; DROP TABLE t"]);
  });

  test('are a single read', () => {
    assert.equal(savedQueryProblem('SELECT 1;'), null);
    assert.equal(savedQueryProblem(`WITH a AS (SELECT ';') SELECT * FROM a`), null);
    for (const query of [
      ...['DELETE FROM t', 'SELECT 1; SELECT 2', 'WITH a AS (DELETE FROM t RETURNING *) SELECT 1'],
      ...['SELECT * INTO b FROM a', 'SELECT $$x$$', 'EXPLAIN SELECT 1'],
    ]) {
      assert.notEqual(savedQueryProblem(query), null, query);
    }
  });
});

describe('files', () => {
  test('the key of a local file never leaves the folder', async () => {
    const storage = new LocalFileStorage('/nowhere');
    for (const key of ['../secret', 'files/../../etc/passwd', '/etc/passwd', 'files/x']) {
      await assert.rejects(storage.get(key), /not valid/);
    }
  });

  test('a bucket gets signed requests, and a missing file is not an error', async () => {
    const bucket = await new HostApp().start();
    bucket.on('GET /bucket/files/a', () => ({ raw: 'content' }));
    bucket.on('DELETE /bucket/files/broken', () => ({ status: 500 }));
    const storage = new S3FileStorage({
      ...{ endpoint: bucket.url, bucket: 'bucket', region: 'eu' },
      ...{ accessKeyId: 'id', secretAccessKey: 'secret' },
    });
    try {
      assert.equal((await storage.get('files/a'))?.toString(), 'content');
      assert.match(bucket.requests[0]!.headers.authorization ?? '', /^AWS4-HMAC-SHA256 /);
      assert.equal(await storage.get('files/none'), null);
      await assert.rejects(storage.delete('files/broken'));
    } finally {
      await bucket.stop();
    }
  });

  test('a scanner says clean, infected, or fails: silence is never "clean"', async () => {
    let answer = '';
    const daemon = createServer((socket) => {
      socket.on('data', (part: Buffer) => {
        if (part.subarray(-4).equals(Buffer.alloc(4))) socket.end(answer);
      });
    });
    await new Promise<void>((resolve) => daemon.listen(0, '127.0.0.1', resolve));
    const { port } = daemon.address() as { port: number };
    const scanner = new ClamAvScanner('127.0.0.1', port);
    try {
      answer = 'stream: OK\0';
      assert.equal(await scanner.isClean(Buffer.from('hello')), true);
      answer = 'stream: Eicar-Signature FOUND\0';
      assert.equal(await scanner.isClean(Buffer.from('hello')), false);
      answer = '';
      await assert.rejects(scanner.isClean(Buffer.from('hello')));
    } finally {
      daemon.close();
    }
  });
});
