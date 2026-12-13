export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@vercel/blob') {
    return nextResolve(new URL('./blob-stub.js', import.meta.url).href, context);
  }
  return nextResolve(specifier, context);
}
