// Differential fuzzing: random programs are compiled by Flint and, in parallel, translated to
// JavaScript with the same semantics spelled out. Any disagreement is a compiler bug.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from './helpers.js';

function mulberry32(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const truncSat = (x) => (Number.isNaN(x) ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.trunc(x))) | 0);
const fmod = (a, b) => a - b * Math.trunc(a / b);
const iabs = (x) => { const m = x >> 31; return ((x ^ m) - m) | 0; };
const JS_ENV = { truncSat, fmod, iabs, imul: Math.imul };

/** Generates matching (flint, js) expression pairs of a requested type. */
class ExprGen {
  constructor(rand, vars) {
    this.rand = rand;
    this.vars = vars; // { int: [names], float: [names], bool: [names] }
  }

  pick(items) { return items[Math.floor(this.rand() * items.length)]; }

  int(depth) {
    const r = this.rand();
    if (depth <= 0 || r < 0.2) {
      if (this.vars.int.length > 0 && this.rand() < 0.6) { const v = this.pick(this.vars.int); return [v, v]; }
      const lit = this.pick([0, 1, 2, 3, 7, 31, 32, 255, 65536, 2147483647, Math.floor(this.rand() * 2000) - 1000]);
      return [String(lit), String(lit)];
    }
    const d = depth - 1;
    if (r < 0.5) {
      const op = this.pick(['+', '-', '*', '&', '|', '^', '<<', '>>', '>>>']);
      const [a, ja] = this.int(d);
      const [b, jb] = this.int(d);
      return [`(${a} ${op} ${b})`, op === '*' ? `imul(${ja}, ${jb})` : `((${ja} ${op} ${jb}) | 0)`];
    }
    if (r < 0.6) {
      // Divisors are forced into 1..256 so that neither engine traps.
      const op = this.pick(['/', '%']);
      const [a, ja] = this.int(d);
      const [b, jb] = this.int(d);
      return [`(${a} ${op} ((${b} & 255) + 1))`, `((${ja} ${op} ((${jb} & 255) + 1)) | 0)`];
    }
    if (r < 0.7) {
      const [a, ja] = this.int(d);
      return this.rand() < 0.5 ? [`(-${a})`, `((- ${ja}) | 0)`] : [`(~${a})`, `(~ ${ja})`];
    }
    if (r < 0.8) {
      const [c, jc] = this.bool(d);
      const [a, ja] = this.int(d);
      const [b, jb] = this.int(d);
      return [`(${c} ? ${a} : ${b})`, `(${jc} ? ${ja} : ${jb})`];
    }
    if (r < 0.9) {
      const fn = this.pick(['min', 'max', 'abs']);
      const [a, ja] = this.int(d);
      if (fn === 'abs') return [`abs(${a})`, `iabs(${ja})`];
      const [b, jb] = this.int(d);
      return [`${fn}(${a}, ${b})`, `Math.${fn}(${ja}, ${jb})`];
    }
    const [f, jf] = this.float(d);
    return this.rand() < 0.7 ? [`int(${f})`, `truncSat(${jf})`] : (([b, jb]) => [`int(${b})`, `(${jb} ? 1 : 0)`])(this.bool(d));
  }

  float(depth) {
    const r = this.rand();
    if (depth <= 0 || r < 0.2) {
      if (this.vars.float.length > 0 && this.rand() < 0.6) { const v = this.pick(this.vars.float); return [v, v]; }
      const lit = this.pick(['0.0', '1.0', '0.5', '2.0', '-1.5', '3.25', '1e10', '1e-7', '100.0']);
      return [lit, lit];
    }
    const d = depth - 1;
    if (r < 0.55) {
      const op = this.pick(['+', '-', '*', '/', '%']);
      const [a, ja] = this.float(d);
      const [b, jb] = this.float(d);
      return [`(${a} ${op} ${b})`, op === '%' ? `fmod(${ja}, ${jb})` : `(${ja} ${op} ${jb})`];
    }
    if (r < 0.7) {
      const fn = this.pick(['sqrt', 'floor', 'ceil', 'trunc', 'abs']);
      const [a, ja] = this.float(d);
      return [`${fn}(${a})`, `Math.${fn}(${ja})`];
    }
    if (r < 0.8) {
      const fn = this.pick(['min', 'max']);
      const [a, ja] = this.float(d);
      const [b, jb] = this.float(d);
      return [`${fn}(${a}, ${b})`, `Math.${fn}(${ja}, ${jb})`];
    }
    if (r < 0.87) {
      const [c, jc] = this.bool(d);
      const [a, ja] = this.float(d);
      const [b, jb] = this.float(d);
      return [`(${c} ? ${a} : ${b})`, `(${jc} ? ${ja} : ${jb})`];
    }
    if (r < 0.93) {
      const [a, ja] = this.float(d);
      return [`(-${a})`, `(- ${ja})`];
    }
    // Implicit widening: an int expression used where a float is expected.
    const [a, ja] = this.int(d);
    const [b, jb] = this.float(d);
    return [`(${a} + ${b})`, `(${ja} + ${jb})`];
  }

