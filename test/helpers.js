import assert from 'node:assert/strict';
import { compile, formatDiagnostic } from '../src/compiler/index.js';
import { load, describeError } from '../src/host/runtime.js';

/** Compiles `source`, failing the test with rendered diagnostics if it does not compile. */
export function build(source, options) {
  const result = compile(source, options);
  if (!result.ok) {
    assert.fail(`expected program to compile:\n${result.diagnostics.map((d) => formatDiagnostic(d, result.file)).join('\n')}`);
  }
  assert.ok(WebAssembly.validate(result.bytes), 'compiler produced an invalid module');
  return result;
}

/** Compiles and runs `source`; returns the printed lines and the live program. */
export function run(source, options) {
  const result = build(source, options);
  const output = [];
  const program = load(result.bytes, { onPrint: (line) => output.push(line) });
  program.start();
  return { output, program, exports: program.exports, result };
}

/** Asserts that running `source` prints exactly `expected` (an array of lines). */
export function expectOutput(source, expected) {
  assert.deepEqual(run(source).output, expected);
}

/** Runs `source` expecting a runtime failure; returns `{ message, line, fn }`. */
export function runtimeError(source) {
  const result = build(source);
  try {
    load(result.bytes).start();
  } catch (err) {
    return describeError(err, result.debug);
  }
  return assert.fail('expected a runtime error');
}

/** Compiles `source` expecting failure; returns its diagnostics. */
export function diagnose(source) {
  const result = compile(source);
  assert.equal(result.ok, false, 'expected compilation to fail');
  return result.diagnostics;
}
