import { INT, FLOAT, BOOL, STR, leavesOf, sizeOf, slotCount, typeName } from './types.js';
import { NATIVE_MATH, HOST_IMPORTS } from './builtins.js';
import { isLiteral } from './checker.js';

const PAGE_SIZE = 65536;
const MAX_PAGES = 16384; // 1 GiB
const MAX_ALLOC = 0x3fffffff;
const DATA_BASE = 8; // address 0 is never handed out
const MAX_INLINE_DEPTH = 8;

const INT_OPS = {
  '+': 'i32.add', '-': 'i32.sub', '*': 'i32.mul', '/': 'i32.div_s', '%': 'i32.rem_s',
  '&': 'i32.and', '|': 'i32.or', '^': 'i32.xor', '<<': 'i32.shl', '>>': 'i32.shr_s', '>>>': 'i32.shr_u',
  '==': 'i32.eq', '!=': 'i32.ne', '<': 'i32.lt_s', '<=': 'i32.le_s', '>': 'i32.gt_s', '>=': 'i32.ge_s',
};
const FLOAT_OPS = {
  '+': 'f64.add', '-': 'f64.sub', '*': 'f64.mul', '/': 'f64.div',
  '==': 'f64.eq', '!=': 'f64.ne', '<': 'f64.lt', '<=': 'f64.le', '>': 'f64.gt', '>=': 'f64.ge',
};

const isZeroLiteral = (node) => isLiteral(node) && (node.kind === 'Bool' ? !node.value : Object.is(node.value, 0));
const slotNames = (name, type) => leavesOf(type).map((leaf) => `${name}${leaf.path}`);

/** True if evaluating `node` may run arbitrary user code (and so may write to globals or memory). */
function hasCall(node) {
  switch (node.kind) {
    case 'Call':
      return node.target.kind !== 'struct' || node.args.some(hasCall);
    case 'Unary':
      return hasCall(node.operand);
    case 'Binary':
      return hasCall(node.left) || hasCall(node.right);
    case 'Ternary':
      return hasCall(node.cond) || hasCall(node.then) || hasCall(node.else);
    case 'Cast':
      return hasCall(node.expr);
    case 'Index':
      return hasCall(node.object) || hasCall(node.index);
    case 'Field':
      return hasCall(node.object);
    case 'ArrayRepeat':
    case 'ArrayLit':
      return true;
    default:
      return false;
  }
}

/** For `a[i].x.y`, the innermost Index node and the byte offset of the accessed field within the element. */
function memoryChain(node) {
  let offset = 0;
  let current = node;
  while (current.kind === 'Field') {
    offset += current.field.offset;
    current = current.object;
  }
  return current.kind === 'Index' ? { index: current, offset } : null;
}

/** Collapses `local.set x; local.get x` into `local.tee x` and drops redundant line markers. */
function peephole(code) {
  const out = [];
  for (const ins of code) {
    const prev = out[out.length - 1];
    if (prev && ins[0] === 'local.get' && prev[0] === 'local.set' && prev[1] === ins[1]) out[out.length - 1] = ['local.tee', ins[1]];
    else if (prev && ins[0] === '@line' && prev[0] === '@line') out[out.length - 1] = ins;
    else out.push(ins);
  }
  return out;
}

/** Per-function emission state: locals, a pool of scratch locals, and the control-flow label stack. */
class FnContext {
  constructor(params) {
    this.params = params;
    this.locals = [];
    this.names = [];
    this.code = [];
    this.vars = new Map();
    this.labels = [];
    this.loops = [];
    this.free = { i32: [], f64: [] };
    this.held = [];
  }

  emit(...ins) { this.code.push(ins); }

  local(type, name = null) {
    const index = this.params.length + this.locals.length;
    this.locals.push(type);
    this.names[index] = name;
    return index;
  }

  /** A scratch local, valid until the enclosing statement has been emitted. */
  temp(type) {
    const index = this.free[type].pop() ?? this.local(type);
    this.held.push({ index, type });
    return index;
  }

  release(mark) {
    while (this.held.length > mark) {
      const { index, type } = this.held.pop();
      this.free[type].push(index);
    }
  }

  pushLabel() {
    const label = {};
    this.labels.push(label);
    return label;
  }

