import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize } from '../src/compiler/lexer.js';

const kinds = (source) => tokenize(source).tokens.map((token) => token.kind);
const values = (source) => tokenize(source).tokens.filter((token) => token.kind === 'num').map((token) => token.value);

test('operators use maximal munch', () => {
  assert.deepEqual(kinds('a >>>= b >>> c >>= d >> e >= f > g'), ['ident', '>>>=', 'ident', '>>>', 'ident', '>>=', 'ident', '>>', 'ident', '>=', 'ident', '>', 'ident', 'eof']);
  assert.deepEqual(kinds('a->b..c.d'), ['ident', '->', 'ident', '..', 'ident', '.', 'ident', 'eof']);
});

test('a range after an integer is not a float', () => {
  assert.deepEqual(kinds('0..10'), ['num', '..', 'num', 'eof']);
  assert.deepEqual(tokenize('1.5..2').tokens.map((t) => [t.kind, t.value]).slice(0, 3), [['num', 1.5], ['..', '..'], ['num', 2]]);
});

test('number literals', () => {
  assert.deepEqual(values('0 42 1_000_000 3.25 1e3 2.5e-3 0xff 0xFFFF_FFFF 0x8000_0000'), [0, 42, 1000000, 3.25, 1000, 0.0025, 255, -1, -2147483648]);
  const floats = tokenize('1 1.0 1e0 0x1').tokens.slice(0, 4).map((t) => t.isFloat);
  assert.deepEqual(floats, [false, true, true, false]);
});

test('malformed numbers are reported without derailing the lexer', () => {
  for (const [source, message] of [['12abc', 'invalid number'], ['0x', 'invalid hexadecimal'], ['0x1FFFFFFFF', 'does not fit'], ['4294967296', 'too large']]) {
    const { tokens, errors } = tokenize(`${source} + 1`);
    assert.equal(errors.length, 1, source);
    assert.match(errors[0].message, new RegExp(message));
    assert.deepEqual(tokens.map((t) => t.kind), ['num', '+', 'num', 'eof']);
  }
});

test('strings and escapes', () => {
  const { tokens, errors } = tokenize('"a\\n\\"b\\"\\\\"');
  assert.equal(errors.length, 0);
  assert.equal(tokens[0].value, 'a\n"b"\\');
  assert.match(tokenize('"abc').errors[0].message, /unterminated string/);
  assert.match(tokenize('"\\q"').errors[0].message, /unknown escape/);
});

test('comments are skipped, or kept as trivia on request', () => {
  assert.deepEqual(kinds('a // b\n/* c\n d */ e'), ['ident', 'ident', 'eof']);
  assert.deepEqual(tokenize('a // b', { trivia: true }).tokens.map((t) => t.cat), ['ident', 'comment', 'eof']);
  assert.match(tokenize('/* never closed').errors[0].message, /unterminated block comment/);
});

test('unknown characters are reported with their position', () => {
  const { errors } = tokenize('let x = 1 @ 2;');
  assert.equal(errors.length, 1);
  assert.deepEqual([errors[0].start, errors[0].end], [10, 11]);
});

test('trivia mode covers every non-blank character exactly once', () => {
  const source = 'fn f(x: int) -> int { // hi\n  return x # 1 + "s"; /* c */ }\n';
  const { tokens } = tokenize(source, { trivia: true });
  let covered = '';
  let last = 0;
  for (const token of tokens) {
    assert.ok(token.start >= last, 'tokens must not overlap');
    covered += source.slice(token.start, token.end);
    last = token.end;
  }
  assert.equal(covered.replace(/\s/g, ''), source.replace(/\s/g, ''));
});
