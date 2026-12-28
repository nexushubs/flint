import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expectOutput, run } from './helpers.js';

test('integer arithmetic and precedence', () => {
  expectOutput(`
    let a = 7; let b = 2; let c = 3;
    print(1 + b * c, (1 + b) * c, a / b, -a / b, a % c, -a % c, b - c - 4);
    print(1 + 2 * 3, (1 + 2) * 3, 7 / 2, -7 / 2, 7 % 3, -7 % 3, 2 - 3 - 4);
  `, ['7 9 3 -3 1 -1 -5', '7 9 3 -3 1 -1 -5']);
});

test('integers wrap at 32 bits, both at run time and when folded', () => {
  expectOutput(`
    let x = 2147483647; let y = 65536; let m = -2147483647 - 1;
    print(x + 1, y * y, -m, m - 1, abs(m));
    print(2147483647 + 1, 65536 * 65536, 0x7FFFFFFF * 2);
  `, ['-2147483648 0 -2147483648 2147483647 -2147483648', '-2147483648 0 -2']);
});

test('float arithmetic', () => {
  expectOutput(`
    let a = 5.5; let b = 2.0;
    print(7.0 / 2, 1 / b, 0.1 + 0.2, a % b, -a % b, 1e3, 2.5e-3, -a);
    print(1.0 / 0.0, -1.0 / 0.0, 0.0 / 0.0 == 0.0 / 0.0);
  `, ['3.5 0.5 0.30000000000000004 1.5 -1.5 1000.0 0.0025 -5.5', 'Infinity -Infinity false']);
});

test('ints widen to float implicitly; the reverse needs int()', () => {
  expectOutput(`
    let i = 7; let f: float = i; let half = i / 2.0;
    fn scale(x: float) -> float { return x * 2; }
    print(f, half, scale(i), i / 2, float(i) / 2, i < 7.5, [1, 2.5]);
    print(int(3.9), int(-3.9), int(1e30), int(-1e30), int(0.0 / 0.0), int(true), int(f + 0.5));
  `, ['7.0 3.5 14.0 3 3.5 true [float; 2]', '3 -3 2147483647 -2147483648 0 1 7']);
});

test('bitwise operators bind tighter than comparisons', () => {
  expectOutput(`
    let x = 6; let n = -16;
    print(x & 3, x | 3, x ^ 3, 1 << 4, n >> 2, n >>> 28, ~x, 0xFF, 0xFFFFFFFF);
    print(x & 1 == 0, x | 1 == 7, 1 << 2 + 1, x ^ x == 0);
  `, ['2 7 5 16 -4 15 -7 255 -1', 'true true 8 true']);
});

test('comparison, logic and ?:', () => {
  expectOutput(`
    let a = 3; let b = 4; let t = true;
    print(a < b, a <= 3, a > b, a >= 4, a == 3, a != 3, !t, t && !t, t || !t, t == true, t != t);
    print(a < b ? 10 : 20, a > b ? 10 : 20.5, a > b ? 1 : a == 3 ? 2 : 3);
  `, ['true true false false true false false false true true false', '10 20.5 2']);
});

test('&& and || short-circuit', () => {
  expectOutput(`
    let calls = 0;
    fn hit(value: bool) -> bool { calls += 1; return value; }
    let a = hit(false) && hit(true);
    let b = hit(true) || hit(false);
    let c = hit(true) && hit(false) || hit(true);
    print(a, b, c, calls);
  `, ['false true true 5']);
});

test('while, for, break and continue', () => {
  expectOutput(`
    let sum = 0;
    for i in 0..10 { if i % 2 == 0 { continue; } if i > 7 { break; } sum += i; }
    let n = 27; let steps = 0;
    while n != 1 { n = n % 2 == 0 ? n / 2 : 3 * n + 1; steps += 1; }
    let k = 0;
    while true { k += 1; if k * k > 200 { break; } }
    let skipped = 0; let j = 0;
    while j < 10 { j += 1; if j % 3 != 0 { continue; } skipped += 1; }
    let grid = 0;
    for y in 0..4 { for x in 0..5 { if x == 3 { break; } grid += 1; } }
    print(sum, steps, k, skipped, grid);
  `, ['16 111 15 3 12']);
});

