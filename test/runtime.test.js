import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runtimeError, run, build } from './helpers.js';

test('out-of-bounds access reports the index, the length and the line', () => {
  assert.deepEqual(runtimeError('let a = [1, 2, 3];\nlet i = 3;\n\nlet x = a[i];'), {
    message: 'index 3 is out of bounds for an array of length 3', line: 4, fn: null,
  });
  assert.deepEqual(runtimeError('let a = [0.5; 4];\nfn poke(i: int) {\n  let unrelated = 1;\n  a[i] = 1.0;\n}\npoke(-1);'), {
    message: 'index -1 is out of bounds for an array of length 4', line: 4, fn: 'poke',
  });
});

test('out-of-bounds access inside an inlined function points into that function', () => {
  const err = runtimeError('fn at(a: [int], i: int) -> int {\n  return a[i];\n}\nlet a = [1];\nlet x = at(a, 0);\nlet y = at(a, 9);');
  assert.equal(err.line, 2);
  assert.match(err.message, /index 9 is out of bounds for an array of length 1/);
});

test('engine traps are mapped back to source lines through the debug table', () => {
  assert.deepEqual(runtimeError('fn div(a: int, b: int) -> int {\n  let x = a + 1;\n  let y = x * 2;\n  return y / b;\n}\nlet zero = 0;\nlet r = div(1, zero);'), {
    message: 'integer division by zero', line: 4, fn: 'div',
  });
  assert.deepEqual(runtimeError('let zero = 0;\nlet ok = 5;\nlet r = ok % zero;'), { message: 'integer division by zero', line: 3, fn: null });
  assert.deepEqual(runtimeError('let m = -2147483647 - 1;\nlet d = -1;\nlet r = m / d;'), { message: 'integer overflow', line: 3, fn: null });
});

test('unbounded recursion is reported as a stack overflow', () => {
  const err = runtimeError('fn down(n: int) -> int {\n  if n < 0 { return 0; }\n  return down(n + 1) + 1;\n}\nlet r = down(0);');
  assert.match(err.message, /stack overflow/);
  assert.equal(err.fn, 'down');
  assert.ok(err.line === 2 || err.line === 3, `unexpected line ${err.line}`);
});

test('impossible allocations fail cleanly', () => {
  assert.deepEqual(runtimeError('let n = -1;\nlet a = [0; n];'), { message: 'cannot allocate an array of length -1', line: 2, fn: null });
  assert.match(runtimeError('let a = [0.0; 2000000000];').message, /cannot allocate an array of length 2000000000/);
  assert.match(runtimeError('let n = 100000000;\nlet a = [0.0; n];\nlet b = [0.0; n];').message, /cannot allocate/);
  assert.match(runtimeError('screen(-5, 10);').message, /cannot allocate/);
});

test('a failing frame leaves earlier output intact', () => {
  const { program, output, result } = run('let a = [0; 2];\nfn frame(t: float) {\n  print("frame", int(t));\n  a[int(t)] = 1;\n}');
  program.frame(0);
  program.frame(1);
  assert.throws(() => program.frame(2), /index 2 is out of bounds/);
  assert.deepEqual(output, ['frame 0', 'frame 1', 'frame 2']);
  assert.ok(result.debug.lines.length > 0);
});

test('the debug table is ordered and stays inside function bodies', () => {
  const { debug, bytes } = build('fn f(n: int) -> int {\n  let a = n * 2;\n  return a + 1;\n}\nlet x = f(2);\nprint(x);');
  const offsets = debug.lines.map((mark) => mark.offset);
  assert.deepEqual(offsets, [...offsets].sort((a, b) => a - b));
  for (const mark of debug.lines) {
    assert.ok(debug.funcs.some((fn) => mark.offset >= fn.start && mark.offset < fn.end));
    assert.ok(mark.offset < bytes.length);
  }
  assert.deepEqual(debug.funcs.map((fn) => fn.name), ['f', '__start']);
});

test('retains arithmetic trap locations when the engine omits Wasm byte offsets', async () => {
  const { describeError } = await import('../src/host/runtime.js');
  const { program, result } = run('fn frame() {\n let n = 0;\n print(5 / n);\n}');
  assert.throws(() => program.frame(1), (err) => {
    const fn = result.debug.funcs.find((item) => item.name === 'frame');
    err.stack = `frame@wasm-function[${fn.index}]`;
    assert.deepEqual(describeError(err, result.debug), { message: 'integer division by zero', line: 3, fn: 'frame' });
    return true;
  });
});
