// The host side of a compiled Flint module: the imports it needs, and helpers to drive it.
// Shared by the CLI, the tests and the playground's worker.

export class FlintRuntimeError extends Error {
  constructor(message, line = 0) {
    super(message);
    this.name = 'FlintRuntimeError';
    this.line = line;
  }
}

const MATH_IMPORTS = ['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'exp', 'log', 'atan2', 'pow'];

export function formatFloat(value) {
  return Number.isInteger(value) && Math.abs(value) < 1e21 ? value.toFixed(1) : String(value);
}

/**
 * Instantiates compiled bytes and returns a small façade over the module's exports.
 * `onPrint` receives each line produced by `print`.
 */
export function load(bytes, { onPrint = () => {}, clock = () => performance.now() } = {}) {
  let memory = null;
  let pieces = [];
  const decoder = new TextDecoder();
  const env = {
    print_i32: (value) => { pieces.push(String(value)); },
    print_f64: (value) => { pieces.push(formatFloat(value)); },
    print_bool: (value) => { pieces.push(value ? 'true' : 'false'); },
    print_str: (ptr, len) => { pieces.push(decoder.decode(new Uint8Array(memory.buffer, ptr, len))); },
    print_end: () => {
      onPrint(pieces.join(''));
      pieces = [];
    },
    oob: (index, len, line) => {
      throw new FlintRuntimeError(`index ${index} is out of bounds for an array of length ${len}`, line);
    },
    bad_alloc: (count) => {
      throw new FlintRuntimeError(`cannot allocate an array of length ${count}`);
    },
    bad_screen: (width, height) => {
      throw new FlintRuntimeError(`cannot allocate a ${width} × ${height} screen, expected positive dimensions within 1 GiB`);
    },
    clock,
  };
  for (const name of MATH_IMPORTS) env[name] = Math[name];

  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env });
  const { exports } = instance;
  memory = exports.memory;
  const read = (global) => (global ? global.value : 0);
  const invoke = (fn, ...args) => {
    try {
      return fn(...args);
    } catch (err) {
      if (err instanceof WebAssembly.RuntimeError && /divi|remainder|integer overflow|unrepresentable/i.test(err.message)) {
        err.flintLine = read(exports.__arith_line);
      }
      throw err;
    }
  };

  return {
    exports,
    hasFrame: typeof exports.frame === 'function',
    get width() { return read(exports.__w); },
    get height() { return read(exports.__h); },
    /** Runs top-level code, then `init()` if the program defines it. */
    start() {
      if (exports.__start) invoke(exports.__start);
      if (exports.init) invoke(exports.init);
    },
    setMouse(x, y, down) {
      if (exports.__mx) exports.__mx.value = x;
      if (exports.__my) exports.__my.value = y;
      if (exports.__mb) exports.__mb.value = down ? 1 : 0;
    },
    frame(seconds) {
      if (!exports.frame) return;
      invoke(exports.frame, seconds);
    },
    /** A live RGBA view of the framebuffer. It is invalidated whenever the program grows its memory. */
    pixels() {
      return new Uint8ClampedArray(memory.buffer, read(exports.__fb), this.width * this.height * 4);
    },
  };
}

function locate(debug, funcIndex, offset) {
  const fn = debug.funcs.find((candidate) => candidate.index === funcIndex);
  if (!fn) return { fn: null, line: 0 };
  const marks = debug.lines.filter((mark) => mark.offset >= fn.start && mark.offset < fn.end);
  // An offset before the first statement (e.g. the stack check on entry) belongs to that statement.
  let line = marks.length > 0 ? marks[0].line : 0;
  for (const mark of marks) if (mark.offset <= offset) line = mark.line;
  return { fn: fn.name, line };
}

const TRAPS = [
  [/overflow|unrepresentable/i, 'integer overflow'],
  [/divi|remainder/i, 'integer division by zero'],
  [/unreachable/i, 'reached unreachable code'],
  [/out of bounds|bounds memory/i, 'memory access out of bounds'],
];

/**
 * Turns anything thrown while running a module into `{ message, line, fn }`. Engine traps carry
 * the faulting byte offset in their stack trace; the compiler's debug table maps it back to a line.
 */
export function describeError(err, debug = null) {
  let message = String(err && err.message !== undefined ? err.message : err);
  let line = err instanceof FlintRuntimeError ? err.line : err?.flintLine ?? 0;
  let fn = null;
  if (err instanceof WebAssembly.RuntimeError) {
    const known = TRAPS.find(([pattern]) => pattern.test(message));
    if (known) [, message] = known;
  } else if (/call stack|recursion/i.test(message)) {
    message = 'stack overflow (unbounded recursion?)';
  }
  // Walk outwards from the innermost wasm frame to the first one that maps to user code.
  const frames = ((err && err.stack) || '').matchAll(/wasm-function\[(\d+)\](?::0x([0-9a-f]+))?/gi);
  for (const frame of debug ? frames : []) {
    if (!frame[2]) {
      const sourceFn = debug.funcs.find((candidate) => candidate.index === Number(frame[1]));
      if (sourceFn && debug.lines.some((mark) => mark.offset >= sourceFn.start && mark.offset < sourceFn.end)) {
        fn = sourceFn.name;
        break;
      }
      continue;
    }
    const found = locate(debug, Number(frame[1]), parseInt(frame[2], 16));
    if (found.line) {
      fn = found.fn;
      if (!line) line = found.line;
      break;
    }
  }
  return { message, line, fn: fn === '__start' ? null : fn };
}