test('for ranges: bounds are evaluated once, empty and negative ranges work', () => {
  expectOutput(`
    let evals = 0;
    fn limit() -> int { evals += 1; return 4; }
    let n = 3; let count = 0;
    for i in 0..n { n += 1; count += 1; }
    for i in 0..limit() { count += 10; }
    for i in 5..5 { count += 1000; }
    for i in 5..0 { count += 1000; }
    let neg = 0;
    for i in -3..3 { neg += i; }
    print(count, n, evals, neg);
  `, ['43 6 1 -3']);
});

test('functions, recursion and mutual recursion', () => {
  expectOutput(`
    fn fib(n: int) -> int { if n < 2 { return n; } return fib(n - 1) + fib(n - 2); }
    fn is_even(n: int) -> bool { return n == 0 ? true : is_odd(n - 1); }
    fn is_odd(n: int) -> bool { return n == 0 ? false : is_even(n - 1); }
    fn gcd(a: int, b: int) -> int { while b != 0 { let t = a % b; a = b; b = t; } return a; }
    fn nothing() { return; }
    nothing();
    print(fib(20), is_even(10), is_odd(7), is_even(7), gcd(1071, 462));
  `, ['6765 true true false 21']);
});

test('every path of a non-void function may return through nested control flow', () => {
  expectOutput(`
    fn classify(n: int) -> int {
      if n < 0 { return -1; } else if n == 0 { return 0; } else { while true { if n > 100 { return 2; } return 1; } }
    }
    fn first_square_above(n: int) -> int { let i = 0; while true { if i * i > n { return i; } i += 1; } }
    print(classify(-5), classify(0), classify(7), classify(700), first_square_above(50));
  `, ['-1 0 1 2 8']);
});

test('structs are values: construction, fields, copies, nesting', () => {
  expectOutput(`
    struct Vec2 { x: float, y: float }
    struct Body { pos: Vec2, vel: Vec2, id: int, alive: bool }
    fn moved(b: Body, dt: float) -> Body { b.pos = b.pos + b.vel * dt; return b; }
    let a = Body(Vec2(1, 2), Vec2(10, 20), 7, true);
    let b = moved(a, 0.5);
    b.id = 8; b.pos.x += 100;
    let v = Vec2(3, 4);
    v = Vec2(v.y, v.x);
    print(a);
    print(b);
    print(v, a.pos.x, b.vel.y, moved(a, 1).pos.y);
  `, ['Body(Vec2(1.0, 2.0), Vec2(10.0, 20.0), 7, true)', 'Body(Vec2(106.0, 12.0), Vec2(10.0, 20.0), 8, true)', 'Vec2(4.0, 3.0) 1.0 20.0 22.0']);
});

test('arithmetic lifts component-wise over all-float structs', () => {
  expectOutput(`
    struct Vec3 { x: float, y: float, z: float }
    fn dot(a: Vec3, b: Vec3) -> float { return a.x * b.x + a.y * b.y + a.z * b.z; }
    fn length(v: Vec3) -> float { return sqrt(dot(v, v)); }
    fn normalize(v: Vec3) -> Vec3 { return v / length(v); }
    let a = Vec3(1, 2, 3); let b = Vec3(4, 5, 6);
    print(a + b, a - b, a * b, b / a);
    print(a * 2, 2 * a, a / 2, 12 / a, -a, a + 1);
    let c = a; c += b; c *= 2; c -= Vec3(1, 1, 1); c /= 3;
    print(c, normalize(Vec3(3, 0, 4)), length(a * 2 - b));
  `, [
    'Vec3(5.0, 7.0, 9.0) Vec3(-3.0, -3.0, -3.0) Vec3(4.0, 10.0, 18.0) Vec3(4.0, 2.5, 2.0)',
    'Vec3(2.0, 4.0, 6.0) Vec3(2.0, 4.0, 6.0) Vec3(0.5, 1.0, 1.5) Vec3(12.0, 6.0, 4.0) Vec3(-1.0, -2.0, -3.0) Vec3(2.0, 3.0, 4.0)',
    'Vec3(3.0, 4.333333333333333, 5.666666666666667) Vec3(0.6, 0.0, 0.8) 2.23606797749979',
  ]);
});

