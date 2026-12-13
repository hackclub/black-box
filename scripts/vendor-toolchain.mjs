import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

const VERSION = process.env.EMCEPTION_VERSION ?? '4.5.2';
const root = process.cwd();
const work = join(root, '.toolchain-work');
const out = join(root, 'editor', 'toolchain');
const only = process.argv.includes('--manifest-only');

const sh = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit', cwd: root });

function unpack(pack, dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const tar = join(work, `${pack.replaceAll('/', '_')}.tar`);
  sh('sh', ['-c', 'brotli -dc "$1" > "$2"', 'sh', join(work, 'package', 'cdn', `${pack}.tar.br`), tar]);
  sh('tar', ['xf', tar, '-C', dir]);
  rmSync(tar, { force: true });
}

function size(target) {
  if (!statSync(target).isDirectory()) return statSync(target).size;
  return readdirSync(target).reduce((n, name) => n + size(join(target, name)), 0);
}

function drop(dir, names) {
  let freed = 0;
  for (const name of names) {
    const target = join(dir, name);
    if (!existsSync(target)) continue;
    freed += size(target);
    rmSync(target, { recursive: true, force: true });
  }
  return freed;
}

function repack(dir, dest) {
  sh('sh', ['-c', 'COPYFILE_DISABLE=1 tar --no-xattrs -cf "$1" -C "$2" .', 'sh', dest, dir]);
  return statSync(dest).size;
}

const HEADERS = [
  'c++', 'compat', 'python3.13', 'python3', 'sanitizer', 'X11', 'GLFW', 'mimalloc',
  'sqlite3.h', 'crc32.h', 'GL', 'GLES2', 'GLES3', 'EGL', 'KHR', 'SDL', 'SDL2', 'SDL3',
  'allegro5', 'AL', 'imgui', 'raylib', 'cmake',
];
const LIBS = ['libc.a', 'libstubs.a', 'libnoexit.a', 'libdlmalloc.a', 'libcompiler_rt.a'];
const GLUE = ['user.js', 'user.wasm', 'glue-superset.wasm'];

if (!only) {
  if (!existsSync(join(work, 'package', 'cdn'))) {
    mkdirSync(work, { recursive: true });
    sh('npm', ['pack', `emception@${VERSION}`, '--silent', '--pack-destination', work]);
    sh('tar', ['xzf', join(work, `emception-${VERSION}.tgz`), '-C', work]);
  }

  mkdirSync(out, { recursive: true });
  for (const entry of readdirSync(out)) {
    if (!GLUE.includes(entry)) rmSync(join(out, entry), { recursive: true, force: true });
  }

  unpack('usr/lib/clang', join(work, 'clang'));
  unpack('usr/lib/lld', join(work, 'lld'));
  for (const file of ['clang.mjs', 'clang.wasm', 'lld.mjs', 'lld.wasm']) {
    const dir = file.startsWith('clang') ? 'clang' : 'lld';
    cpSync(join(work, dir, 'usr/lib', file), join(out, file));
  }

  unpack('usr/include', join(work, 'include'));
  const headers = drop(join(work, 'include', 'usr', 'include'), HEADERS);
  repack(join(work, 'include'), join(out, 'include.tar'));
  console.log(`[toolchain] dropped ${(headers / 1048576).toFixed(1)} MB of headers`);

  const core = join(work, 'core');
  unpack('usr/lib/cache-core', core);
  const libDir = join(core, 'usr/lib/emscripten/cache-lib/wasm32-emscripten');
  const extra = readdirSync(libDir).filter((name) => !LIBS.includes(name));
  const libs = drop(libDir, extra);
  repack(core, join(out, 'cache-core.tar'));
  console.log(`[toolchain] dropped ${(libs / 1048576).toFixed(1)} MB of archives`);
}

const files = {};
for (const name of ['clang.mjs', 'clang.wasm', 'lld.mjs', 'lld.wasm', 'include.tar', 'cache-core.tar', 'user.js', 'objects.json', 'include.json']) {
  const path = join(out, name);
  if (!existsSync(path)) continue;
  files[name] = { bytes: statSync(path).size, sha: createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16) };
}

writeFileSync(join(out, 'manifest.json'), `${JSON.stringify({ emception: VERSION, files }, null, 2)}\n`);

const total = Object.values(files).reduce((n, f) => n + f.bytes, 0);
console.log(`[toolchain] ${(total / 1048576).toFixed(1)} MB`);