  depthOf(label) { return this.labels.length - 1 - this.labels.lastIndexOf(label); }
}

class Codegen {
  constructor(checked, file, options) {
    this.checked = checked;
    this.file = file;
    this.options = options;
    this.imports = new Map();
    this.funcs = [];
    this.funcOf = new Map();
    this.queue = [];
    this.globals = [];
    this.globalsOf = new Map();
    this.strings = new Map();
    this.data = [];
    this.helpers = {};
    this.inlining = [];
    this.ctx = null;
    this.userCode = true;
    this.stmtLine = 0;
  }

  // ---------------------------------------------------------------- module-level entities

  generate() {
    for (const fn of this.checked.fns) this.funcFor(fn);
    if (this.checked.topLevel.length > 0) {
      const start = { kind: 'func', name: '__start', params: [], results: [], export: '__start' };
      this.funcs.push(start);
      this.beginFn(start, true);
      for (const stmt of this.checked.topLevel) this.emitStmt(stmt);
      this.finishFn(start);
    }
    while (this.queue.length > 0) this.compileFn(this.queue.shift());

    const heapBase = (DATA_BASE + this.data.length + 7) & ~7;
    if (this.helpers.heap) this.helpers.heap.init = heapBase;
    return {
      imports: [...this.imports.values()],
      funcs: this.funcs,
      globals: this.globals,
      memory: { min: Math.max(1, Math.ceil(heapBase / PAGE_SIZE)), max: MAX_PAGES },
      data: { offset: DATA_BASE, bytes: this.data },
    };
  }

  importFn(name) {
    let fn = this.imports.get(name);
    if (!fn) {
      const [params, results] = HOST_IMPORTS[name];
      fn = { kind: 'import', module: 'env', name, params, results };
      this.imports.set(name, fn);
    }
    return fn;
  }

  funcFor(info) {
    let fn = this.funcOf.get(info);
    if (!fn) {
      fn = {
        kind: 'func',
        name: info.name,
        params: info.params.flatMap((param) => leavesOf(param.type).map((leaf) => leaf.wasm)),
        results: leavesOf(info.ret).map((leaf) => leaf.wasm),
        export: info.isPrelude ? null : info.name,
        info,
      };
      this.funcOf.set(info, fn);
      this.funcs.push(fn);
      this.queue.push(fn);
    }
    return fn;
  }

  addGlobal(name, type, init = 0) {
    const global = { name, type, mutable: true, init, export: null };
    this.globals.push(global);
    return global;
  }

  /** The wasm globals backing a top-level variable, created on first use. */
  globalsFor(sym) {
    let slots = this.globalsOf.get(sym);
    if (!slots) {
      const names = slotNames(sym.name, sym.type);
      slots = leavesOf(sym.type).map((leaf, i) => this.addGlobal(names[i], leaf.wasm));
      const { init } = sym.decl;
      if (sym.name.startsWith('__') && isLiteral(init)) slots[0].init = Number(init.value);
      if (sym.name.startsWith('__')) slots[0].export = sym.name;
      this.globalsOf.set(sym, slots);
    }
    return slots;
  }

  runtimeGlobal(name) {
    return this.globalsFor(this.checked.preludeScope.vars.get(name))[0];
  }

  stringRef(text) {
    let ref = this.strings.get(text);
    if (!ref) {
      const bytes = new TextEncoder().encode(text);
      ref = { ptr: DATA_BASE + this.data.length, len: bytes.length };
      for (const byte of bytes) this.data.push(byte);
      this.strings.set(text, ref);
    }
    return ref;
  }

