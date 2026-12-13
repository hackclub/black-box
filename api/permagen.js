import { list, put, del, get } from '@vercel/blob';
import { createHash } from 'node:crypto';

const PREFIX = 'codes/';
const ACCESS = 'public';
const MAX_TEXT_SIZE = 128 * 1024;
const HEX = '0123456789abcdef';
const RATE_LIMIT = 30;
const RATE_WINDOW = 60_000;
const hits = new Map();

export function isPermacode(code) {
  return typeof code === 'string' && /^[0-9a-f]{6}$/.test(code);
}

export function generateCode(taken) {
  for (;;) {
    let code = '';
    for (let i = 0; i < 6; i++) code += HEX[(Math.random() * 16) | 0];
    if (!taken.has(code)) return code;
  }
}

let indexPromise;

export function resetIndex() {
  indexPromise = undefined;
}

function getIndex() {
  if (!indexPromise) {
    indexPromise = (async () => {
      const byHash = new Map();
      const codes = new Set();
      let cursor;
      do {
        const page = await list({ prefix: PREFIX, cursor, limit: 1000 });
        cursor = page.cursor;
        for (const blob of page.blobs) {
          if (!blob.pathname.endsWith('.json')) continue;
          const code = blob.pathname.slice(PREFIX.length, -5);
          codes.add(code);
          const res = await get(blob.pathname, { access: ACCESS, useCache: false }).catch(() => null);
          if (!res) continue;
          const { hash } = await new Response(res.stream).json().catch(() => ({}));
          if (hash) byHash.set(hash, code);
        }
      } while (cursor);
      return { byHash, codes };
    })().catch((err) => {
      indexPromise = undefined;
      throw err;
    });
  }
  return indexPromise;
}

function isLimited(ip) {
  const now = Date.now();
  if (hits.size > 5000) hits.clear();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW);
  hits.set(ip, recent);
  if (recent.length >= RATE_LIMIT) return true;
  recent.push(now);
  return false;
}

function ipOf(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string') return forwarded.split(',')[0].trim();
  return req.socket?.remoteAddress ?? 'unknown';
}

async function readBody(req) {
  if (typeof req.text === 'function') return req.text();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function send(res, status, body, type = 'application/json') {
  const payload = type === 'application/json' ? JSON.stringify(body) : body;
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.end(payload);
}

async function post(req, res) {
  const txt = await readBody(req);
  const size = Buffer.byteLength(txt, 'utf8');
  if (size > MAX_TEXT_SIZE) {
    return send(res, 413, { error: 'Text size exceeds the maximum limit of 128KB', sizeInBytes: size, maxSizeInBytes: MAX_TEXT_SIZE });
  }
  if (size === 0) return send(res, 400, { error: 'Body is empty' });

  const hash = createHash('sha256').update(txt).digest('hex');
  const index = await getIndex();
  const existing = index.byHash.get(hash);
  if (existing) return send(res, 200, { permacode: existing, exists: true });

  const permacode = generateCode(index.codes);
  const meta = `${PREFIX}${permacode}.json`;
  await put(meta, JSON.stringify({ hash, size }), {
    access: ACCESS,
    contentType: 'application/json',
    addRandomSuffix: false,
  });
  try {
    await put(`${PREFIX}${permacode}.txt`, txt, {
      access: ACCESS,
      contentType: 'text/plain; charset=utf-8',
      addRandomSuffix: false,
    });
  } catch (err) {
    await del(meta).catch(() => {});
    throw err;
  }

  index.byHash.set(hash, permacode);
  index.codes.add(permacode);
  return send(res, 200, { permacode, exists: false });
}

async function getOne(res, permacode) {
  if (!isPermacode(permacode)) return send(res, 400, 'Invalid permacode', 'text/plain; charset=utf-8');
  const result = await get(`${PREFIX}${permacode}.txt`, { access: ACCESS, useCache: false });
  if (!result) return send(res, 404, 'Permacode not found', 'text/plain; charset=utf-8');
  return send(res, 200, await new Response(result.stream).text(), 'text/plain; charset=utf-8');
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');
    return res.end();
  }

  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const declared = url.searchParams.get('path');
  const segments = (declared ?? url.pathname)
    .split('/')
    .filter((s) => s && s !== 'api' && s !== 'permagen' && s !== 'permagen.js');

  try {
    if (req.method === 'GET' && segments[0] === 'health' && segments.length === 1) {
      const { codes } = await getIndex();
      return send(res, 200, { ok: true, count: codes.size });
    }
    if (!process.env.BLOB_READ_WRITE_TOKEN && !process.env.BLOB_STORE_ID && !process.env.BLOB_TEST_STUB) {
      return send(res, 500, { error: 'Vercel Blob is not configured' });
    }
    if (isLimited(ipOf(req))) return send(res, 429, 'Rate limit exceeded. Try again later.', 'text/plain; charset=utf-8');
    if (req.method === 'POST' && segments.length === 0) return await post(req, res);
    if (req.method === 'GET' && segments.length === 1) return await getOne(res, segments[0]);
    return send(res, 404, 'Not Found', 'text/plain; charset=utf-8');
  } catch (err) {
    console.error(err);
    return send(res, 500, `Error: ${err.message}`, 'text/plain; charset=utf-8');
  }
}