test('arrays: repeat, literals, len, writes, reference semantics', () => {
  expectOutput(`
    let zeros = [0; 5]; let sevens = [7.5; 3]; let lit = [10, 20, 30]; let flags = [true; 2];
    zeros[2] = 9; lit[0] += lit[2]; sevens[1] *= 2;
    let alias = zeros; alias[4] = 4;
    fn fill(a: [int], value: int) { for i in 0..len(a) { a[i] = value; } }
    fn total(a: [int]) -> int { let s = 0; for i in 0..len(a) { s += a[i]; } return s; }
    print(zeros[2], zeros[4], lit[0], sevens[0], sevens[1], flags[1], len(zeros), len(sevens), len([1; 0]));
    fill(lit, 6);
    print(total(lit), total(zeros), total([1, 2, 3, 4]), zeros, sevens);
  `, ['9 4 40 7.5 15.0 true 5 3 0', '18 13 10 [int; 5] [float; 3]']);
});

test('arrays of structs, structs holding arrays, arrays of arrays', () => {
  expectOutput(`
    struct Vec2 { x: float, y: float }
    struct Particle { pos: Vec2, vel: Vec2, life: int }
    struct Mesh { points: [Vec2], name: int }
    let ps = [Particle(Vec2(0, 0), Vec2(1, 2), 3); 4];
    ps[1].pos.x = 5; ps[2].vel = Vec2(7, 8); ps[3] = Particle(Vec2(9, 9), Vec2(9, 9), 9);
    ps[0].pos += ps[0].vel * 2; ps[1].life -= 1;
    for i in 0..len(ps) { print(ps[i]); }
    let copy = ps[2]; copy.life = 100;
    let mesh = Mesh([Vec2(1, 1), Vec2(2, 2)], 42);
    mesh.points[1].y = 20;
    let rows = [[0; 3]; 2];
    rows[1] = [4, 5, 6, 7]; rows[0][2] = 1;
    print(copy.life, ps[2].life, mesh.points[1], len(mesh.points), rows[0][2], rows[1][3], len(rows[1]), len(rows));
  `, [
    'Particle(Vec2(2.0, 4.0), Vec2(1.0, 2.0), 3)',
    'Particle(Vec2(5.0, 0.0), Vec2(1.0, 2.0), 2)',
    'Particle(Vec2(0.0, 0.0), Vec2(7.0, 8.0), 3)',
    'Particle(Vec2(9.0, 9.0), Vec2(9.0, 9.0), 9)',
    '100 3 Vec2(2.0, 20.0) 2 1 7 4 2',
  ]);
});

test('globals, constants and shadowing', () => {
  expectOutput(`
    const N = 4; const SCALE = N * 2.5; const BIG = N > 3;
    let counter = 10;
    fn bump() -> int { counter += N; return counter; }
    let x = 1;
    { let x = 2; { let x = x + 40; print(x); } print(x); }
    fn shadow(x: int) -> int { let y = x; { let x = y * 2; y = x; } return x + y; }
    print(x, bump(), bump(), SCALE, BIG, shadow(5));
    if BIG { let local = counter * 2; print(local); }
  `, ['42', '2', '1 14 18 10.0 true 15', '36']);
});

