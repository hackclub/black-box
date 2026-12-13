import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';

const stub = await import('./blob-stub.js');
const { default: handler, isPermacode, generateCode, resetIndex } = await import('../api/permagen.js');

process.env.BLOB_READ_WRITE_TOKEN = 'test';
process.env.BLOB_TEST_STUB = '1';

const call = async ({ method = 'GET', url = '/api/permagen', body, headers = {} } = {}) => {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost', 'x-forwarded-for': `10.0.0.${Math.floor(Math.random() * 250)}`, ...headers };
  const res = {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(chunk) { this.body += chunk ?? ''; },
  };
  await handler(req, res);
  return res;
};

beforeEach(() => {
  stub.reset();
  resetIndex();
});

test('isPermacode accepts 6 hex chars only', () => {
  assert.ok(isPermacode('a1b2c3'));
  assert.ok(!isPermacode('A1B2C3'));
  assert.ok(!isPermacode('a1b2c'));
  assert.ok(!isPermacode('a1b2c3d'));
  assert.ok(!isPermacode('../etc'));
  assert.ok(!isPermacode(undefined));
});

test('generateCode skips taken codes', () => {
  const taken = new Set();
  for (let i = 0; i < 200; i++) taken.add(generateCode(taken));
  assert.equal(taken.size, 200);
  for (const code of taken) assert.ok(isPermacode(code));
});

test('POST stores body and returns a fresh code', async () => {
  const res = await call({ method: 'POST', body: 'void setup() {}' });
  assert.equal(res.statusCode, 200);
  const json = JSON.parse(res.body);
  assert.equal(json.exists, false);
  assert.ok(isPermacode(json.permacode));
  assert.equal(stub.count(), 2);
});

test('identical text returns the same code', async () => {
  const first = JSON.parse((await call({ method: 'POST', body: 'same' })).body);
  const second = JSON.parse((await call({ method: 'POST', body: 'same' })).body);
  assert.equal(second.permacode, first.permacode);
  assert.equal(second.exists, true);
  assert.equal(stub.count(), 2);
});

test('different text gets a different code', async () => {
  const a = JSON.parse((await call({ method: 'POST', body: 'one' })).body);
  const b = JSON.parse((await call({ method: 'POST', body: 'two' })).body);
  assert.notEqual(a.permacode, b.permacode);
});

test('GET returns the exact body as text/plain', async () => {
  const text = 'int main() {}\n// héllo ⬛\n';
  const { permacode } = JSON.parse((await call({ method: 'POST', body: text })).body);
  const res = await call({ method: 'GET', url: `/api/permagen?path=${permacode}` });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, text);
  assert.match(res.headers['content-type'], /^text\/plain/);
});

test('GET works with the subpath in the URL', async () => {
  const { permacode } = JSON.parse((await call({ method: 'POST', body: 'url style' })).body);
  const res = await call({ method: 'GET', url: `/api/permagen/${permacode}` });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, 'url style');
});

test('missing code is 404', async () => {
  const res = await call({ method: 'GET', url: '/api/permagen?path=aaaaaa' });
  assert.equal(res.statusCode, 404);
});

test('malformed code is 400 and never reaches the store', async () => {
  const nested = await call({ method: 'GET', url: `/api/permagen?path=${encodeURIComponent('../../secret')}` });
  assert.equal(nested.statusCode, 404);
  const bad = await call({ method: 'GET', url: '/api/permagen?path=NOT-A-CODE' });
  assert.equal(bad.statusCode, 400);
  assert.equal(stub.count(), 0);
});

test('oversized body is 413 and stores nothing', async () => {
  const res = await call({ method: 'POST', body: 'x'.repeat(128 * 1024 + 1) });
  assert.equal(res.statusCode, 413);
  assert.equal(stub.count(), 0);
});

test('body at the limit is accepted', async () => {
  assert.equal((await call({ method: 'POST', body: 'y'.repeat(128 * 1024) })).statusCode, 200);
});

test('empty body is rejected', async () => {
  assert.equal((await call({ method: 'POST', body: '' })).statusCode, 400);
});

test('OPTIONS returns 204', async () => {
  const res = await call({ method: 'OPTIONS' });
  assert.equal(res.statusCode, 204);
  assert.equal(res.headers['access-control-allow-methods'], 'GET, POST, OPTIONS');
});

test('health counts stored codes', async () => {
  await call({ method: 'POST', body: 'a' });
  await call({ method: 'POST', body: 'b' });
  const res = await call({ method: 'GET', url: '/api/permagen?path=health' });
  assert.deepEqual(JSON.parse(res.body), { ok: true, count: 2 });
});

test('rate limit trips after 30 requests', async () => {
  let last;
  for (let i = 0; i < 31; i++) {
    last = await call({ method: 'GET', url: '/api/permagen?path=aaaaaa', headers: { 'x-forwarded-for': '203.0.113.9' } });
  }
  assert.equal(last.statusCode, 429);
});

test('unknown route is 404', async () => {
  assert.equal((await call({ method: 'GET', url: '/api/permagen?path=a/b/c' })).statusCode, 404);
});

test('missing Blob config is 500', async () => {
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.BLOB_STORE_ID;
  delete process.env.BLOB_TEST_STUB;
  const res = await call({ method: 'POST', body: 'x' });
  assert.equal(res.statusCode, 500);
  process.env.BLOB_READ_WRITE_TOKEN = 'test';
  process.env.BLOB_TEST_STUB = '1';
});