  bool(depth) {
    const r = this.rand();
    if (depth <= 0 || r < 0.15) {
      if (this.vars.bool.length > 0 && this.rand() < 0.5) { const v = this.pick(this.vars.bool); return [v, v]; }
      return this.rand() < 0.5 ? ['true', 'true'] : ['false', 'false'];
    }
    const d = depth - 1;
    if (r < 0.5) {
      const op = this.pick(['<', '<=', '>', '>=', '==', '!=']);
      const [a, ja] = this.rand() < 0.5 ? this.int(d) : this.float(d);
      const [b, jb] = this.rand() < 0.5 ? this.int(d) : this.float(d);
      return [`(${a} ${op} ${b})`, `(${ja} ${op === '==' ? '===' : op === '!=' ? '!==' : op} ${jb})`];
    }
    if (r < 0.85) {
      const op = this.pick(['&&', '||', '==', '!=']);
      const [a, ja] = this.bool(d);
      const [b, jb] = this.bool(d);
      return [`(${a} ${op} ${b})`, `(${ja} ${op === '==' ? '===' : op === '!=' ? '!==' : op} ${jb})`];
    }
    const [a, ja] = this.bool(d);
    return [`(!${a})`, `(!${ja})`];
  }
}

const same = (a, b) => Object.is(a, b) || (Number.isNaN(a) && Number.isNaN(b));
const INT_INPUTS = [0, 1, -1, 2, 7, -8, 255, 1000, 65537, 2147483647, -2147483648, 123456789];
const FLOAT_INPUTS = [0, -0, 1, -1, 0.5, 2.75, -3.5, 1e9, -1e-9, 1e300, Infinity, NaN];

test('random expressions agree with a JavaScript reference', () => {
  const rand = mulberry32(0xf117);
  const gen = new ExprGen(rand, { int: ['a', 'b'], float: ['x', 'y'], bool: ['p'] });
  const params = '(a: int, b: int, x: float, y: float, p: bool)';
  for (let batch = 0; batch < 40; batch += 1) {
    const cases = [];
    for (let i = 0; i < 25; i += 1) {
      const type = ['int', 'float', 'bool'][i % 3];
      const [flint, js] = gen[type](2 + Math.floor(rand() * 4));
      cases.push({ type, flint, js });
    }
    const source = cases.map((c, i) => `fn f${i}${params} -> ${c.type} { return ${c.flint}; }`).join('\n');
    const { exports } = run(source);
    cases.forEach((c, i) => {
      // eslint-disable-next-line no-new-func
      const reference = new Function('env', 'a', 'b', 'x', 'y', 'p', `const { truncSat, fmod, iabs, imul } = env; return ${c.js};`);
      for (let k = 0; k < 12; k += 1) {
        const args = [INT_INPUTS[Math.floor(rand() * 12)], INT_INPUTS[Math.floor(rand() * 12)], FLOAT_INPUTS[Math.floor(rand() * 12)], FLOAT_INPUTS[Math.floor(rand() * 12)], rand() < 0.5];
        const expected = reference(JS_ENV, ...args);
        const actual = exports[`f${i}`](...args);
        const normalised = c.type === 'bool' ? (expected ? 1 : 0) : expected;
        assert.ok(same(actual, normalised), `mismatch for ${c.flint}\n  args: ${args.join(', ')}\n  flint: ${actual}\n  js:    ${normalised}`);
      }
    });
  }
});