  /**
   * `__new_array(count, elemSize) -> ptr`: a bump allocator over linear memory. Fresh memory is
   * zeroed and never reused, so callers can skip initialising zero-filled arrays.
   */
  newArrayFn() {
    if (this.helpers.newArray) return this.helpers.newArray;
    const heap = this.addGlobal('__heap', 'i32');
    const badAlloc = this.importFn('bad_alloc');
    const [n, size, bytes, ptr, end] = [0, 1, 2, 3, 4];
    const fail = [['local.get', n], ['call', badAlloc], ['unreachable']];
    const fn = {
      kind: 'func',
      name: '__new_array',
      params: ['i32', 'i32'],
      results: ['i32'],
      export: null,
      locals: ['i32', 'i32', 'i32'],
      localNames: ['n', 'size', 'bytes', 'ptr', 'end'],
      body: [
        ['local.get', n], ['i32.const', MAX_ALLOC], ['local.get', size], ['i32.div_u'], ['i32.gt_u'],
        ['if', null], ...fail, ['end'],
        ['local.get', n], ['local.get', size], ['i32.mul'], ['i32.const', 7], ['i32.add'], ['i32.const', -8], ['i32.and'], ['local.set', bytes],
        ['global.get', heap], ['local.tee', ptr], ['local.get', bytes], ['i32.add'], ['local.tee', end],
        ['memory.size'], ['i32.const', 16], ['i32.shl'], ['i32.gt_u'],
        ['if', null],
        ['local.get', end], ['memory.size'], ['i32.const', 16], ['i32.shl'], ['i32.sub'],
        ['i32.const', PAGE_SIZE - 1], ['i32.add'], ['i32.const', 16], ['i32.shr_u'], ['memory.grow'], ['i32.const', -1], ['i32.eq'],
        ['if', null], ...fail, ['end'],
        ['end'],
        ['local.get', end], ['global.set', heap],
        ['local.get', ptr],
      ],
    };
    this.funcs.push(fn);
    this.helpers.heap = heap;
    this.helpers.newArray = fn;
    return fn;
  }

  // ---------------------------------------------------------------- functions

  beginFn(fn, userCode) {
    this.ctx = new FnContext(fn.params);
    this.userCode = userCode;
    this.stmtLine = 0;
  }

  finishFn(fn) {
    const c = this.ctx;
    const code = peephole(c.code);
    let last = code.length - 1;
    while (last >= 0 && code[last][0] === '@line') last -= 1;
    if (last >= 0 && code[last][0] === 'return') code.splice(last, 1);
    else if (fn.results.length > 0) code.push(['unreachable']);
    fn.locals = c.locals;
    fn.localNames = c.names;
    fn.body = code;
  }

  compileFn(fn) {
    const { info } = fn;
    this.beginFn(fn, !info.isPrelude);
    const c = this.ctx;
    let index = 0;
    for (const param of info.params) {
      const slots = slotNames(param.name, param.type).map((name) => {
        c.names[index] = name;
        index += 1;
        return index - 1;
      });
      c.vars.set(param.sym, slots);
    }
    this.emitBlock(info.decl.body);
    this.finishFn(fn);
  }

  // ---------------------------------------------------------------- statements

  emitBlock(block) {
    for (const stmt of block.body) {
      this.emitStmt(stmt);
      if (stmt.kind === 'Return' || stmt.kind === 'Break' || stmt.kind === 'Continue') break;
    }
  }

