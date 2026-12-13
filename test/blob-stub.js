const blobs = new Map();

export function reset() {
  blobs.clear();
}

export function count() {
  return blobs.size;
}

export async function put(pathname, body, options = {}) {
  if (options.addRandomSuffix !== false) throw new Error('test stub expects addRandomSuffix: false');
  const stored = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : String(body));
  if (blobs.has(pathname)) throw new Error(`blob ${pathname} already exists`);
  blobs.set(pathname, {
    body: stored,
    contentType: options.contentType ?? 'application/octet-stream',
    uploadedAt: new Date(),
  });
  return { url: `https://test.blob.localhost/${pathname}`, pathname };
}

export async function get(pathnameOrUrl, options = {}) {
  const pathname = pathnameOrUrl.replace(/^https:\/\/test\.blob\.localhost\//, '');
  if (options.access === undefined) throw new Error('test stub requires access');
  const blob = blobs.get(pathname);
  if (!blob) return null;
  return {
    statusCode: 200,
    stream: new Blob([blob.body]).stream(),
    headers: new Headers({ 'content-type': blob.contentType }),
    blob: {
      url: `https://test.blob.localhost/${pathname}`,
      pathname,
      contentType: blob.contentType,
      size: blob.body.length,
    },
  };
}

export async function del(pathnameOrUrl) {
  const pathname = pathnameOrUrl.replace(/^https:\/\/test\.blob\.localhost\//, '');
  blobs.delete(pathname);
  return { deleted: true };
}

export async function list({ prefix = '', cursor, limit = 1000 } = {}) {
  const all = [...blobs.keys()].filter((k) => k.startsWith(prefix)).sort();
  const start = cursor ? Number(cursor) : 0;
  const page = all.slice(start, start + limit);
  const next = start + limit < all.length ? String(start + limit) : undefined;
  return {
    blobs: page.map((pathname) => ({
      url: `https://test.blob.localhost/${pathname}`,
      pathname,
      size: blobs.get(pathname).body.length,
      uploadedAt: blobs.get(pathname).uploadedAt,
    })),
    cursor: next,
    hasMore: next !== undefined,
  };
}