test('random constant expressions fold to the same value they compute at run time', () => {
  const rand = mulberry32(0xc0de);
  const gen = new ExprGen(rand, { int: [], float: [], bool: [] });
  for (let batch = 0; batch < 20; batch += 1) {
    const cases = [];
    for (let i = 0; i < 30; i += 1) {
      const type = ['int', 'float', 'bool'][i % 3];
      const [flint, js] = gen[type](2 + Math.floor(rand() * 4));
      cases.push({ type, flint, js });
    }
    const { exports } = run(cases.map((c, i) => `fn f${i}() -> ${c.type} { return ${c.flint}; }`).join('\n'));
    cases.forEach((c, i) => {
      // eslint-disable-next-line no-new-func
      const expected = new Function('env', `const { truncSat, fmod, iabs, imul } = env; return ${c.js};`)(JS_ENV);
      const actual = exports[`f${i}`]();
      assert.ok(same(actual, c.type === 'bool' ? (expected ? 1 : 0) : expected), `mismatch for ${c.flint}\n  flint: ${actual}\n  js:    ${expected}`);
    });
  }
});

/** Generates matching (flint, js) statement lists over int variables, an int array and a struct. */
class ProgramGen extends ExprGen {
  constructor(rand) {
    super(rand, { int: ['v0', 'v1', 'v2'], float: ['f0'], bool: ['b0'] });
    this.loopId = 0;
  }

  index() {
    const [e, je] = this.int(2);
    return [`(${e} & 7)`, `(${je} & 7)`];
  }

  stmt(depth, inLoop) {
    const r = this.rand();
    const ind = '  ';
    if (r < 0.25) {
      const v = this.pick(this.vars.int);
      const [e, je] = this.int(3);
      return [`${ind}${v} = ${e};`, `${ind}${v} = ${je};`];
    }
    if (r < 0.37) {
      const v = this.pick(this.vars.int);
      const op = this.pick(['+', '-', '*', '^', '|', '&']);
      const [e, je] = this.int(2);
      return [`${ind}${v} ${op}= ${e};`, `${ind}${v} = ${op === '*' ? `imul(${v}, ${je})` : `((${v} ${op} ${je}) | 0)`};`];
    }
    if (r < 0.47) {
      const [i, ji] = this.index();
      const [e, je] = this.int(3);
      return this.rand() < 0.5
        ? [`${ind}arr[${i}] = ${e};`, `${ind}arr[${ji}] = ${je};`]
        : [`${ind}arr[${i}] += ${e};`, `${ind}{ const k = ${ji}; arr[k] = (arr[k] + ${je}) | 0; }`];
    }
    if (r < 0.55) {
      const [e, je] = this.float(3);
      return this.rand() < 0.5 ? [`${ind}f0 = ${e};`, `${ind}f0 = ${je};`] : [`${ind}pt.y = pt.x + ${e}; pt.x = ${e};`, `${ind}pt.y = pt.x + ${je}; pt.x = ${je};`];
    }
    if (r < 0.6) {
      const [e, je] = this.bool(3);
      return [`${ind}b0 = ${e};`, `${ind}b0 = ${je};`];
    }
    if (r < 0.66) {
      const v = this.pick(this.vars.int);
      const [i, ji] = this.index();
      return [`${ind}${v} = arr[${i}] + int(pt.x) + len(arr);`, `${ind}${v} = (((arr[${ji}] + truncSat(pt.x)) | 0) + 8) | 0;`];
    }
    if (inLoop && r < 0.72) {
      const [c, jc] = this.bool(2);
      const kw = this.rand() < 0.5 ? 'break' : 'continue';
      return [`${ind}if ${c} { ${kw}; }`, `${ind}if (${jc}) { ${kw}; }`];
    }
    if (depth <= 0) {
      const v = this.pick(this.vars.int);
      return [`${ind}${v} += 1;`, `${ind}${v} = (${v} + 1) | 0;`];
    }
    if (r < 0.84) {
      const [c, jc] = this.bool(3);
      const [t, jt] = this.block(depth - 1, inLoop);
      const [e, je] = this.block(depth - 1, inLoop);
      return this.rand() < 0.6
        ? [`${ind}if ${c} {\n${t}\n${ind}} else {\n${e}\n${ind}}`, `${ind}if (${jc}) {\n${jt}\n${ind}} else {\n${je}\n${ind}}`]
        : [`${ind}if ${c} {\n${t}\n${ind}}`, `${ind}if (${jc}) {\n${jt}\n${ind}}`];
    }
    this.loopId += 1;
    const i = `i${this.loopId}`;
    const [body, jbody] = this.block(depth - 1, true);
    if (r < 0.93) {
      const [n, jn] = this.int(1);
      const bound = [`(${n} & 7)`, `(${jn} & 7)`];
      return [
        `${ind}for ${i} in 0..${bound[0]} {\n${body}\n${ind}v0 += ${i};\n${ind}}`,
        `${ind}for (let ${i} = 0, end = ${bound[1]}; ${i} < end; ${i} += 1) {\n${jbody}\n${ind}v0 = (v0 + ${i}) | 0;\n${ind}}`,
      ];
    }
    // `while` with a budget so that it always terminates; the budget is spent before the body so `continue` is safe.
    const [c, jc] = this.bool(2);
    return [
      `${ind}let ${i} = 0;\n${ind}while ${i} < 6 && ${c} {\n${ind}${i} += 1;\n${body}\n${ind}}`,
      `${ind}let ${i} = 0;\n${ind}while (${i} < 6 && ${jc}) {\n${ind}${i} += 1;\n${jbody}\n${ind}}`,
    ];
  }