  emitStmt(s) {
    const c = this.ctx;
    if (s.kind === 'Block') {
      this.emitBlock(s);
      return;
    }
    const mark = c.held.length;
    if (this.userCode) {
      this.stmtLine = this.file.lineOf(s.start);
      c.emit('@line', this.stmtLine);
    }
    switch (s.kind) {
      case 'Let': {
        const { sym } = s;
        if (sym.constValue) break;
        if (sym.global) {
          const slots = this.globalsFor(sym);
          // User globals are initialized in statement order, even for literals.
          this.emitExpr(s.init);
          for (let i = slots.length - 1; i >= 0; i -= 1) c.emit('global.set', slots[i]);
        } else {
          const names = slotNames(sym.name, sym.type);
          const slots = leavesOf(sym.type).map((leaf, i) => c.local(leaf.wasm, names[i]));
          this.emitExpr(s.init);
          for (let i = slots.length - 1; i >= 0; i -= 1) c.emit('local.set', slots[i]);
          c.vars.set(sym, slots);
        }
        break;
      }
      case 'Assign': {
        const chain = memoryChain(s.target);
        if (chain && !s.compound && slotCount(s.target.type) === 1) {
          this.emitAddress(chain.index);
          this.emitExpr(s.value);
          c.emit(`${leavesOf(s.target.type)[0].wasm}.store`, chain.offset);
          break;
        }
        const place = this.toPlace(s.target);
        if (s.compound) {
          s.targetRef.place = place;
          this.storeTo(place, () => this.emitExpr(s.compound));
        } else {
          this.storeTo(place, () => this.emitExpr(s.value));
        }
        break;
      }
      case 'ExprStmt':
        this.emitExpr(s.expr);
        for (let i = slotCount(s.expr.type); i > 0; i -= 1) c.emit('drop');
        break;
      case 'If': {
        if (s.cond.kind === 'Bool') {
          const taken = s.cond.value ? s.then : s.else;
          if (taken) this.emitStmt(taken);
          break;
        }
        this.emitExpr(s.cond);
        c.emit('if', null);
        c.pushLabel();
        this.emitBlock(s.then);
        if (s.else) {
          c.emit('else');
          this.emitStmt(s.else);
        }
        c.emit('end');
        c.labels.pop();
        break;
      }
      case 'While': {
        c.emit('block', null);
        const brk = c.pushLabel();
        c.emit('loop', null);
        const cont = c.pushLabel();
        if (!(s.cond.kind === 'Bool' && s.cond.value)) {
          this.emitExpr(s.cond);
          c.emit('i32.eqz');
          c.emit('br_if', 1);
        }
        c.loops.push({ brk, cont });
        this.emitBlock(s.body);
        c.loops.pop();
        c.emit('br', 0);
        c.emit('end');
        c.emit('end');
        c.labels.length -= 2;
        break;
      }
      case 'For': {
        const i = c.local('i32', s.name);
        c.vars.set(s.sym, [i]);
        this.emitExpr(s.from);
        c.emit('local.set', i);
        // The upper bound is evaluated once, before the first iteration.
        let limit = null;
        if (!isLiteral(s.to)) {
          limit = c.local('i32');
          this.emitExpr(s.to);
          c.emit('local.set', limit);
        }
        c.emit('block', null);
        const brk = c.pushLabel();
        c.emit('loop', null);
        c.pushLabel();
        c.emit('local.get', i);
        if (limit === null) this.emitExpr(s.to);
        else c.emit('local.get', limit);
        c.emit('i32.ge_s');
        c.emit('br_if', 1);
        c.emit('block', null);
        const cont = c.pushLabel();
        c.loops.push({ brk, cont });
        this.emitBlock(s.body);
        c.loops.pop();
        c.emit('end');
        c.labels.pop();
        c.emit('local.get', i);
        c.emit('i32.const', 1);
        c.emit('i32.add');
        c.emit('local.set', i);
        c.emit('br', 0);
        c.emit('end');
        c.emit('end');
        c.labels.length -= 2;
        break;
      }
      case 'Return':
        if (s.value) this.emitExpr(s.value);
        c.emit('return');
        break;
      case 'Break':
        c.emit('br', c.depthOf(c.loops[c.loops.length - 1].brk));
        break;
      case 'Continue':
        c.emit('br', c.depthOf(c.loops[c.loops.length - 1].cont));
        break;
      default:
        throw new Error(`unknown statement ${s.kind}`);
    }
    c.release(mark);
  }

  // ---------------------------------------------------------------- places
  //
  // A place is somewhere a value lives: a run of wasm locals, a run of wasm globals, a region of
  // linear memory addressed through a scratch local, or (for inlined arguments) a constant.

  spill(type) {
    const c = this.ctx;
    const slots = leavesOf(type).map((leaf) => c.temp(leaf.wasm));
    for (let i = slots.length - 1; i >= 0; i -= 1) c.emit('local.set', slots[i]);
    return { kind: 'local', slots, type };
  }

  toPlace(e) {
    const c = this.ctx;
    switch (e.kind) {
      case 'Ident': {
        if (e.sym.global) return { kind: 'global', slots: this.globalsFor(e.sym), type: e.type };
        const binding = c.vars.get(e.sym);
        return Array.isArray(binding) ? { kind: 'local', slots: binding, type: e.type } : binding;
      }
      case 'TargetRef':
        return e.place;
      case 'Field': {
        const object = this.toPlace(e.object);
        const { field } = e;
        if (object.kind === 'mem') return { kind: 'mem', addr: object.addr, offset: object.offset + field.offset, type: field.type };
        return { kind: object.kind, slots: object.slots.slice(field.slot, field.slot + slotCount(field.type)), type: field.type };
      }
      case 'Index': {
        this.emitAddress(e);
        const addr = c.temp('i32');
        c.emit('local.set', addr);
        return { kind: 'mem', addr, offset: 0, type: e.type };
      }
      default:
        if (isLiteral(e)) return { kind: 'const', node: e, type: e.type };
        this.emitExpr(e);
        return this.spill(e.type);
    }
  }

