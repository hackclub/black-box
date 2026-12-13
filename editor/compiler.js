const DIR = new URL('./toolchain/', import.meta.url).href;
const OS = ['api_impl.o', 'executor.o', 'plat_hal.o', 'plat_main.o', 'stub_main.o', 'stub_user.o'];

export const IMPORTS = [
  'hal_millis',
  'hal_matrix_set_arr',
  'hal_matrix_get_arr',
  'hal_button_get_state',
  'hal_rand',
  'hal_tone',
  'hal_tone_off',
  'hal_console_write',
  'hal_panic',
  'hal_critical_enter',
  'hal_critical_exit',
  'plat_get_events',
  'emscripten_resize_heap',
  'fd_write',
];

export function untar(buffer) {
  const bytes = new Uint8Array(buffer);
  const names = new TextDecoder();
  const files = new Map();
  let at = 0;

  const num = () => {
    let n = 0;
    let shift = 0;
    let byte;
    do {
      byte = bytes[at++];
      n |= (byte & 0x7f) << shift;
      shift += 7;
    } while (byte & 0x80);
    return n;
  };

  while (at + 512 <= bytes.length) {
    const head = bytes.subarray(at, at + 512);
    const name = names.decode(head.subarray(0, 100)).replace(/\0.*$/, '');
    if (!name) break;
    const size = parseInt(names.decode(head.subarray(124, 136)).replace(/\0.*$/, '').trim(), 8) || 0;
    const type = String.fromCharCode(head[156]);
    const prefix = names.decode(head.subarray(345, 500)).replace(/\0.*$/, '');
    at += 512;
    if (type === '0' || type === '') {
      files.set((prefix ? `${prefix}/${name}` : name).replace(/^\.\//, ''), bytes.slice(at, at + size));
    }
    at += Math.ceil(size / 512) * 512;
  }
  return files;
}

function mount(fs, files, prefix, dest) {
  for (const [path, data] of files) {
    if (!path.startsWith(prefix)) continue;
    const rel = path.slice(prefix.length);
    if (!rel || rel.endsWith('/')) continue;
    const target = `${dest}/${rel}`;
    const dir = target.slice(0, target.lastIndexOf('/'));
    if (dir && !fs.analyzePath(dir).exists) fs.mkdirTree(dir);
    fs.writeFile(target, data);
  }
}

let assets;

async function load(manifestUrl) {
  if (assets) return assets;
  const manifest = await fetch(manifestUrl).then((r) => r.json());
  const url = (name) => `${DIR}${name}?v=${manifest.files[name]?.sha ?? 'dev'}`;
  const [include, core, objects, headers] = await Promise.all([
    fetch(url('include.tar')).then((r) => r.arrayBuffer()),
    fetch(url('cache-core.tar')).then((r) => r.arrayBuffer()),
    fetch(url('objects.json')).then((r) => r.json()),
    fetch(url('include.json')).then((r) => r.json()),
  ]);
  assets = {
    includes: untar(include),
    libc: untar(core),
    objects: Object.fromEntries(
      Object.entries(objects).map(([k, v]) => [k, Uint8Array.from(atob(v), (c) => c.charCodeAt(0))])
    ),
    headers,
    clang: [url('clang.mjs'), url('clang.wasm')],
    lld: [url('lld.mjs'), url('lld.wasm')],
  };
  return assets;
}

async function run(glueUrl, wasmUrl, argv, seed) {
  const { default: factory } = await import(glueUrl);
  const log = [];
  const mod = await factory({
    noInitialRun: true,
    noExitRuntime: true,
    locateFile: (file) => (file.endsWith('.wasm') ? wasmUrl : glueUrl.replace(/[^/]*$/, file)),
    print: (s) => log.push(String(s)),
    printErr: (s) => log.push(String(s)),
  });
  seed(mod.FS);
  let code;
  try {
    code = mod.callMain(argv);
  } catch (e) {
    code = typeof e === 'number' ? e : -1;
  }
  return { mod, code, log };
}

function fail(tool, result) {
  throw new Error(result.log.join('\n').trim() || `${tool} failed (exit ${result.code})`);
}

export async function compile(source, manifestUrl) {
  const a = await load(manifestUrl);

  const cc = await run(a.clang[0], a.clang[1], [
    '--target=wasm32-unknown-emscripten',
    '-nostdinc',
    '-isystem', '/sysroot/include',
    '-I/bb',
    '-Dmillis=bb_millis',
    '-Dsetup=user_setup',
    '-O2',
    '-fignore-exceptions',
    '-c', '/user.c',
    '-o', '/user.o',
  ], (fs) => {
    mount(fs, a.includes, 'usr/include/', '/sysroot/include');
    fs.mkdir('/bb');
    for (const [name, body] of Object.entries(a.headers)) fs.writeFile(`/bb/${name}`, body);
    fs.writeFile('/user.c', source);
  });
  if (cc.code !== 0) fail('clang', cc);

  const object = cc.mod.FS.readFile('/user.o');
  const ownSetup = defines(object, 'user_setup');
  const inputs = OS.filter((name) => !ownSetup || name !== 'stub_user.o');

  const ld = await run(a.lld[0], a.lld[1], [
    '-flavor', 'wasm',
    '-o', '/user.wasm',
    '--allow-undefined-file=/imports.txt',
    '-Bstatic',
    '--strip-debug',
    '--export=plat_init',
    '--export=plat_tick',
    '--export=malloc',
    '--export=free',
    '--export-table',
    '-z', 'stack-size=65536',
    '--max-memory=2147483648',
    '--initial-memory=16777216',
    '--no-entry',
    '--no-stack-first',
    '--table-base=1',
    '--global-base=1024',
    ...inputs.map((name) => `/in/${name}`),
    '/in/user.o',
    '-L/lib',
    '-lstubs',
    '-lnoexit',
    '-lc',
    '-ldlmalloc',
    '-lcompiler_rt',
  ], (fs) => {
    mount(fs, a.libc, 'usr/lib/emscripten/cache-lib/wasm32-emscripten/', '/lib');
    fs.mkdir('/in');
    for (const [name, data] of Object.entries(a.objects)) fs.writeFile(`/in/${name}`, data);
    fs.writeFile('/in/user.o', object);
    fs.writeFile('/imports.txt', `${IMPORTS.join('\n')}\n`);
  });
  if (ld.code !== 0) fail('lld', ld);

  return ld.mod.FS.readFile('/user.wasm');
}

export function defines(object, symbol) {
  const bytes = object instanceof Uint8Array ? object : new Uint8Array(object);
  const names = new TextDecoder('latin1');
  let at = 8;

  const num = () => {
    let n = 0;
    let shift = 0;
    let byte;
    do {
      byte = bytes[at++];
      n |= (byte & 0x7f) << shift;
      shift += 7;
    } while (byte & 0x80);
    return n;
  };

  while (at < bytes.length) {
    const id = bytes[at++];
    const size = num();
    const end = at + size;
    if (id === 0) {
      const len = num();
      const name = names.decode(bytes.subarray(at, at + len));
      at += len;
      if (name === 'linking') {
        const table = names.decode(bytes.subarray(at, end));
        const test = new RegExp(`(^|[\\x00-\\x1f])${symbol}($|[\\x00-\\x1f])`);
        return test.test(table);
      }
    }
    at = end;
  }
  return false;
}