  block(depth, inLoop) {
    const flint = [];
    const js = [];
    const count = 1 + Math.floor(this.rand() * 4);
    for (let i = 0; i < count; i += 1) {
      const [f, j] = this.stmt(depth, inLoop);
      flint.push(f);
      js.push(j);
    }
    return [flint.join('\n'), js.join('\n')];
  }
}

test('random programs with control flow, arrays and structs agree with a JavaScript reference', () => {
  const rand = mulberry32(0x5eed);
  for (let n = 0; n < 150; n += 1) {
    const gen = new ProgramGen(rand);
    const [body, jbody] = gen.block(3, false);
    const source = `struct Pt { x: float, y: float }
fn run(v0: int, v1: int, v2: int, f0: float, b0: bool) -> float {
  let arr = [1, 2, 3, 4, 5, 6, 7, 8];
  let pt = Pt(f0, 1.5);
${body}
  let h = v0 ^ v1 * 31 ^ v2 * 17;
  for k in 0..8 { h = h * 33 ^ arr[k]; }
  return h + f0 + pt.x * 3 + pt.y + (b0 ? 0.25 : 0);
}`;
    const jsSource = `const { truncSat, fmod, iabs, imul } = env;
  const arr = [1, 2, 3, 4, 5, 6, 7, 8];
  const pt = { x: f0, y: 1.5 };
${jbody}
  let h = (v0 ^ imul(v1, 31) ^ imul(v2, 17)) | 0;
  for (let k = 0; k < 8; k += 1) h = (imul(h, 33) ^ arr[k]) | 0;
  return h + f0 + pt.x * 3 + pt.y + (b0 ? 0.25 : 0);`;
    const { exports } = run(source);
    // eslint-disable-next-line no-new-func
    const reference = new Function('env', 'v0', 'v1', 'v2', 'f0', 'b0', jsSource);
    for (let k = 0; k < 6; k += 1) {
      const args = [INT_INPUTS[Math.floor(rand() * 12)], INT_INPUTS[Math.floor(rand() * 12)], Math.floor(rand() * 100) - 50, [0.5, -2.25, 100, 1e-3][k % 4], k % 2 === 0];
      const expected = reference(JS_ENV, ...args);
      const actual = exports.run(...args);
      assert.ok(same(actual, expected), `program ${n} disagrees for args ${args.join(', ')}\n  flint: ${actual}\n  js:    ${expected}\n${source}`);
    }
  }
});
