import { compile } from './compiler.js';

let module;
let source;
let startTime;
let displayState = Array.from({ length: 8 }, () => new Array(8).fill(false));
let events = new Array(32).fill(0);
let buttons = { up: false, down: false, left: false, right: false, select: false };
let run = false;
let ticking = false;

const post = (data) => self.postMessage(data);

function heap(Type) {
  return new Type(module.HEAP8.buffer);
}

function millis() {
  return Math.floor(performance.now() - startTime);
}

function tone(freq) {
  post({ message: 'tone', frequency: freq });
}

function noTone() {
  post({ message: 'no_tone' });
}

function write(text) {
  post({ message: 'console_write', text, panic: false });
}

function panic(message) {
  run = false;
  post({ message: 'console_write', text: message, panic: true });
  setTimeout(() => {
    throw new Error(`panic: ${message}`);
  }, 0);
}

function pullEvents() {
  const current = events;
  events = new Array(32).fill(0);
  return current;
}

function draw() {
  const on = [];
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if (displayState[y][x]) on.push(y * 8 + x);
    }
  }
  post({ message: 'draw_to_canvas', on_pixels: on });
}

function tick() {
  if (!run) return;
  const next = module._plat_tick(millis());
  if (next === -1) {
    ticking = false;
    return;
  }
  ticking = true;
  setTimeout(tick, Math.max(0, next - millis()));
}

function event(id) {
  events[id]++;
  if (!ticking && run) {
    ticking = true;
    setTimeout(tick, 0);
  }
}

const env = {
  hal_millis: () => millis(),
  hal_matrix_set_arr: (ptr) => {
    const view = heap(Int8Array);
    for (let y = 0; y < 8; y++) {
      const row = view[ptr + y] & 0xff;
      for (let x = 0; x < 8; x++) displayState[y][x] = Boolean(row & (1 << (7 - x)));
    }
    draw();
  },
  hal_matrix_get_arr: (ptr) => {
    const view = heap(Int8Array);
    for (let y = 0; y < 8; y++) {
      let row = 0;
      for (let x = 0; x < 8; x++) if (displayState[y][x]) row |= 1 << (7 - x);
      view[ptr + y] = row;
    }
  },
  hal_button_get_state: (button) => (buttons[['up', 'down', 'left', 'right', 'select'][button]] ? 1 : 0),
  hal_rand: () => (Math.random() * 65536) | 0,
  hal_tone: (freq) => tone(freq),
  hal_tone_off: () => noTone(),
  hal_console_write: (ptr) => write(globalThis.UTF8ToString(ptr)),
  hal_panic: (ptr) => panic(globalThis.UTF8ToString(ptr)),
  hal_critical_enter: () => {},
  hal_critical_exit: () => {},
  plat_get_events: (ptr) => {
    const view = heap(Int8Array);
    const current = pullEvents();
    for (let i = 0; i < current.length; i++) view[ptr + i] = current[i];
  },
  fd_write: (fd, iov, count, written) => {
    const words = heap(Int32Array);
    const bytes = heap(Uint8Array);
    let total = 0;
    let text = '';
    for (let i = 0; i < count; i++) {
      const base = words[(iov >> 2) + i * 2];
      const len = words[(iov >> 2) + i * 2 + 1];
      text += new TextDecoder().decode(bytes.subarray(base, base + len));
      total += len;
    }
    if (text) write(text.replace(/\n$/, ''));
    words[written >> 2] = total;
    return 0;
  },
};

let glue;

async function build(code) {
  if (source === code && module) return;
  post({ message: 'status', text: 'Compiling...' });
  const wasm = await compile(code, new URL('./toolchain/manifest.json', self.location.href).href);
  post({ message: 'status', text: 'Loading...' });
  glue ??= import(new URL('./toolchain/user.js', self.location.href).href).then((m) => m.default);
  const factory = await glue;
  module = await factory({
    noInitialRun: true,
    noExitRuntime: true,
    instantiateWasm: (imports, receive) => {
      WebAssembly.instantiate(wasm, {
        env: { ...imports.env, ...env },
        wasi_snapshot_preview1: { ...imports.wasi_snapshot_preview1, ...env },
      }).then(({ instance }) => receive(instance, null));
    },
    print: (s) => write(s),
    printErr: (s) => write(s),
  });
  source = code;
  reset();
}

function reset() {
  displayState = Array.from({ length: 8 }, () => new Array(8).fill(false));
  events = new Array(32).fill(0);
  draw();
}

const handlers = {
  async initialize_emu() {
    startTime = performance.now();
  },

  async compile_code({ code }) {
    await build(code);
  },

  async main() {
    if (!module) throw new Error('nothing compiled to run');
    startTime = performance.now();
    run = true;
    ticking = true;
    module._plat_init();
    setTimeout(tick, 0);
  },

  async button({ button, state }) {
    if (!run) return;
    buttons[button] = state;
    const map = {
      up_press: 0, down_press: 1, left_press: 2, right_press: 3, select_press: 4,
      up_release: 5, down_release: 6, left_release: 7, right_release: 8, select_release: 9,
    };
    const id = map[`${button}_${state ? 'press' : 'release'}`];
    if (id !== undefined) event(id);
  },

  async stop() {
    run = false;
    ticking = false;
  },
};

self.addEventListener('message', (message) => {
  const { message: name, ...args } = message.data;
  const handler = handlers[name];
  if (!handler) return;
  Promise.resolve(handler(args)).then(
    (result) => message.ports[0]?.postMessage({ result }),
    (error) => message.ports[0]?.postMessage({ error: error?.message ?? String(error) })
  );
});