  /** Like `toPlace`, but guarantees the value cannot change while the `later` expressions are evaluated. */
  stablePlace(e, ...later) {
    const place = this.toPlace(e);
    if ((place.kind !== 'global' && place.kind !== 'mem') || !later.some(hasCall)) return place;
    this.readPlace(place);
    return this.spill(place.type);
  }

  readSlot(place, i) {
    const c = this.ctx;
    switch (place.kind) {
      case 'local':
        c.emit('local.get', place.slots[i]);
        break;
      case 'global':
        c.emit('global.get', place.slots[i]);
        break;
      case 'mem': {
        const leaf = leavesOf(place.type)[i];
        c.emit('local.get', place.addr);
        c.emit(`${leaf.wasm}.load`, place.offset + leaf.offset);
        break;
      }
      default:
        this.emitExpr(place.node);
    }
  }

  readPlace(place) {
    for (let i = 0; i < slotCount(place.type); i += 1) this.readSlot(place, i);
  }

  storeTo(place, emitValue) {
    const c = this.ctx;
    if (place.kind === 'mem') {
      const leaves = leavesOf(place.type);
      if (leaves.length === 1) {
        c.emit('local.get', place.addr);
        emitValue();
        c.emit(`${leaves[0].wasm}.store`, place.offset);
        return;
      }
      emitValue();
      const value = this.spill(place.type);
      leaves.forEach((leaf, i) => {
        c.emit('local.get', place.addr);
        c.emit('local.get', value.slots[i]);
        c.emit(`${leaf.wasm}.store`, place.offset + leaf.offset);
      });
      return;
    }
    emitValue();
    const op = place.kind === 'local' ? 'local.set' : 'global.set';
    for (let i = place.slots.length - 1; i >= 0; i -= 1) c.emit(op, place.slots[i]);
  }

  scale(size) {
    const c = this.ctx;
    if (size === 1) return;
    if ((size & (size - 1)) === 0) {
      c.emit('i32.const', 31 - Math.clz32(size));
      c.emit('i32.shl');
    } else {
      c.emit('i32.const', size);
      c.emit('i32.mul');
    }
  }

  lineOf(node) {
    return this.userCode ? this.file.lineOf(node.start) : this.stmtLine;
  }

  /** Pushes the address of the element designated by an Index node, after a bounds check. */
  emitAddress(e) {
    const c = this.ctx;
    const array = this.stablePlace(e.object, e.index);
    if (this.options.boundsChecks) {
      let index = this.toPlace(e.index);
      if (index.kind === 'global' || index.kind === 'mem') {
        this.readPlace(index);
        index = this.spill(INT);
      }
      this.readSlot(array, 0);
      this.readSlot(index, 0);
      this.readSlot(array, 1);
      c.emit('i32.ge_u');
      c.emit('if', null);
      this.readSlot(index, 0);
      this.readSlot(array, 1);
      c.emit('i32.const', this.lineOf(e));
      c.emit('call', this.importFn('oob'));
      c.emit('unreachable');
      c.emit('end');
      this.readSlot(index, 0);
    } else {
      this.readSlot(array, 0);
      this.emitExpr(e.index);
    }
    this.scale(sizeOf(e.type));
    c.emit('i32.add');
  }

  // ---------------------------------------------------------------- expressions