test('operands are evaluated left to right, exactly once', () => {
  expectOutput(`
    struct V { x: float, y: float }
    let g = 1; let gv = V(1, 1); let n = 0;
    fn bump() -> int { g += 10; return g; }
    fn bump_v() -> V { gv = gv + 10; return gv; }
    fn next() -> int { n += 1; return n; }
    fn sq(x: int) -> int { return x * x; }
    fn first(a: int, b: int) -> int { return a; }
    fn swap_sub(a: int, b: int) -> int { return b - a; }
    let a = [0; 8];
    print(g + bump(), bump() + g, gv + bump_v(), gv * 1 + bump_v() * 0);
    print(sq(next()), first(next(), next()), swap_sub(next(), next()), n);
    a[next()] += 5; a[next()] = next();
    print(a[6], a[7], n, min(g, bump()), g % bump());
  `, ['12 42 V(12.0, 12.0) V(11.0, 11.0)', '1 2 1 5', '5 8 8 21 31']);
});

test('single-expression functions inline without changing meaning', () => {
  expectOutput(`
    struct V { x: float, y: float }
    fn add(a: V, b: V) -> V { return V(a.x + b.x, a.y + b.y); }
    fn twice(v: V) -> V { return add(v, v); }
    fn fact(n: int) -> int { return n <= 1 ? 1 : n * fact(n - 1); }
    fn ping(n: int) -> int { return n <= 0 ? 0 : pong(n - 1) + 1; }
    fn pong(n: int) -> int { return n <= 0 ? 0 : ping(n - 1) + 1; }
    fn pick(a: [int], i: int) -> int { return a[i] + a[i]; }
    let v = V(1, 2);
    print(twice(twice(v)), add(v, twice(add(v, v))), fact(10), ping(9), pick([3, 4, 5], 2));
  `, ['V(4.0, 8.0) V(5.0, 10.0) 3628800 9 10']);
});

test('math built-ins', () => {
  expectOutput(`
    let x = -2.5; let i = -7;
    print(sqrt(16), floor(x), ceil(x), trunc(x), round(x), round(2.5), abs(x), abs(i), abs(7));
    print(min(3, 5), max(3, 5), min(i, 2), max(2.5, 1), min(1, 0.5), clamp(5, 0, 1), clamp(-5, 0, 1), mix(10, 20, 0.25));
    print(fract(3.75), sign(x), sign(0), sign(9), step(1, 0.5), step(1, 2), smoothstep(0, 1, 0.5), smoothstep(0, 1, 7));
    print(sin(0), cos(0), pow(2, 10), exp(0), log(1), atan2(0, 1), int(tan(0.7853981633974483) * 1000 + 0.5));
  `, [
    '4.0 -3.0 -2.0 -2.0 -2.0 3.0 2.5 7 7',
    '3 5 -7 2.5 0.5 1.0 0.0 12.5',
    '0.75 -1.0 0.0 1.0 0.0 1.0 0.5 1.0',
    '0.0 1.0 1024.0 1.0 0.0 0.0 1000',
  ]);
});

test('print formats every type', () => {
  expectOutput(`
    struct P { id: int, ok: bool, w: float }
    print();
    print("tab\\there", "quote\\"", 1, -1, 1.0, 1.5, 1e21, true, false, P(1, true, 0.5), [P(1, true, 0.5); 3]);
    print("a", "", "b");
  `, ['', 'tab\there quote" 1 -1 1.0 1.5 1e+21 true false P(1, true, 0.5) [P; 3]', 'a  b']);
});

test('rand is deterministic, seedable and uniform in [0, 1)', () => {
  const { output } = run(`
    seed(42);
    let a = rand(); let b = rand();
    seed(42);
    let lo = 1.0; let hi = 0.0; let sum = 0.0;
    print(a == rand(), b == rand(), a != b);
    for i in 0..100000 { let r = rand(); lo = min(lo, r); hi = max(hi, r); sum += r; }
    print(lo >= 0.0, hi < 1.0, abs(sum / 100000 - 0.5) < 0.01);
  `);
  assert.deepEqual(output, ['true true true', 'true true true']);
});

