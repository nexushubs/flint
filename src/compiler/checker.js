import { diagnostic } from './diagnostics.js';
import { INT, FLOAT, BOOL, VOID, STR, ERROR, arrayOf, makeStruct, layoutStruct, isNumeric, isVector, slotCount, typeName } from './types.js';
import { NATIVE_MATH, HOST_MATH, INTRINSICS, INTERNAL_INTRINSICS } from './builtins.js';

const ARITHMETIC = new Set(['+', '-', '*', '/']);
const BITWISE = new Set(['&', '|', '^', '<<', '>>', '>>>']);
const ORDERING = new Set(['<', '<=', '>', '>=']);
const EQUALITY = new Set(['==', '!=']);
const LOGICAL = new Set(['&&', '||']);
const PRIMITIVES = { __proto__: null, int: INT, float: FLOAT, bool: BOOL };
const MAX_INLINE_SIZE = 48;

export const isLiteral = (node) => node.kind === 'Num' || node.kind === 'Bool';

class Scope {
  constructor(parent, isGlobal = false) {
    this.parent = parent;
    this.isGlobal = isGlobal;
    this.vars = new Map();
  }

  lookup(name) {
    for (let scope = this; scope; scope = scope.parent) {
      const sym = scope.vars.get(name);
      if (sym) return sym;
    }
    return null;
  }

  names() {
    const names = [];
    for (let scope = this; scope; scope = scope.parent) names.push(...scope.vars.keys());
    return names;
  }
}

/** Edit distance in which swapping two adjacent characters counts as a single edit. */
function editDistance(a, b) {
  const rows = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i += 1) {
    rows[i] = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const substitution = rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, substitution);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  }
  return rows[a.length][b.length];
}