  /** Emits code that leaves the value of `e` on the stack, one wasm value per slot. */
  emitExpr(e) {
    const c = this.ctx;
    switch (e.kind) {
      case 'Num':
        c.emit(e.type === FLOAT ? 'f64.const' : 'i32.const', e.value);
        break;
      case 'Bool':
        c.emit('i32.const', e.value ? 1 : 0);
        break;
      case 'Field':
      case 'Index': {
        const chain = memoryChain(e);
        if (chain && slotCount(e.type) === 1) {
          this.emitAddress(chain.index);
          c.emit(`${leavesOf(e.type)[0].wasm}.load`, chain.offset);
          break;
        }
        this.readPlace(this.toPlace(e));
        break;
      }
      case 'Ident':
      case 'TargetRef':
        this.readPlace(this.toPlace(e));
        break;
      case 'Cast':
        this.emitExpr(e.expr);
        if (e.type === FLOAT) c.emit('f64.convert_i32_s');
        else if (e.expr.type === FLOAT) c.emit('i32.trunc_sat_f64_s');
        break;
      case 'Unary':
        this.emitUnary(e);
        break;
      case 'Binary':
        this.emitBinary(e);
        break;
      case 'Ternary':
        this.emitExpr(e.cond);
        c.emit('if', this.blockType(e.type));
        this.emitExpr(e.then);
        c.emit('else');
        this.emitExpr(e.else);
        c.emit('end');
        break;
      case 'Call':
        this.emitCall(e);
        break;
      case 'ArrayRepeat':
        this.emitArrayRepeat(e);
        break;
      case 'ArrayLit': {
        const elem = e.type.elem;
        const size = sizeOf(elem);
        const ptr = c.temp('i32');
        c.emit('i32.const', e.elements.length);
        c.emit('i32.const', size);
        c.emit('call', this.newArrayFn());
        c.emit('local.set', ptr);
        e.elements.forEach((element, i) => {
          this.storeTo({ kind: 'mem', addr: ptr, offset: i * size, type: elem }, () => this.emitExpr(element));
        });
        c.emit('local.get', ptr);
        c.emit('i32.const', e.elements.length);
        break;
      }
      default:
        throw new Error(`unknown expression ${e.kind}`);
    }
  }

  blockType(type) {
    const slots = leavesOf(type).map((leaf) => leaf.wasm);
    return slots.length === 1 ? slots[0] : { params: [], results: slots };
  }

  emitUnary(e) {
    const c = this.ctx;
    if (e.lifted) {
      const place = this.toPlace(e.operand);
      for (let i = 0; i < slotCount(e.type); i += 1) {
        this.readSlot(place, i);
        c.emit('f64.neg');
      }
    } else if (e.op === '-' && e.type === INT) {
      c.emit('i32.const', 0);
      this.emitExpr(e.operand);
      c.emit('i32.sub');
    } else {
      this.emitExpr(e.operand);
      if (e.op === '-') {
        c.emit('f64.neg');
      } else if (e.op === '!') {
        c.emit('i32.eqz');
      } else {
        c.emit('i32.const', -1);
        c.emit('i32.xor');
      }
    }
  }

  emitBinary(e) {
    const c = this.ctx;
    const { op, left, right } = e;
    if (e.lifted) {
      // Component-wise arithmetic over an all-float struct; a scalar operand is broadcast.
      const a = this.stablePlace(left, right);
      const b = this.toPlace(right);
      for (let i = 0; i < slotCount(e.type); i += 1) {
        this.readSlot(a, slotCount(left.type) === 1 ? 0 : i);
        this.readSlot(b, slotCount(right.type) === 1 ? 0 : i);
        c.emit(FLOAT_OPS[op]);
      }
    } else if (op === '&&' || op === '||') {
      this.emitExpr(left);
      c.emit('if', 'i32');
      if (op === '&&') this.emitExpr(right);
      else c.emit('i32.const', 1);
      c.emit('else');
      if (op === '&&') c.emit('i32.const', 0);
      else this.emitExpr(right);
      c.emit('end');
    } else if (op === '%' && left.type === FLOAT) {
      // a - b * trunc(a / b)
      const a = this.stablePlace(left, right);
      const b = this.toPlace(right);
      this.readSlot(a, 0);
      this.readSlot(a, 0);
      this.readSlot(b, 0);
      c.emit('f64.div');
      c.emit('f64.trunc');
      this.readSlot(b, 0);
      c.emit('f64.mul');
      c.emit('f64.sub');
    } else {
      this.emitExpr(left);
      this.emitExpr(right);
      if (left.type === INT && (op === '/' || op === '%') && this.userCode) {
        const line = this.lineOf(e);
        c.emit('@line', line);
        // WebKit reports the function index without a byte offset. Record the
        // source line only for divisions that can actually trap.
        if (!isLiteral(right) || right.value === 0 || (op === '/' && right.value === -1)) {
          const marker = this.helpers.arithLine ??= this.addGlobal('__arith_line', 'i32');
          marker.export = marker.name;
          c.emit('i32.const', line);
          c.emit('global.set', marker);
        }
      }
      c.emit((left.type === FLOAT ? FLOAT_OPS : INT_OPS)[op]);
    }
  }