test('top-level code runs in order and can use blocks and loops', () => {
  expectOutput(`
    let total = 0;
    for i in 0..5 { let sq = i * i; total += sq; }
    { let scratch = total * 2; total = scratch + 1; }
    fn get() -> int { return total; }
    print(get());
  `, ['61']);
});

test('the framebuffer: screen, pixel (clipped), clear and rgb', () => {
  const { program } = run(`
    screen(4, 3);
    clear(rgb(0, 0, 1));
    pixel(1, 2, rgb(1, 0.5, 0));
    pixel(-1, 0, 0); pixel(4, 0, 0); pixel(0, 3, 0); pixel(0, -1, 0);
    fn frame(t: float) { pixel(0, 0, rgb(t, t, t)); }
  `);
  assert.equal(program.width, 4);
  assert.equal(program.height, 3);
  assert.equal(program.hasFrame, true);
  program.frame(1);
  const px = program.pixels();
  assert.equal(px.length, 48);
  assert.deepEqual([...px.slice(0, 4)], [255, 255, 255, 255]);
  assert.deepEqual([...px.slice(4, 8)], [0, 0, 255, 255]);
  assert.deepEqual([...px.slice((2 * 4 + 1) * 4, (2 * 4 + 1) * 4 + 4)], [255, 128, 0, 255]);
  assert.deepEqual([...px.slice(44, 48)], [0, 0, 255, 255]);
});

test('mouse state is visible to the program', () => {
  const { program, output } = run(`
    screen(8, 8);
    fn frame() { print(mouse_x(), mouse_y(), mouse_down()); }
  `);
  program.frame(0);
  program.setMouse(3.5, 4, true);
  program.frame(0);
  assert.deepEqual(output, ['0.0 0.0 false', '3.5 4.0 true']);
});

test('init runs once after top-level code', () => {
  expectOutput(`
    let stage = 1;
    fn init() { print("init", stage); }
    stage = 2;
  `, ['init 2']);
});

test('memory grows on demand and stays intact', () => {
  expectOutput(`
    let big = [0.0; 1000000];
    big[999999] = 1.5;
    let chunks = [[0; 1]; 64];
    for i in 0..64 { chunks[i] = [i; 100000]; }
    let ok = true;
    for i in 0..64 { ok = ok && chunks[i][0] == i && chunks[i][99999] == i; }
    print(big[999999], big[0], ok);
  `, ['1.5 0.0 true']);
});

test('only what a program uses ends up in the binary', () => {
  const tiny = run('fn add(a: int, b: int) -> int { return a + b; }');
  assert.equal(tiny.exports.add(2, 3), 5);
  assert.ok(tiny.result.bytes.length < 80, `expected a tiny module, got ${tiny.result.bytes.length} bytes`);
  assert.equal(tiny.result.stats.imports, 0);
  assert.equal(tiny.program.hasFrame, false);
  assert.equal(tiny.program.width, 0);
});

test('structs cross the wasm boundary as multiple values', () => {
  const { exports } = run(`
    struct Vec2 { x: float, y: float }
    fn rotate(v: Vec2) -> Vec2 { return Vec2(-v.y, v.x); }
    fn split(n: int) -> [int] { return [n / 10, n % 10]; }
  `);
  assert.deepEqual(exports.rotate(1, 2), [-2, 1]);
  const [ptr, len] = exports.split(42);
  assert.deepEqual([...new Int32Array(exports.memory.buffer, ptr, len)], [4, 2]);
});

test('bounds checks can be compiled out', () => {
  const source = 'fn get(a: [int], i: int) -> int { return a[i]; }\nfn make() -> [int] { return [5, 6, 7]; }';
  const checked = run(source);
  const unchecked = run(source, { boundsChecks: false });
  const [ptr, len] = unchecked.exports.make();
  assert.equal(unchecked.exports.get(ptr, len, 2), 7);
  assert.ok(unchecked.result.bytes.length < checked.result.bytes.length);
  assert.equal(unchecked.result.wat().includes('$oob'), false);
});
