import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const out = join(root, 'editor', 'toolchain');

for (const needed of ['clang.mjs', 'include.tar']) {
  if (!existsSync(join(out, needed))) {
    console.error(`[objects] missing editor/toolchain/${needed}; run scripts/vendor-toolchain.mjs first`);
    process.exit(1);
  }
}

const { default: factory } = await import(join(out, 'clang.mjs'));

const includeDir = mkdtempSync(join(tmpdir(), 'bb-include-'));
execFileSync('tar', ['xf', join(out, 'include.tar'), '-C', includeDir]);

const headers = [];
(function walk(dir, rel) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const next = rel ? `${rel}/${name}` : name;
    if (statSync(full).isDirectory()) walk(full, next);
    else headers.push([next, readFileSync(full)]);
  }
})(join(includeDir, 'usr', 'include'), '');

const sources = {};
for (const dir of ['blackbox-os-base', 'blackbox-os-wasm']) {
  for (const name of readdirSync(join(root, dir))) {
    if (name.endsWith('.h') || name.endsWith('.c')) sources[name] = readFileSync(join(root, dir, name), 'utf8');
  }
}
sources['stub_user.c'] = 'void user_setup(void) {}\n';
sources['stub_main.c'] = '#include "user.h"\n\nint main(void) {\n  user_setup();\n  return 0;\n}\n';

function seat(fs) {
  fs.mkdir('/sysroot');
  for (const [rel, data] of headers) {
    const target = `/sysroot/include/${rel}`;
    const dir = target.slice(0, target.lastIndexOf('/'));
    if (dir && !fs.analyzePath(dir).exists) fs.mkdirTree(dir);
    fs.writeFile(target, data);
  }
  fs.mkdir('/out');
  fs.mkdir('/src');
  for (const [name, body] of Object.entries(sources)) fs.writeFile(`/src/${name}`, body);
}

async function build(source, object) {
  const log = [];
  const mod = await factory({
    noInitialRun: true,
    noExitRuntime: true,
    locateFile: (file) => join(out, file),
    print: (s) => log.push(String(s)),
    printErr: (s) => log.push(String(s)),
  });
  seat(mod.FS);
  let code;
  try {
    code = mod.callMain([
      '--target=wasm32-unknown-emscripten', '-nostdinc',
      '-isystem', '/sysroot/include', '-I/src',
      '-O2', '-fignore-exceptions',
      '-c', `/src/${source}`, '-o', `/out/${object}`,
    ]);
  } catch (e) {
    code = typeof e === 'number' ? e : -1;
  }
  if (code !== 0) {
    console.error(`[objects] ${source} failed\n${log.join('\n')}`);
    process.exit(1);
  }
  return mod.FS.readFile(`/out/${object}`);
}

const units = [
  ['api_impl.c', 'api_impl.o'],
  ['executor.c', 'executor.o'],
  ['plat_hal.c', 'plat_hal.o'],
  ['plat_main.c', 'plat_main.o'],
  ['stub_main.c', 'stub_main.o'],
  ['stub_user.c', 'stub_user.o'],
];

const objects = {};
for (const [source, object] of units) {
  const bytes = await build(source, object);
  objects[object] = Buffer.from(bytes).toString('base64');
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'objects.json'), JSON.stringify(objects));

const osHeaders = {};
for (const name of readdirSync(join(root, 'blackbox-os-base'))) {
  if (name.endsWith('.h')) osHeaders[name] = readFileSync(join(root, 'blackbox-os-base', name), 'utf8');
}
writeFileSync(join(out, 'include.json'), JSON.stringify(osHeaders));

rmSync(includeDir, { recursive: true, force: true });
console.log(`[objects] ${units.length} objects, ${Object.keys(osHeaders).length} headers`);