  emitArrayRepeat(e) {
    const c = this.ctx;
    const elem = e.type.elem;
    const size = sizeOf(elem);
    const value = isZeroLiteral(e.value) ? null : this.stablePlace(e.value, e.count);
    const count = c.temp('i32');
    const ptr = c.temp('i32');
    this.emitExpr(e.count);
    c.emit('local.tee', count);
    c.emit('i32.const', size);
    c.emit('call', this.newArrayFn());
    c.emit('local.set', ptr);
    if (value) {
      const cursor = c.temp('i32');
      const end = c.temp('i32');
      c.emit('local.get', ptr);
      c.emit('local.tee', cursor);
      c.emit('local.get', count);
      this.scale(size);
      c.emit('i32.add');
      c.emit('local.set', end);
      c.emit('block', null);
      c.emit('loop', null);
      c.emit('local.get', cursor);
      c.emit('local.get', end);
      c.emit('i32.ge_u');
      c.emit('br_if', 1);
      leavesOf(elem).forEach((leaf, i) => {
        c.emit('local.get', cursor);
        this.readSlot(value, i);
        c.emit(`${leaf.wasm}.store`, leaf.offset);
      });
      c.emit('local.get', cursor);
      c.emit('i32.const', size);
      c.emit('i32.add');
      c.emit('local.set', cursor);
      c.emit('br', 0);
      c.emit('end');
      c.emit('end');
    }
    c.emit('local.get', ptr);
    c.emit('local.get', count);
  }

  // ---------------------------------------------------------------- calls

  emitCall(e) {
    const c = this.ctx;
    const { target } = e;
    if (target.kind === 'intrinsic') {
      this.emitIntrinsic(e);
    } else if (target.kind === 'struct') {
      // Constructing a struct is just evaluating its fields in order.
      for (const arg of e.args) this.emitExpr(arg);
    } else if (target.fn.inlineExpr && !this.inlining.includes(target.fn) && this.inlining.length < MAX_INLINE_DEPTH) {
      this.emitInline(target.fn, e.args);
    } else {
      for (const arg of e.args) this.emitExpr(arg);
      c.emit('call', this.funcFor(target.fn));
    }
  }

  /**
   * Substitutes the body of a single-expression function at the call site. Arguments that are
   * already locals or constants are aliased; everything else is evaluated once into scratch locals.
   */
  emitInline(fn, args) {
    const c = this.ctx;
    const bindings = args.map((arg) => {
      if (isLiteral(arg)) return { kind: 'const', node: arg, type: arg.type };
      if (arg.kind === 'Ident' && !arg.sym.global) return c.vars.get(arg.sym);
      this.emitExpr(arg);
      return this.spill(arg.type).slots;
    });
    const saved = fn.params.map((param) => c.vars.get(param.sym));
    fn.params.forEach((param, i) => c.vars.set(param.sym, bindings[i]));
    const { userCode } = this;
    this.userCode = userCode && !fn.isPrelude;
    this.inlining.push(fn);
    this.emitExpr(fn.inlineExpr);
    this.inlining.pop();
    this.userCode = userCode;
    fn.params.forEach((param, i) => {
      if (saved[i] === undefined) c.vars.delete(param.sym);
      else c.vars.set(param.sym, saved[i]);
    });
  }