/** "did you mean" hint for a misspelt name, or null when nothing is close enough. */
function suggest(name, candidates) {
  let best = null;
  let bestDistance = (name.length < 3 ? 0 : Math.max(1, Math.floor(name.length / 3))) + 1;
  for (const candidate of candidates) {
    if (candidate.startsWith('__')) continue;
    if (Math.abs(candidate.length - name.length) >= bestDistance) continue;
    const distance = editDistance(name.toLowerCase(), candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best ? `did you mean \`${best}\`?` : null;
}

function exprSize(node) {
  if (!node || typeof node !== 'object') return 0;
  if (Array.isArray(node)) return node.reduce((sum, child) => sum + exprSize(child), 0);
  if (typeof node.kind !== 'string') return 0;
  let size = 1;
  for (const key of ['left', 'right', 'operand', 'cond', 'then', 'else', 'args', 'object', 'index', 'expr', 'value', 'count', 'elements']) {
    if (key in node) size += exprSize(node[key]);
  }
  return size;
}

function hasBreak(node) {
  switch (node.kind) {
    case 'Break':
      return true;
    case 'Block':
      return node.body.some(hasBreak);
    case 'If':
      return hasBreak(node.then) || (node.else !== null && hasBreak(node.else));
    default:
      return false;
  }
}

/** True when control can never flow past the end of `node`. */
function diverges(node) {
  switch (node.kind) {
    case 'Return':
      return true;
    case 'Block':
      return node.body.some(diverges);
    case 'If':
      return node.else !== null && diverges(node.then) && diverges(node.else);
    case 'While':
      return node.cond.kind === 'Bool' && node.cond.value && !hasBreak(node.body);
    default:
      return false;
  }
}

function foldInt(op, a, b) {
  switch (op) {
    case '+': return (a + b) | 0;
    case '-': return (a - b) | 0;
    case '*': return Math.imul(a, b);
    case '/': return (a / b) | 0;
    case '%': return (a % b) | 0;
    case '&': return a & b;
    case '|': return a | b;
    case '^': return a ^ b;
    case '<<': return a << b;
    case '>>': return a >> b;
    case '>>>': return (a >>> b) | 0;
    default: return null;
  }
}

function foldFloat(op, a, b) {
  switch (op) {
    case '+': return a + b;
    case '-': return a - b;
    case '*': return a * b;
    case '/': return a / b;
    case '%': return a - b * Math.trunc(a / b);
    default: return null;
  }
}

function compare(op, a, b) {
  switch (op) {
    case '<': return a < b;
    case '<=': return a <= b;
    case '>': return a > b;
    case '>=': return a >= b;
    case '==': return a === b;
    default: return a !== b;
  }
}

class Checker {
  constructor(diagnostics) {
    this.diagnostics = diagnostics;
    this.structs = new Map();
    this.userFns = new Map();
    this.preludeFns = new Map();
    this.preludeScope = new Scope(null, true);
    this.userScope = new Scope(this.preludeScope, true);
    this.scope = this.userScope;
    this.inPrelude = false;
    this.currentFn = null;
    this.loopDepth = 0;
  }

  error(node, message, hint = null) {
    this.diagnostics.push(diagnostic(message, node.start, node.end, hint));
  }

  errorAt(start, end, message, hint = null) {
    this.diagnostics.push(diagnostic(message, start, end, hint));
  }

  // ---------------------------------------------------------------- declarations

  run(prelude, program) {
    const structDecls = program.body.filter((item) => item.kind === 'StructDecl');
    for (const decl of structDecls) this.declareStruct(decl);
    for (const decl of structDecls) this.resolveStruct(decl);
    for (const decl of structDecls) this.layout(decl.type, []);

    const fnsOf = (ast) => ast.body.filter((item) => item.kind === 'FnDecl');
    for (const decl of fnsOf(prelude)) this.declareFn(decl, true);
    for (const decl of fnsOf(program)) this.declareFn(decl, false);

    this.checkTopLevel(prelude, this.preludeScope, true);
    for (const decl of fnsOf(prelude)) this.checkFn(decl.info);
    const topLevel = this.checkTopLevel(program, this.userScope, false);
    for (const decl of fnsOf(program)) if (decl.info) this.checkFn(decl.info);

    return { topLevel, fns: [...this.userFns.values()], preludeScope: this.preludeScope };
  }

  checkReserved(name, start, end) {
    if (this.inPrelude || !name.startsWith('__')) return;
    this.errorAt(start, end, `\`${name}\` is a reserved name`, 'names starting with `__` belong to the runtime');
  }

  declareStruct(decl) {
    const { name } = decl;
    this.checkReserved(name, decl.nameStart, decl.nameEnd);
    if (PRIMITIVES[name]) this.errorAt(decl.nameStart, decl.nameEnd, `\`${name}\` is a built-in type and cannot be redefined`);
    else if (this.structs.has(name)) this.errorAt(decl.nameStart, decl.nameEnd, `struct \`${name}\` is already defined`);
    else if (INTRINSICS.has(name)) this.errorAt(decl.nameStart, decl.nameEnd, `\`${name}\` is a built-in function and cannot be used as a struct name`);
    else {
      decl.type = makeStruct(name);
      decl.type.decl = decl;
      this.structs.set(name, decl.type);
    }
  }

  resolveStruct(decl) {
    if (!decl.type) return;
    if (decl.fields.length === 0) this.errorAt(decl.nameStart, decl.nameEnd, `struct \`${decl.name}\` must have at least one field`);
    const seen = new Set();
    for (const field of decl.fields) {
      if (seen.has(field.name)) this.error(field, `field \`${field.name}\` is declared more than once`);
      seen.add(field.name);
      decl.type.fields.push({ name: field.name, type: this.resolveType(field.type), node: field });
    }
  }

  /** Lays out a struct after its dependencies, rejecting structs that (transitively) contain themselves. */
  layout(type, path) {
    if (!type || type.laidOut) return;
    if (path.includes(type)) {
      const cycle = [...path.slice(path.indexOf(type)), type].map((t) => t.name).join(' -> ');
      this.errorAt(type.decl.nameStart, type.decl.nameEnd, `struct \`${type.name}\` contains itself (${cycle})`, 'structs are stored by value; use an array to add indirection');
      for (const field of type.fields) if (field.type.kind === 'struct') field.type = ERROR;
      return;
    }
    for (const field of type.fields) if (field.type.kind === 'struct') this.layout(field.type, [...path, type]);
    // Bound expansion before flattening a tree of nested value types into Wasm slots.
    if (type.fields.reduce((n, field) => n + slotCount(field.type), 0) > 1000) {
      this.error(type.decl, 'struct exceeds 1000 WebAssembly values', 'use an array for large collections');
      type.laidOut = true;
      return;
    }
    layoutStruct(type);
    type.laidOut = true;
  }

  resolveType(node) {
    if (node.kind === 'ArrayType') {
      const elem = this.resolveType(node.elem);
      return elem === ERROR ? ERROR : arrayOf(elem);
    }
    const type = PRIMITIVES[node.name] ?? this.structs.get(node.name);
    if (type) return type;
    this.error(node, `unknown type \`${node.name}\``, suggest(node.name, [...Object.keys(PRIMITIVES), ...this.structs.keys()]));
    return ERROR;
  }

  declareFn(decl, isPrelude) {
    const { name } = decl;
    const fns = isPrelude ? this.preludeFns : this.userFns;
    const at = (message, hint) => this.errorAt(decl.nameStart, decl.nameEnd, message, hint);
    this.inPrelude = isPrelude;
    this.checkReserved(name, decl.nameStart, decl.nameEnd);

    const seen = new Set();
    const params = decl.params.map((param) => {
      if (seen.has(param.name)) this.error(param, `parameter \`${param.name}\` is declared more than once`);
      seen.add(param.name);
      return { name: param.name, type: this.resolveType(param.type), node: param, sym: null };
    });
    const ret = decl.ret ? this.resolveType(decl.ret) : VOID;
    if (!isPrelude && name === 'memory') at('`memory` is reserved for the WebAssembly memory export', 'choose a different function name');
    if (params.reduce((n, param) => n + slotCount(param.type), 0) > 1000) at('function exceeds 1000 WebAssembly parameters');

    if (!isPrelude && (INTRINSICS.has(name) || PRIMITIVES[name])) return at(`\`${name}\` is a built-in function and cannot be redefined`);
    if (!isPrelude && this.structs.has(name)) return at(`\`${name}\` is already defined as a struct`);
    if (fns.has(name)) return at(`function \`${name}\` is already defined`);

    if (!isPrelude && name === 'frame') {
      const ok = ret === VOID && (params.length === 0 || (params.length === 1 && params[0].type === FLOAT));
      if (!ok) at('`frame` must be declared as `fn frame(t: float)` or `fn frame()`', 'the host calls `frame` once per animation frame with the time in seconds');
    }
    if (!isPrelude && name === 'init' && (params.length > 0 || ret !== VOID)) {
      at('`init` must be declared as `fn init()`', 'the host calls `init` once, before the first frame');
    }

    decl.info = { name, decl, params, ret, isPrelude, inlineExpr: null };
    fns.set(name, decl.info);
    return undefined;
  }

  checkTopLevel(ast, scope, isPrelude) {
    this.scope = scope;
    this.inPrelude = isPrelude;
    this.currentFn = null;
    this.loopDepth = 0;
    const statements = ast.body.filter((item) => item.kind !== 'FnDecl' && item.kind !== 'StructDecl');
    for (const stmt of statements) this.stmt(stmt);
    return statements;
  }

  checkFn(info) {
    const { decl } = info;
    this.inPrelude = info.isPrelude;
    this.scope = new Scope(info.isPrelude ? this.preludeScope : this.userScope);
    this.currentFn = info;
    this.loopDepth = 0;
    for (const param of info.params) {
      if (this.scope.vars.has(param.name)) continue;
      param.sym = this.declare(param.name, param.type, param.node.start, param.node.end, { decl: param.node });
    }
    this.block(decl.body);
    if (info.ret !== VOID && info.ret !== ERROR && !diverges(decl.body)) {
      this.errorAt(decl.nameStart, decl.nameEnd, `function \`${info.name}\` does not return a value on every path`, `it is declared to return \`${typeName(info.ret)}\``);
    }
    // Functions that are a single `return <expr>;` get substituted into their callers.
    const [only] = decl.body.body;
    if (decl.body.body.length === 1 && only.kind === 'Return' && only.value && exprSize(only.value) <= MAX_INLINE_SIZE) {
      info.inlineExpr = only.value;
    }
  }

  declare(name, type, start, end, extra = {}) {
    this.checkReserved(name, start, end);
    if (this.scope.vars.has(name)) this.errorAt(start, end, `\`${name}\` is already declared in this scope`);
    const sym = { name, type, isConst: false, constValue: null, loopVar: false, global: this.scope.isGlobal, decl: null, ...extra };
    this.scope.vars.set(name, sym);
    return sym;
  }

  // ---------------------------------------------------------------- statements

  block(node) {
    this.scope = new Scope(this.scope);
    for (const stmt of node.body) this.stmt(stmt);
    this.scope = this.scope.parent;
  }

  condition(node) {
    const cond = this.expr(node);
    if (cond.type !== BOOL && cond.type !== ERROR) {
      const hint = isNumeric(cond.type) ? 'numbers are not implicitly truthy; compare explicitly, e.g. `x != 0`' : null;
      this.error(cond, `expected a \`bool\` condition, found \`${typeName(cond.type)}\``, hint);
    }
    return cond;
  }

  stmt(s) {
    switch (s.kind) {
      case 'Let': {
        s.init = this.value(s.init);
        let { type } = s.init;
        if (s.typeAnn) {
          type = this.resolveType(s.typeAnn);
          s.init = this.coerce(s.init, type);
        }
        s.sym = this.declare(s.name, type, s.nameStart, s.nameEnd, { isConst: s.isConst, decl: s });
        if (s.isConst && isLiteral(s.init)) s.sym.constValue = s.init;
        break;
      }
      case 'Assign':
        this.assign(s);
        break;
      case 'ExprStmt':
        s.expr = this.expr(s.expr);
        if (s.expr.kind !== 'Call' && s.expr.type !== ERROR) this.error(s.expr, 'this expression has no effect', 'only calls and assignments can be used as statements');
        break;
      case 'If':
        s.cond = this.condition(s.cond);
        this.block(s.then);
        if (s.else) {
          if (s.else.kind === 'Block') this.block(s.else);
          else this.stmt(s.else);
        }
        break;
      case 'While':
        s.cond = this.condition(s.cond);
        this.loopDepth += 1;
        this.block(s.body);
        this.loopDepth -= 1;
        break;
      case 'For': {
        const bound = (node) => {
          const e = this.value(node);
          if (e.type !== INT && e.type !== ERROR) this.error(e, `range bounds must be \`int\`, found \`${typeName(e.type)}\``);
          return e;
        };
        s.from = bound(s.from);
        s.to = bound(s.to);
        this.scope = new Scope(this.scope);
        s.sym = this.declare(s.name, INT, s.nameStart, s.nameEnd, { loopVar: true, decl: s });
        this.loopDepth += 1;
        this.block(s.body);
        this.loopDepth -= 1;
        this.scope = this.scope.parent;
        break;
      }
      case 'Return': {
        if (s.value) s.value = this.value(s.value);
        const fn = this.currentFn;
        if (!fn) {
          this.error(s, '`return` can only be used inside a function');
        } else if (fn.ret === VOID) {
          if (s.value) this.error(s.value, `function \`${fn.name}\` does not return a value`, 'add a return type, e.g. `-> float`');
        } else if (!s.value) {
          this.error(s, `function \`${fn.name}\` must return a \`${typeName(fn.ret)}\``);
        } else {
          s.value = this.coerce(s.value, fn.ret);
        }
        break;
      }
      case 'Break':
      case 'Continue':
        if (this.loopDepth === 0) this.error(s, `\`${s.kind.toLowerCase()}\` can only be used inside a loop`);
        break;
      case 'Block':
        this.block(s);
        break;
      default:
        throw new Error(`unknown statement ${s.kind}`);
    }
  }

  assign(s) {
    s.target = this.target(s.target, s.target);
    s.value = this.value(s.value);
    const to = s.target.type;
    if (s.op === '=') {
      s.value = this.coerce(s.value, to);
      return;
    }
    // `a op= b` is checked as `a = a op b`, with the target evaluated only once.
    s.targetRef = { kind: 'TargetRef', type: to, place: null, start: s.target.start, end: s.target.end };
    const combined = this.binary({ kind: 'Binary', op: s.op.slice(0, -1), left: s.targetRef, right: s.value, start: s.start, end: s.end });
    if (combined.type !== to && combined.type !== ERROR && to !== ERROR) {
      this.error(s.value, `cannot assign \`${typeName(combined.type)}\` to \`${typeName(to)}\``, combined.type === FLOAT && to === INT ? 'convert explicitly with `int(...)`' : null);
    }
    s.compound = combined;
  }

  /** Checks the left-hand side of an assignment. `root` is the whole target, for error reporting. */
  target(node, root) {
    switch (node.kind) {
      case 'Ident': {
        const sym = this.resolve(node);
        if (sym && sym.loopVar) this.error(root, `cannot assign to loop variable \`${sym.name}\``);
        else if (sym && sym.isConst) this.error(root, `cannot assign to constant \`${sym.name}\``, `declare it with \`let\` to make it mutable`);
        return node;
      }
      case 'Field':
        node.object = this.target(node.object, root);
        return this.field(node);
      case 'Index':
        return this.expr(node);
      default:
        this.error(root, 'cannot assign to this expression', 'only variables, fields and array elements can be assigned');
        return this.expr(node);
    }
  }

  // ---------------------------------------------------------------- expressions

  literal(type, value, at) {
    if (type === BOOL) return { kind: 'Bool', value, type, start: at.start, end: at.end };
    return { kind: 'Num', value, isFloat: type === FLOAT, type, start: at.start, end: at.end };
  }

  cast(node, to) {
    if (node.kind === 'Num' || node.kind === 'Bool') {
      if (to === FLOAT) return this.literal(FLOAT, node.value, node);
      if (node.kind === 'Bool') return this.literal(INT, node.value ? 1 : 0, node);
      const truncated = Number.isNaN(node.value) ? 0 : Math.max(-2147483648, Math.min(2147483647, Math.trunc(node.value))) | 0;
      return this.literal(INT, truncated, node);
    }
    return { kind: 'Cast', expr: node, type: to, start: node.start, end: node.end };
  }

  /** Converts `node` to type `to`, widening `int` to `float` implicitly; anything else is an error. */
  coerce(node, to) {
    const from = node.type;
    if (from === to || from === ERROR || to === ERROR) return node;
    if (from === INT && to === FLOAT) return this.cast(node, FLOAT);
    const hint = from === FLOAT && to === INT ? 'convert explicitly with `int(...)`' : null;
    this.error(node, `expected \`${typeName(to)}\`, found \`${typeName(from)}\``, hint);
    return node;
  }

  /** An expression that must produce a value. */
  value(node) {
    const e = this.expr(node);
    if (e.type === VOID) {
      this.error(e, e.kind === 'Call' ? `\`${e.callee}\` does not return a value` : 'this expression has no value');
      e.type = ERROR;
    }
    return e;
  }

  resolve(node) {
    const sym = this.inPrelude || !node.name.startsWith('__') ? this.scope.lookup(node.name) : null;
    if (!sym) {
      const isFn = this.userFns.has(node.name) || this.preludeFns.has(node.name) || INTRINSICS.has(node.name);
      const hint = isFn ? `\`${node.name}\` is a function; call it with \`${node.name}(...)\`` : suggest(node.name, this.scope.names());
      this.error(node, `undefined variable \`${node.name}\``, hint);
      node.type = ERROR;
      return null;
    }
    node.sym = sym;
    node.type = sym.type;
    return sym;
  }

  expr(node) {
    switch (node.kind) {
      case 'Num':
        node.type = node.isFloat ? FLOAT : INT;
        return node;
      case 'Bool':
        node.type = BOOL;
        return node;
      case 'Str':
        this.error(node, 'strings can only be used as arguments to `print`');
        node.type = ERROR;
        return node;
      case 'Ident': {
        const sym = this.resolve(node);
        return sym && sym.constValue ? this.literal(sym.type, sym.constValue.value, node) : node;
      }
      case 'Unary':
        return this.unary(node);
      case 'Binary':
        node.left = this.value(node.left);
        node.right = this.value(node.right);
        return this.binary(node);
      case 'Ternary':
        return this.ternary(node);
      case 'Call':
        return this.call(node);
      case 'Index': {
        node.object = this.value(node.object);
        node.index = this.value(node.index);
        const objectType = node.object.type;
        if (node.index.type !== INT && node.index.type !== ERROR) {
          this.error(node.index, `array index must be \`int\`, found \`${typeName(node.index.type)}\``, node.index.type === FLOAT ? 'convert explicitly with `int(...)`' : null);
        }
        if (objectType.kind === 'array') {
          node.type = objectType.elem;
        } else {
          if (objectType !== ERROR) this.error(node.object, `cannot index into a value of type \`${typeName(objectType)}\``);
          node.type = ERROR;
        }
        return node;
      }
      case 'Field':
        node.object = this.value(node.object);
        return this.field(node);
      case 'ArrayRepeat': {
        node.value = this.value(node.value);
        node.count = this.value(node.count);
        if (node.count.type !== INT && node.count.type !== ERROR) this.error(node.count, `array length must be \`int\`, found \`${typeName(node.count.type)}\``);
        node.type = node.value.type === ERROR ? ERROR : arrayOf(node.value.type);
        return node;
      }
      case 'ArrayLit': {
        node.elements = node.elements.map((element) => this.value(element));
        if (node.elements.length === 0) {
          this.error(node, 'cannot infer the element type of an empty array', 'write `[0; n]` to create an array of `n` zeroes');
          node.type = ERROR;
          return node;
        }
        const types = node.elements.map((element) => element.type);
        const elem = types.every(isNumeric) && types.includes(FLOAT) ? FLOAT : types.find((type) => type !== ERROR) ?? ERROR;
        node.elements = node.elements.map((element) => this.coerce(element, elem));
        node.type = elem === ERROR ? ERROR : arrayOf(elem);
        return node;
      }
      default:
        throw new Error(`unknown expression ${node.kind}`);
    }
  }

  field(node) {
    const type = node.object.type;
    node.type = ERROR;
    if (type === ERROR) return node;
    if (type.kind !== 'struct') {
      const hint = type.kind === 'array' && (node.name === 'len' || node.name === 'length') ? 'use `len(array)` to get the length of an array' : null;
      this.errorAt(node.nameStart, node.nameEnd, `type \`${typeName(type)}\` has no fields`, hint);
      return node;
    }
    const field = type.fields.find((candidate) => candidate.name === node.name);
    if (!field) {
      const names = type.fields.map((candidate) => candidate.name);
      const hint = suggest(node.name, names) ?? `its fields are ${names.map((name) => `\`${name}\``).join(', ')}`;
      this.errorAt(node.nameStart, node.nameEnd, `struct \`${type.name}\` has no field \`${node.name}\``, hint);
      return node;
    }
    node.field = field;
    node.type = field.type;
    return node;
  }

  unary(node) {
    node.operand = this.value(node.operand);
    const { operand, op } = node;
    const type = operand.type;
    node.type = type;
    if (type === ERROR) return node;
    if (op === '-') {
      if (operand.kind === 'Num') return this.literal(type, type === INT ? -operand.value | 0 : -operand.value, node);
      if (isNumeric(type)) return node;
      if (isVector(type)) {
        node.lifted = true;
        return node;
      }
    } else if (op === '!') {
      if (operand.kind === 'Bool') return this.literal(BOOL, !operand.value, node);
      if (type === BOOL) return node;
    } else if (type === INT) {
      return operand.kind === 'Num' ? this.literal(INT, ~operand.value, node) : node;
    }
    this.error(node, `operator \`${op}\` cannot be applied to \`${typeName(type)}\``);
    node.type = ERROR;
    return node;
  }

  /** Types a binary node whose operands are already checked. */
  binary(node) {
    const { op } = node;
    const lt = node.left.type;
    const rt = node.right.type;
    const yieldsBool = ORDERING.has(op) || EQUALITY.has(op) || LOGICAL.has(op);
    if (lt === ERROR || rt === ERROR) {
      node.type = yieldsBool ? BOOL : ERROR;
      return node;
    }
    const mismatch = (hint = null) => {
      this.error(node, `operator \`${op}\` cannot be applied to \`${typeName(lt)}\` and \`${typeName(rt)}\``, hint);
      node.type = yieldsBool ? BOOL : ERROR;
      return node;
    };
    const unifyNumeric = () => {
      const type = lt === FLOAT || rt === FLOAT ? FLOAT : INT;
      node.left = this.coerce(node.left, type);
      node.right = this.coerce(node.right, type);
      return type;
    };

    if (LOGICAL.has(op)) {
      if (lt !== BOOL || rt !== BOOL) return mismatch();
      node.type = BOOL;
    } else if (BITWISE.has(op)) {
      if (lt !== INT || rt !== INT) return mismatch(lt === BOOL && rt === BOOL ? `use \`${op}${op}\` for booleans` : null);
      node.type = INT;
    } else if (isNumeric(lt) && isNumeric(rt)) {
      const type = unifyNumeric();
      node.type = yieldsBool ? BOOL : type;
    } else if (EQUALITY.has(op) && lt === BOOL && rt === BOOL) {
      node.type = BOOL;
    } else if (ARITHMETIC.has(op) && (isVector(lt) || isVector(rt))) {
      // Arithmetic lifts component-wise over all-float structs: `v + w`, `v * 2.0`, `1.0 / v`.
      if (isVector(lt) && isVector(rt) ? lt !== rt : !(isNumeric(lt) || isNumeric(rt))) return mismatch();
      if (isNumeric(lt)) node.left = this.coerce(node.left, FLOAT);
      if (isNumeric(rt)) node.right = this.coerce(node.right, FLOAT);
      node.type = isVector(lt) ? lt : rt;
      node.lifted = true;
      return node;
    } else {
      const structs = lt.kind === 'struct' || rt.kind === 'struct';
      return mismatch(structs && ARITHMETIC.has(op) ? 'arithmetic is only defined for structs whose fields are all `float`' : null);
    }
    return this.fold(node);
  }

  fold(node) {
    const { left, right, op } = node;
    if (!isLiteral(left) || !isLiteral(right)) return node;
    const a = left.value;
    const b = right.value;
    if (LOGICAL.has(op)) return this.literal(BOOL, op === '&&' ? a && b : a || b, node);
    if (ORDERING.has(op) || EQUALITY.has(op)) return this.literal(BOOL, compare(op, a, b), node);
    if (left.type === FLOAT) return this.literal(FLOAT, foldFloat(op, a, b), node);
    if ((op === '/' || op === '%') && b === 0) {
      this.error(node, 'division by zero');
      return node;
    }
    if (op === '/' && a === -2147483648 && b === -1) return node;
    return this.literal(INT, foldInt(op, a, b), node);
  }

  ternary(node) {
    node.cond = this.condition(node.cond);
    node.then = this.value(node.then);
    node.else = this.value(node.else);
    const a = node.then.type;
    const b = node.else.type;
    if (a === ERROR || b === ERROR) {
      node.type = a === ERROR ? b : a;
      return node;
    }
    if (a !== b && !(isNumeric(a) && isNumeric(b))) {
      this.error(node, `the branches of \`?:\` have different types: \`${typeName(a)}\` and \`${typeName(b)}\``);
      node.type = ERROR;
      return node;
    }
    node.type = a === b ? a : FLOAT;
    node.then = this.coerce(node.then, node.type);
    node.else = this.coerce(node.else, node.type);
    if (node.cond.kind === 'Bool') return node.cond.value ? node.then : node.else;
    return node;
  }

  // ---------------------------------------------------------------- calls

  call(node) {
    const name = node.callee;
    const at = (message, hint) => this.errorAt(node.calleeStart, node.calleeEnd, message, hint);
    const fn = (!this.inPrelude && this.userFns.get(name)) || null;
    const struct = fn || this.inPrelude ? null : this.structs.get(name);
    const isIntrinsic = INTRINSICS.has(name) || (this.inPrelude && INTERNAL_INTRINSICS.has(name));

    if (!fn && !struct && isIntrinsic) return this.intrinsic(node);
    const callee = fn ?? (struct ? null : this.preludeFns.get(name));
    node.args = node.args.map((arg) => this.value(arg));

    if (struct) {
      node.target = { kind: 'struct', type: struct };
      node.type = struct;
      if (this.arity(node, struct.fields.length, `struct \`${name}\` has`, 'field')) {
        node.args = node.args.map((arg, i) => this.coerce(arg, struct.fields[i].type));
      }
      return node;
    }
    if (!callee) {
      const known = [...this.userFns.keys(), ...this.preludeFns.keys(), ...INTRINSICS, ...this.structs.keys()];
      const hint = this.scope.lookup(name) ? `\`${name}\` is a variable, not a function` : suggest(name, known);
      at(`undefined function \`${name}\``, hint);
      node.type = ERROR;
      return node;
    }
    node.target = { kind: 'fn', fn: callee };
    node.type = callee.ret;
    if (this.arity(node, callee.params.length, `\`${name}\` takes`, 'argument')) {
      node.args = node.args.map((arg, i) => this.coerce(arg, callee.params[i].type));
    }
    return node;
  }

  arity(node, expected, subject, noun) {
    if (node.args.length === expected) return true;
    this.errorAt(node.calleeStart, node.end, `${subject} ${expected} ${noun}${expected === 1 ? '' : 's'}, but ${node.args.length} ${node.args.length === 1 ? 'was' : 'were'} given`);
    return false;
  }

  intrinsic(node) {
    const name = node.callee;
    node.target = { kind: 'intrinsic', name };
    const takes = (n) => this.arity(node, n, `\`${name}\` takes`, 'argument');
    const allTo = (type) => { node.args = node.args.map((arg) => this.coerce(arg, type)); };

    if (name === 'print') {
      node.args = node.args.map((arg) => {
        if (arg.kind !== 'Str') return this.value(arg);
        arg.type = STR;
        return arg;
      });
      node.type = VOID;
      return node;
    }

    node.args = node.args.map((arg) => this.value(arg));
    const [first] = node.args;
    const types = node.args.map((arg) => arg.type);
    const broken = types.includes(ERROR);

    switch (name) {
      case 'int':
      case 'float': {
        const to = name === 'int' ? INT : FLOAT;
        node.type = to;
        if (!takes(1) || broken) return node;
        if (first.type === to) return first;
        if (isNumeric(first.type) || (to === INT && first.type === BOOL)) return this.cast(first, to);
        this.error(first, `cannot convert \`${typeName(first.type)}\` to \`${name}\``);
        return node;
      }
      case 'abs':
        node.type = takes(1) ? first.type : ERROR;
        if (node.type !== ERROR && !isNumeric(first.type)) {
          this.error(first, `\`abs\` expects a number, found \`${typeName(first.type)}\``);
          node.type = ERROR;
        }
        return node;
      case 'min':
      case 'max':
        node.type = ERROR;
        if (!takes(2) || broken) return node;
        if (!types.every(isNumeric)) {
          this.error(node, `\`${name}\` expects two numbers, found \`${typeName(types[0])}\` and \`${typeName(types[1])}\``);
          return node;
        }
        node.type = types.includes(FLOAT) ? FLOAT : INT;
        allTo(node.type);
        return node;
      case 'len':
        node.type = INT;
        if (takes(1) && !broken && first.type.kind !== 'array') this.error(first, `\`len\` expects an array, found \`${typeName(first.type)}\``);
        return node;
      case 'pixel':
        node.type = VOID;
        if (takes(3)) allTo(INT);
        return node;
      case 'clock':
        node.type = FLOAT;
        takes(0);
        return node;
      case '__alloc':
        node.type = INT;
        return node;
      case '__store32':
      case '__bad_screen':
        node.type = VOID;
        return node;
      default:
        node.type = FLOAT;
        if (takes(NATIVE_MATH[name] ? 1 : HOST_MATH[name])) allTo(FLOAT);
        return node;
    }
  }
}

/**
 * Resolves names and types across the prelude and the user program, annotating the AST in place.
 * Returns the pieces the code generator needs.
 */
export function check(prelude, program, diagnostics) {
  return new Checker(diagnostics).run(prelude, program);
}
