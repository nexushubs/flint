import { diagnostic } from './diagnostics.js';

export const KEYWORDS = new Set(['fn', 'let', 'const', 'struct', 'if', 'else', 'while', 'for', 'in', 'return', 'break', 'continue', 'true', 'false']);

// Longest first, so that maximal munch falls out of a linear scan.
const OPERATORS = [
  '>>>=', '>>>', '<<=', '>>=', '..', '->', '==', '!=', '<=', '>=', '&&', '||', '<<', '>>',
  '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
  '+', '-', '*', '/', '%', '<', '>', '=', '!', '&', '|', '^', '~',
  '(', ')', '{', '}', '[', ']', ',', ';', ':', '.', '?',
];

const ESCAPES = { n: '\n', t: '\t', r: '\r', 0: '\0', '"': '"', '\\': '\\' };

const isDigit = (ch) => ch >= '0' && ch <= '9';
const isHexDigit = (ch) => isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
const isIdentStart = (ch) => (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
const isIdentChar = (ch) => isIdentStart(ch) || isDigit(ch);

/**
 * Splits source text into tokens. Never throws: malformed input is reported through `errors`.
 * With `trivia`, comments and unknown characters are kept as tokens so that an editor can
 * colour every character of the buffer.
 */
export function tokenize(source, { trivia = false } = {}) {
  const tokens = [];
  const errors = [];
  const n = source.length;
  let i = 0;

  const push = (kind, cat, start, value) => tokens.push({ kind, cat, start, end: i, value });
  const fail = (message, start, end, hint) => errors.push(diagnostic(message, start, end, hint));
  const skipWhile = (pred) => { while (i < n && pred(source[i])) i += 1; };

  while (i < n) {
    const ch = source[i];
    const start = i;

    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
    } else if (ch === '/' && source[i + 1] === '/') {
      skipWhile((c) => c !== '\n');
      if (trivia) push('comment', 'comment', start);
    } else if (ch === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      if (close < 0) fail('unterminated block comment', start, start + 2);
      i = close < 0 ? n : close + 2;
      if (trivia) push('comment', 'comment', start);
    } else if (isIdentStart(ch)) {
      skipWhile(isIdentChar);
      const text = source.slice(start, i);
      if (KEYWORDS.has(text)) push(text, 'kw', start, text);
      else push('ident', 'ident', start, text);
    } else if (isDigit(ch)) {
      let value = 0;
      let isFloat = false;
      if (ch === '0' && (source[i + 1] === 'x' || source[i + 1] === 'X')) {
        i += 2;
        const digitsStart = i;
        skipWhile((c) => isHexDigit(c) || c === '_');
        const digits = source.slice(digitsStart, i).replace(/_/g, '').replace(/^0+(?=.)/, '');
        if (!digits || (i < n && isIdentChar(source[i]))) {
          skipWhile(isIdentChar);
          fail('invalid hexadecimal literal', start, i);
        } else if (digits.length > 8) {
          fail('hexadecimal literal does not fit in 32 bits', start, i);
        } else {
          value = parseInt(digits, 16) | 0;
        }
      } else {
        skipWhile((c) => isDigit(c) || c === '_');
        if (source[i] === '.' && i + 1 < n && isDigit(source[i + 1])) {
          isFloat = true;
          i += 1;
          skipWhile((c) => isDigit(c) || c === '_');
        }
        const exp = source[i] === 'e' || source[i] === 'E';
        const sign = source[i + 1] === '+' || source[i + 1] === '-';
        if (exp && i + 1 < n && (isDigit(source[i + 1]) || (sign && i + 2 < n && isDigit(source[i + 2])))) {
          isFloat = true;
          i += 2;
          skipWhile(isDigit);
        }
        if (i < n && isIdentStart(source[i])) {
          skipWhile(isIdentChar);
          fail('invalid number literal', start, i);
        } else {
          value = Number(source.slice(start, i).replace(/_/g, ''));
          if (!isFloat && value > 2147483647) {
            fail('integer literal is too large for `int`', start, i, 'the largest `int` is 2147483647; write a `float` literal such as `1e10` for bigger values');
            value = 0;
          }
        }
      }
      tokens.push({ kind: 'num', cat: 'num', start, end: i, value, isFloat });
    } else if (ch === '"') {
      let value = '';
      let closed = false;
      i += 1;
      while (i < n && source[i] !== '\n') {
        const c = source[i];
        if (c === '"') { closed = true; i += 1; break; }
        if (c === '\\' && i + 1 < n) {
          const esc = ESCAPES[source[i + 1]];
          if (esc === undefined) fail(`unknown escape sequence \`\\${source[i + 1]}\``, i, i + 2);
          value += esc ?? source[i + 1];
          i += 2;
        } else {
          value += c;
          i += 1;
        }
      }
      if (!closed) fail('unterminated string literal', start, i);
      push('str', 'str', start, value);
    } else {
      const op = OPERATORS.find((candidate) => source.startsWith(candidate, i));
      if (op) {
        i += op.length;
        push(op, 'op', start, op);
      } else {
        i += source.codePointAt(i) > 0xffff ? 2 : 1;
        fail(`unexpected character \`${source.slice(start, i)}\``, start, i);
        if (trivia) push('error', 'error', start);
      }
    }
  }

  push('eof', 'eof', n);
  return { tokens, errors };
}
