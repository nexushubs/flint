/** Maths functions with a dedicated WebAssembly instruction. */
export const NATIVE_MATH = { sqrt: 'f64.sqrt', floor: 'f64.floor', ceil: 'f64.ceil', trunc: 'f64.trunc' };

/** Maths functions imported from the host; the value is the number of arguments. */
export const HOST_MATH = { sin: 1, cos: 1, tan: 1, asin: 1, acos: 1, atan: 1, exp: 1, log: 1, atan2: 2, pow: 2 };

/** Functions the compiler implements itself. They cannot be redefined. */
export const INTRINSICS = new Set([...Object.keys(NATIVE_MATH), ...Object.keys(HOST_MATH), 'abs', 'min', 'max', 'len', 'print', 'pixel', 'int', 'float', 'clock']);

/** Low-level intrinsics that only the prelude may call. */
export const INTERNAL_INTRINSICS = new Set(['__alloc', '__store32', '__bad_screen']);

/** Signatures of every function a compiled module may import from the `env` module. */
export const HOST_IMPORTS = {
  oob: [['i32', 'i32', 'i32'], []],
  bad_alloc: [['i32'], []],
  bad_screen: [['i32', 'i32'], []],
  print_i32: [['i32'], []],
  print_f64: [['f64'], []],
  print_bool: [['i32'], []],
  print_str: [['i32', 'i32'], []],
  print_end: [[], []],
  clock: [[], ['f64']],
};
for (const [name, arity] of Object.entries(HOST_MATH)) HOST_IMPORTS[name] = [new Array(arity).fill('f64'), ['f64']];

/**
 * The standard library, written in Flint itself and compiled alongside every program.
 * Only the parts a program actually reaches end up in its binary.
 */
export const PRELUDE = `
let __fb = 0;
let __w = 0;
let __h = 0;
let __mx = 0.0;
let __my = 0.0;
let __mb = 0;
let __seed = 0x2F6E2B1;

fn screen(w: int, h: int) {
  // Check before multiplying, since int arithmetic wraps.
  if w <= 0 || h <= 0 || w > 268435455 / h { __bad_screen(w, h); return; }
  __fb = __alloc(w * h * 4);
  __w = w;
  __h = h;
}
fn width() -> int { return __w; }
fn height() -> int { return __h; }
fn clear(color: int) {
  let end = __fb + __w * __h * 4;
  let p = __fb;
  while p < end { __store32(p, color); p += 4; }
}

fn mouse_x() -> float { return __mx; }
fn mouse_y() -> float { return __my; }
fn mouse_down() -> bool { return __mb != 0; }

fn clamp(x: float, lo: float, hi: float) -> float { return min(max(x, lo), hi); }
fn mix(a: float, b: float, t: float) -> float { return a + (b - a) * t; }
fn fract(x: float) -> float { return x - floor(x); }
fn round(x: float) -> float { return floor(x + 0.5); }
fn sign(x: float) -> float { return x > 0.0 ? 1.0 : x < 0.0 ? -1.0 : 0.0; }
fn step(edge: float, x: float) -> float { return x < edge ? 0.0 : 1.0; }
fn smoothstep(lo: float, hi: float, x: float) -> float {
  let t = clamp((x - lo) / (hi - lo), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

fn rgb(r: float, g: float, b: float) -> int {
  return 0xFF000000 | int(clamp(b, 0.0, 1.0) * 255.0 + 0.5) << 16 | int(clamp(g, 0.0, 1.0) * 255.0 + 0.5) << 8 | int(clamp(r, 0.0, 1.0) * 255.0 + 0.5);
}

fn seed(n: int) { __seed = n == 0 ? 0x2F6E2B1 : n; }
fn rand_int() -> int {
  __seed = __seed ^ __seed << 13;
  __seed = __seed ^ __seed >>> 17;
  __seed = __seed ^ __seed << 5;
  return __seed;
}
fn rand() -> float { return float(rand_int() >>> 8) / 16777216.0; }
`;

/** Names worth highlighting in an editor. */
export const BUILTIN_NAMES = new Set([...INTRINSICS, ...[...PRELUDE.matchAll(/^fn (\w+)/gm)].map((m) => m[1])]);
