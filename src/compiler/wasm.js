// Encodes a module description into the WebAssembly binary format.
// Reference: https://webassembly.github.io/spec/core/binary/

const VALTYPE = { i32: 0x7f, f64: 0x7c };

const OPCODES = {
  unreachable: 0x00, nop: 0x01, block: 0x02, loop: 0x03, if: 0x04, else: 0x05, end: 0x0b,
  br: 0x0c, br_if: 0x0d, return: 0x0f, call: 0x10, drop: 0x1a, select: 0x1b,
  'local.get': 0x20, 'local.set': 0x21, 'local.tee': 0x22, 'global.get': 0x23, 'global.set': 0x24,
  'i32.load': 0x28, 'f64.load': 0x2b, 'i32.store': 0x36, 'f64.store': 0x39,
  'memory.size': 0x3f, 'memory.grow': 0x40, 'i32.const': 0x41, 'f64.const': 0x44,
  'i32.eqz': 0x45, 'i32.eq': 0x46, 'i32.ne': 0x47, 'i32.lt_s': 0x48, 'i32.lt_u': 0x49, 'i32.gt_s': 0x4a, 'i32.gt_u': 0x4b,
  'i32.le_s': 0x4c, 'i32.le_u': 0x4d, 'i32.ge_s': 0x4e, 'i32.ge_u': 0x4f,
  'f64.eq': 0x61, 'f64.ne': 0x62, 'f64.lt': 0x63, 'f64.gt': 0x64, 'f64.le': 0x65, 'f64.ge': 0x66,
  'i32.add': 0x6a, 'i32.sub': 0x6b, 'i32.mul': 0x6c, 'i32.div_s': 0x6d, 'i32.div_u': 0x6e, 'i32.rem_s': 0x6f, 'i32.rem_u': 0x70,
  'i32.and': 0x71, 'i32.or': 0x72, 'i32.xor': 0x73, 'i32.shl': 0x74, 'i32.shr_s': 0x75, 'i32.shr_u': 0x76,
  'f64.abs': 0x99, 'f64.neg': 0x9a, 'f64.ceil': 0x9b, 'f64.floor': 0x9c, 'f64.trunc': 0x9d, 'f64.nearest': 0x9e, 'f64.sqrt': 0x9f,
  'f64.add': 0xa0, 'f64.sub': 0xa1, 'f64.mul': 0xa2, 'f64.div': 0xa3, 'f64.min': 0xa4, 'f64.max': 0xa5,
  'f64.convert_i32_s': 0xb7,
};

const MEMORY_ALIGN = { 'i32.load': 2, 'i32.store': 2, 'f64.load': 3, 'f64.store': 3 };

function uleb(out, value) {
  let n = value >>> 0;
  do {
    const byte = n & 0x7f;
    n >>>= 7;
    out.push(n ? byte | 0x80 : byte);
  } while (n);
}

function sleb(out, value) {
  let n = value | 0;
  for (;;) {
    const byte = n & 0x7f;
    n >>= 7;
    if ((n === 0 && !(byte & 0x40)) || (n === -1 && byte & 0x40)) {
      out.push(byte);
      return;
    }
    out.push(byte | 0x80);
  }
}

const f64Buffer = new DataView(new ArrayBuffer(8));

function f64(out, value) {
  f64Buffer.setFloat64(0, value, true);
  for (let i = 0; i < 8; i += 1) out.push(f64Buffer.getUint8(i));
}

function name(out, text) {
  const bytes = new TextEncoder().encode(text);
  uleb(out, bytes.length);
  for (const byte of bytes) out.push(byte);
}

function vec(out, items, encodeItem) {
  uleb(out, items.length);
  for (const item of items) encodeItem(item);
}

/**
 * Returns the module bytes plus a debug table mapping byte offsets back to source lines, which is
 * what lets a trap deep inside the binary be reported against the line that caused it.
 */
