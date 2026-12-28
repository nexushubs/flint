import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { diagnose, expectOutput, run, runtimeError } from './helpers.js';

test('reserves the memory export and accepts identifiers that resemble JS properties', () => {
  assert.match(diagnose('fn memory() {}')[0].message, /memory.*reserved/);
  assert.match(diagnose('let n: constructor = 1;')[0].message, /unknown type/);
  expectOutput('fn constructor() -> int { return 9; } print(constructor());', ['9']);
});

test('nested prints finish first and preserve argument values and order', () => {
  expectOutput(`
    struct Point { x: int, y: int }
    let a = [Point(1, 2)];
    fn f() -> int { a[0].x += 1; print("inner", a[0].x); return 42; }
    print("outer", a[0], f(), a[0], f(), a[0]);
  `, ['inner 2', 'inner 3', 'outer Point(1, 2) 42 Point(2, 2) 42 Point(3, 2)']);
});

test('user declarations cannot change prelude calls or collide with WAT import names', () => {
  expectOutput('struct clamp { x: int } print(clamp(9), rgb(0, 0, 0));', ['clamp(9) -16777216']);
  const { result } = run('fn print_i32() {} print(42); print_i32();');
  assert.match(result.wat(), /call \$print_i32#2/);
  assert.match(result.wat(), /call \$print_i32\n/);
});

test('literal and computed global initializers both respect statement order', () => {
  expectOutput('fn read() -> int {return x;} print(read()); let x = 7; print(read());', ['0', '7']);
  expectOutput('fn read() -> int {return x;} print(read()); let x = int(sqrt(49)); print(read());', ['0', '7']);
});

test('rejects invalid screens before size arithmetic can wrap', () => {
  for (const dims of ['-1, -1', '0, 3', '2, 0', '65536, 65536', '2147483647, 9']) {
    assert.match(runtimeError(`screen(${dims});`).message, /cannot allocate.*screen/);
  }
});

test('deep input and oversized aggregate types return diagnostics', () => {
  assert.match(diagnose('let x = ' + '('.repeat(20000) + '1' + ')'.repeat(20000) + ';')[0].message, /deeply/);
  const types = Array.from({ length: 15 }, (_, i) => `struct S${i + 1} { a: S${i}, b: S${i} }`).join('\n');
  assert.match(diagnose('struct S0 { x: int }\n' + types)[0].message, /1000/);
});

test('inlined integer division reports the offending line', () => {
  assert.equal(runtimeError('fn div(x: int) -> int {\n return 12 / x;\n}\nprint(div(0));').line, 2);
});

const examples = new URL('../examples/', import.meta.url);
for (const file of readdirSync(examples).filter((name) => name.endsWith('.flint'))) {
  test(`example ${file} executes and produces output`, () => {
    const { program, output } = run(readFileSync(new URL(file, examples), 'utf8'));
    if (file === 'benchmark.flint') {
      assert.match(output.join('\n'), /348513 primes/);
      assert.match(output.join('\n'), /fib\(32\) = 2178309/);
      return;
    }
    program.setMouse(80, 50, true);
    for (let i = 0; i < 3; i += 1) program.frame(i / 60);
    const pixels = program.pixels();
    assert.equal(pixels.length, program.width * program.height * 4);
    assert.ok(pixels.some((v) => v !== 0));
  });
}

const cli = fileURLToPath(new URL('../bin/flint.mjs', import.meta.url));
function fixture(t, source) {
  const cwd = mkdtempSync(join(tmpdir(), 'flint-cli-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, 'hello.flint'), source);
  const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', timeout: 8000 });
  return { invoke, read: (name) => readFileSync(join(cwd, name)) };
}

test('CLI validates, emits WAT and usable Wasm, and drives time and mouse input', (t) => {
  const { invoke, read } = fixture(t, 'fn frame(t: float) { print(t, mouse_x(), mouse_y(), mouse_down()); }');
  assert.equal(invoke('check', 'hello.flint').status, 0);
  assert.match(invoke('wat', 'hello.flint').stdout, /\(module/);
  assert.equal(invoke('build', 'hello.flint').status, 0);
  assert.ok(WebAssembly.validate(read('hello.wasm')));
  const result = invoke('run', 'hello.flint', '--frames', '2', '--dt', '0.5', '--mouse', '3,8');
  assert.equal(result.stdout, '0.0 3.0 8.0 true\n0.5 3.0 8.0 true\n');
});

test('CLI renders a scaled static PNG with the expected transparent and colored pixels', (t) => {
  const { invoke, read } = fixture(t, 'screen(2, 1); pixel(0, 0, rgb(1, 0, 0));');
  assert.equal(invoke('render', 'hello.flint', '--scale', '2', '-o', 'image.png').status, 0);
  const png = read('image.png');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [4, 2]);
  const row = [0, 255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0];
  assert.deepEqual([...inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)))], [...row, ...row]);
});

test('CLI rejects bad options, unsafe output paths and I/O failures cleanly', (t) => {
  const { invoke, read } = fixture(t, 'screen(1, 1);');
  for (const flag of ['--dt=Infinity', '--frames=0', '--scale=1.2', '--mouse=1,', '--invalid']) {
    assert.equal(invoke('render', 'hello.flint', flag).status, 2);
  }
  assert.equal(invoke('build', 'hello.flint', '-o', 'hello.flint').status, 2);
  assert.equal(read('hello.flint').toString(), 'screen(1, 1);');
  assert.match(invoke('render', 'hello.flint', '--scale=100000').stderr, /exceeds/);
  const missing = invoke('check', 'missing.flint');
  assert.equal(missing.status, 1);
  assert.doesNotMatch(missing.stderr, /node:internal|at file:/);
});