  emitIntrinsic(e) {
    const c = this.ctx;
    const { name } = e.target;
    const { args } = e;
    const pushArgs = () => { for (const arg of args) this.emitExpr(arg); };

    if (NATIVE_MATH[name]) {
      pushArgs();
      c.emit(NATIVE_MATH[name]);
      return;
    }
    switch (name) {
      case 'abs':
        pushArgs();
        if (e.type === FLOAT) {
          c.emit('f64.abs');
        } else {
          // (x ^ m) - m, where m is the sign of x smeared across all bits
          const x = c.temp('i32');
          const mask = c.temp('i32');
          c.emit('local.tee', x);
          c.emit('local.get', x);
          c.emit('i32.const', 31);
          c.emit('i32.shr_s');
          c.emit('local.tee', mask);
          c.emit('i32.xor');
          c.emit('local.get', mask);
          c.emit('i32.sub');
        }
        break;
      case 'min':
      case 'max':
        if (e.type === FLOAT) {
          pushArgs();
          c.emit(`f64.${name}`);
        } else {
          const a = this.stablePlace(args[0], args[1]);
          const b = this.toPlace(args[1]);
          this.readSlot(a, 0);
          this.readSlot(b, 0);
          this.readSlot(a, 0);
          this.readSlot(b, 0);
          c.emit(name === 'min' ? 'i32.lt_s' : 'i32.gt_s');
          c.emit('select');
        }
        break;
      case 'len':
        this.readSlot(this.toPlace(args[0]), 1);
        break;
      case 'clock':
        c.emit('call', this.importFn('clock'));
        break;
      case 'pixel': {
        const x = this.stablePlace(args[0], args[1], args[2]);
        const y = this.stablePlace(args[1], args[2]);
        const color = this.toPlace(args[2]);
        const w = this.runtimeGlobal('__w');
        this.readSlot(x, 0);
        c.emit('global.get', w);
        c.emit('i32.lt_u');
        this.readSlot(y, 0);
        c.emit('global.get', this.runtimeGlobal('__h'));
        c.emit('i32.lt_u');
        c.emit('i32.and');
        c.emit('if', null);
        c.emit('global.get', this.runtimeGlobal('__fb'));
        this.readSlot(y, 0);
        c.emit('global.get', w);
        c.emit('i32.mul');
        this.readSlot(x, 0);
        c.emit('i32.add');
        c.emit('i32.const', 2);
        c.emit('i32.shl');
        c.emit('i32.add');
        this.readSlot(color, 0);
        c.emit('i32.store', 0);
        c.emit('end');
        break;
      }
      case 'print': {
        // Finish argument evaluation before starting the host's line. An argument
        // may itself print, trap, or mutate an earlier argument's storage.
        const values = args.map((arg) => {
          if (arg.type === STR || isLiteral(arg)) return null;
          this.emitExpr(arg);
          return this.spill(arg.type);
        });
        args.forEach((arg, i) => {
          if (i > 0) this.printText(' ');
          if (arg.type === STR) {
            this.printText(arg.value);
          } else {
            this.printValue(values[i] ?? this.toPlace(arg));
          }
        });
        c.emit('call', this.importFn('print_end'));
        break;
      }
      case '__bad_screen':
        pushArgs();
        c.emit('call', this.importFn('bad_screen'));
        break;
      case '__alloc':
        pushArgs();
        c.emit('i32.const', 1);
        c.emit('call', this.newArrayFn());
        break;
      case '__store32':
        pushArgs();
        c.emit('i32.store', 0);
        break;
      default:
        pushArgs();
        c.emit('call', this.importFn(name));
    }
  }

  printText(text) {
    if (text === '') return;
    const { ptr, len } = this.stringRef(text);
    this.ctx.emit('i32.const', ptr);
    this.ctx.emit('i32.const', len);
    this.ctx.emit('call', this.importFn('print_str'));
  }

  printValue(place) {
    const c = this.ctx;
    const { type } = place;
    if (type.kind === 'struct') {
      this.printText(`${type.name}(`);
      type.fields.forEach((field, i) => {
        if (i > 0) this.printText(', ');
        const sub = place.kind === 'mem'
          ? { kind: 'mem', addr: place.addr, offset: place.offset + field.offset, type: field.type }
          : { kind: place.kind, slots: place.slots.slice(field.slot, field.slot + slotCount(field.type)), type: field.type };
        this.printValue(sub);
      });
      this.printText(')');
    } else if (type.kind === 'array') {
      this.printText(`[${typeName(type.elem)}; `);
      this.readSlot(place, 1);
      c.emit('call', this.importFn('print_i32'));
      this.printText(']');
    } else {
      this.readSlot(place, 0);
      c.emit('call', this.printerFor(type));
    }
  }

  printerFor(type) {
    return this.importFn(type === FLOAT ? 'print_f64' : type === BOOL ? 'print_bool' : 'print_i32');
  }
}

/** Lowers a checked program to a WebAssembly module description (see `wasm.js` for the encoding). */
export function generate(checked, file, options) {
  return new Codegen(checked, file, options).generate();
}
