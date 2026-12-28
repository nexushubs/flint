// Prints a module description in the WebAssembly text format, annotated with the source lines
// each run of instructions was generated from.

const formatF64 = (value) => {
  if (Number.isNaN(value)) return 'nan';
  if (!Number.isFinite(value)) return value > 0 ? 'inf' : '-inf';
  return Object.is(value, -0) ? '-0' : String(value);
};

const escapeData = (bytes) => bytes.map((byte) => (
  byte >= 0x20 && byte < 0x7f && byte !== 0x22 && byte !== 0x5c ? String.fromCharCode(byte) : `\\${byte.toString(16).padStart(2, '0')}`
)).join('');

const signature = (params, results) => [
  ...params.map((type) => ` (param ${type})`),
  ...(results.length > 0 ? [` (result ${results.join(' ')})`] : []),
].join('');

function localNames(fn) {
  const used = new Set();
  const total = fn.params.length + fn.locals.length;
  return Array.from({ length: total }, (_, i) => {
    const base = fn.localNames?.[i] ?? `t${i}`;
    let unique = base;
    for (let n = 2; used.has(unique); n += 1) unique = `${base}#${n}`;
    used.add(unique);
    return `$${unique}`;
  });
}

export function printWat(mod, file = null) {
  const out = ['(module'];
  // Imported host functions and user functions can have the same external name.
  const functionNames = new Map();
  const used = new Set();
  for (const fn of [...mod.funcs, ...mod.imports]) {
    let name = fn.name;
    for (let n = 2; used.has(name); n += 1) name = `${fn.name}#${n}`;
    used.add(name);
    functionNames.set(fn, name);
  }
  for (const fn of mod.imports) {
    out.push(`  (import "${fn.module}" "${fn.name}" (func $${functionNames.get(fn)}${signature(fn.params, fn.results)}))`);
  }
  out.push(`  (memory (export "memory") ${mod.memory.min} ${mod.memory.max})`);
  for (const global of mod.globals) {
    const exported = global.export ? ` (export "${global.export}")` : '';
    const value = global.type === 'f64' ? formatF64(global.init) : global.init;
    out.push(`  (global $${global.name}${exported} (mut ${global.type}) (${global.type}.const ${value}))`);
  }
  if (mod.data.bytes.length > 0) out.push(`  (data (i32.const ${mod.data.offset}) "${escapeData(mod.data.bytes)}")`);

  for (const fn of mod.funcs) {
    const names = localNames(fn);
    const exported = fn.export ? ` (export "${fn.export}")` : '';
    const params = fn.params.map((type, i) => ` (param ${names[i]} ${type})`).join('');
    const results = fn.results.length > 0 ? ` (result ${fn.results.join(' ')})` : '';
    out.push('', `  (func $${functionNames.get(fn)}${exported}${params}${results}`);
    if (fn.locals.length > 0) {
      out.push(`    ${fn.locals.map((type, i) => `(local ${names[fn.params.length + i]} ${type})`).join(' ')}`);
    }
    let depth = 2;
    let line = 0;
    for (const [op, arg] of fn.body) {
      if (op === 'end' || op === 'else') depth -= 1;
      const pad = '  '.repeat(depth);
      if (op === '@line') {
        if (arg !== line) out.push(`${pad};; ${arg}${file ? ` | ${file.lineText(arg).trim()}` : ''}`);
        line = arg;
      } else if (op === 'block' || op === 'loop' || op === 'if') {
        const type = arg === null ? '' : ` (result ${typeof arg === 'string' ? arg : arg.results.join(' ')})`;
        out.push(`${pad}${op}${type}`);
      } else if (op.startsWith('local.')) {
        out.push(`${pad}${op} ${names[arg]}`);
      } else if (op === 'call' || op.startsWith('global.')) {
        out.push(`${pad}${op} $${functionNames.get(arg) ?? arg.name}`);
      } else if (op === 'f64.const') {
        out.push(`${pad}${op} ${formatF64(arg)}`);
      } else if (op.endsWith('.load') || op.endsWith('.store')) {
        out.push(`${pad}${op}${arg ? ` offset=${arg}` : ''}`);
      } else {
        out.push(`${pad}${op}${arg === undefined ? '' : ` ${arg}`}`);
      }
      if (op === 'block' || op === 'loop' || op === 'if' || op === 'else') depth += 1;
    }
    out.push('  )');
  }
  out.push(')');
  return out.join('\n');
}