export function encodeModule(mod) {
  const { imports, funcs, globals } = mod;
  imports.forEach((fn, i) => { fn.index = i; });
  funcs.forEach((fn, i) => { fn.index = imports.length + i; });
  globals.forEach((global, i) => { global.index = i; });

  const types = [];
  const typeIndices = new Map();
  const typeIndex = (params, results) => {
    const key = `${params.join(',')}>${results.join(',')}`;
    if (!typeIndices.has(key)) {
      typeIndices.set(key, types.length);
      types.push({ params, results });
    }
    return typeIndices.get(key);
  };
  for (const fn of [...imports, ...funcs]) fn.type = typeIndex(fn.params, fn.results);

  const blockType = (out, type) => {
    if (type === null) out.push(0x40);
    else if (typeof type === 'string') out.push(VALTYPE[type]);
    else sleb(out, typeIndex(type.params, type.results));
  };

  // Function bodies are encoded first because block types may add entries to the type section.
  const bodies = funcs.map((fn) => {
    const out = [];
    const marks = [];
    const runs = [];
    for (const type of fn.locals) {
      const last = runs[runs.length - 1];
      if (last && last.type === type) last.count += 1;
      else runs.push({ type, count: 1 });
    }
    vec(out, runs, (run) => {
      uleb(out, run.count);
      out.push(VALTYPE[run.type]);
    });
    for (const [op, arg] of fn.body) {
      if (op === '@line') {
        marks.push({ at: out.length, line: arg });
      } else if (op === 'i32.trunc_sat_f64_s') {
        out.push(0xfc, 0x02);
      } else {
        const opcode = OPCODES[op];
        if (opcode === undefined) throw new Error(`cannot encode instruction ${op}`);
        out.push(opcode);
        if (op === 'block' || op === 'loop' || op === 'if') blockType(out, arg);
        else if (op === 'br' || op === 'br_if' || op.startsWith('local.')) uleb(out, arg);
        else if (op === 'call' || op.startsWith('global.')) uleb(out, arg.index);
        else if (op === 'i32.const') sleb(out, arg);
        else if (op === 'f64.const') f64(out, arg);
        else if (op in MEMORY_ALIGN) { uleb(out, MEMORY_ALIGN[op]); uleb(out, arg); }
        else if (op.startsWith('memory.')) out.push(0x00);
      }
    }
    out.push(OPCODES.end);
    return { bytes: out, marks };
  });

  const bytes = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  const section = (id, content) => {
    bytes.push(id);
    uleb(bytes, content.length);
    const base = bytes.length;
    for (let i = 0; i < content.length; i += 1) bytes.push(content[i]);
    return base;
  };
  const constExpr = (out, type, value) => {
    out.push(type === 'f64' ? OPCODES['f64.const'] : OPCODES['i32.const']);
    if (type === 'f64') f64(out, value);
    else sleb(out, value);
    out.push(OPCODES.end);
  };

  let s = [];
  vec(s, types, (type) => {
    s.push(0x60);
    vec(s, type.params, (t) => s.push(VALTYPE[t]));
    vec(s, type.results, (t) => s.push(VALTYPE[t]));
  });
  section(1, s);

  if (imports.length > 0) {
    s = [];
    vec(s, imports, (fn) => {
      name(s, fn.module);
      name(s, fn.name);
      s.push(0x00);
      uleb(s, fn.type);
    });
    section(2, s);
  }

  s = [];
  vec(s, funcs, (fn) => uleb(s, fn.type));
  section(3, s);

  s = [0x01, 0x01];
  uleb(s, mod.memory.min);
  uleb(s, mod.memory.max);
  section(5, s);

  if (globals.length > 0) {
    s = [];
    vec(s, globals, (global) => {
      s.push(VALTYPE[global.type], global.mutable ? 1 : 0);
      constExpr(s, global.type, global.init);
    });
    section(6, s);
  }

  const exports = [
    { name: 'memory', kind: 0x02, index: 0 },
    ...funcs.filter((fn) => fn.export).map((fn) => ({ name: fn.export, kind: 0x00, index: fn.index })),
    ...globals.filter((global) => global.export).map((global) => ({ name: global.export, kind: 0x03, index: global.index })),
  ];
  s = [];
  vec(s, exports, (item) => {
    name(s, item.name);
    s.push(item.kind);
    uleb(s, item.index);
  });
  section(7, s);

  s = [];
  const bodyStarts = [];
  vec(s, bodies, (body) => {
    uleb(s, body.bytes.length);
    bodyStarts.push(s.length);
    for (let i = 0; i < body.bytes.length; i += 1) s.push(body.bytes[i]);
  });
  const codeBase = section(10, s);

  if (mod.data.bytes.length > 0) {
    s = [0x01, 0x00];
    constExpr(s, 'i32', mod.data.offset);
    uleb(s, mod.data.bytes.length);
    for (let i = 0; i < mod.data.bytes.length; i += 1) s.push(mod.data.bytes[i]);
    section(11, s);
  }

  // Custom "name" section, so engines show real function names in stack traces and profilers.
  const functionNames = [];
  vec(functionNames, [...imports, ...funcs], (fn) => {
    uleb(functionNames, fn.index);
    name(functionNames, fn.name);
  });
  s = [];
  name(s, 'name');
  s.push(0x01);
  uleb(s, functionNames.length);
  for (let i = 0; i < functionNames.length; i += 1) s.push(functionNames[i]);
  section(0, s);

  const debug = { funcs: [], lines: [] };
  funcs.forEach((fn, i) => {
    const start = codeBase + bodyStarts[i];
    debug.funcs.push({ index: fn.index, name: fn.name, start, end: start + bodies[i].bytes.length });
    for (const mark of bodies[i].marks) debug.lines.push({ offset: start + mark.at, line: mark.line });
  });

  return { bytes: new Uint8Array(bytes), debug };
}
