import { diagnostic } from './diagnostics.js';

class ParseError extends Error {
  constructor(diag) {
    super(diag.message);
    this.diag = diag;
  }
}

// Bitwise operators bind tighter than comparisons (unlike C), so `x & 1 == 0` means what it says.
const BINARY_PRECEDENCE = new Map([
  ['||', 1], ['&&', 2],
  ['==', 3], ['!=', 3], ['<', 3], ['<=', 3], ['>', 3], ['>=', 3],
  ['|', 4], ['^', 5], ['&', 6],
  ['<<', 7], ['>>', 7], ['>>>', 7],
  ['+', 8], ['-', 8],
  ['*', 9], ['/', 9], ['%', 9],
]);

const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '>>>=']);
const STATEMENT_START = new Set(['fn', 'struct', 'let', 'const', 'if', 'while', 'for', 'return', 'break', 'continue']);

class Parser {
  constructor(source, tokens, diagnostics) {
    this.source = source;
    this.tokens = tokens;
    this.diagnostics = diagnostics;
    this.pos = 0;
  }

  get tok() { return this.tokens[this.pos]; }

  get prevEnd() { return this.pos > 0 ? this.tokens[this.pos - 1].end : 0; }

  at(kind) { return this.tok.kind === kind; }

  next() {
    const tok = this.tok;
    if (tok.kind !== 'eof') this.pos += 1;
    return tok;
  }

  eat(kind) {
    if (!this.at(kind)) return false;
    this.pos += 1;
    return true;
  }

  describe(tok) {
    return tok.kind === 'eof' ? 'end of file' : `\`${this.source.slice(tok.start, tok.end)}\``;
  }

  error(message, start = this.tok.start, end = this.tok.end, hint = null) {
    return new ParseError(diagnostic(message, start, end, hint));
  }

  expect(kind, what = `\`${kind}\``) {
    if (this.at(kind)) return this.next();
    const message = `expected ${what}, found ${this.describe(this.tok)}`;
    // A missing terminator is reported where it should have been, not at whatever follows.
    if (kind === ';' || kind === ')' || kind === ']') throw this.error(message, this.prevEnd, this.prevEnd);
    const hint = kind === '{' && this.at('=') ? 'use `==` to compare values' : null;
    throw this.error(message, this.tok.start, this.tok.end, hint);
  }

  /** Runs `parse`; on a syntax error, records it and skips ahead to a likely statement boundary. */
  recover(parse) {
    const before = this.pos;
    try {
      return parse();
    } catch (err) {
      if (!(err instanceof ParseError)) throw err;
      this.diagnostics.push(err.diag);
      this.synchronize();
      if (this.pos === before) this.next();
      return null;
    }
  }

  synchronize() {
    let depth = 0;
    while (!this.at('eof')) {
      const { kind } = this.tok;
      if (depth === 0 && (kind === '}' || STATEMENT_START.has(kind))) return;
      this.pos += 1;
      if (kind === '{') depth += 1;
      else if (kind === '}') depth -= 1;
      if (depth === 0 && (kind === ';' || kind === '}')) return;
    }
  }

  parseProgram() {
    const body = [];
    while (!this.at('eof')) {
      const item = this.recover(() => this.parseItem(true));
      if (item) body.push(item);
    }
    return { kind: 'Program', body, start: 0, end: this.source.length };
  }

  parseItem(topLevel) {
    if (!this.at('fn') && !this.at('struct')) return this.parseStatement();
    const misplaced = topLevel ? null : this.error(`${this.at('fn') ? 'functions' : 'structs'} can only be declared at the top level`);
    const decl = this.at('fn') ? this.parseFn() : this.parseStruct();
    // A nested declaration is still parsed in full, so that it yields one error rather than a cascade.
    if (misplaced) this.diagnostics.push(misplaced.diag);
    return misplaced ? null : decl;
  }

  parseFn() {
    const { start } = this.next();
    const name = this.expect('ident', 'a function name');
    this.expect('(');
    const params = [];
    while (!this.at(')')) {
      const param = this.expect('ident', 'a parameter name');
      this.expect(':', `\`:\` and a type for parameter \`${param.value}\``);
      const type = this.parseType();
      params.push({ kind: 'Param', name: param.value, type, start: param.start, end: param.end });
      if (!this.eat(',')) break;
    }
    this.expect(')');
    const ret = this.eat('->') ? this.parseType() : null;
    const body = this.parseBlock();
    return { kind: 'FnDecl', name: name.value, nameStart: name.start, nameEnd: name.end, params, ret, body, start, end: this.prevEnd };
  }

  parseStruct() {
    const { start } = this.next();
    const name = this.expect('ident', 'a struct name');
    this.expect('{');
    const fields = [];
    while (!this.at('}')) {
      const field = this.expect('ident', 'a field name');
      this.expect(':', `\`:\` and a type for field \`${field.value}\``);
      const type = this.parseType();
      fields.push({ name: field.value, type, start: field.start, end: field.end });
      if (!this.eat(',')) break;
    }
    this.expect('}');
    return { kind: 'StructDecl', name: name.value, nameStart: name.start, nameEnd: name.end, fields, start, end: this.prevEnd };
  }

  parseType() {
    const { start } = this.tok;
    if (this.eat('[')) {
      const elem = this.parseType();
      this.expect(']');
      return { kind: 'ArrayType', elem, start, end: this.prevEnd };
    }
    const name = this.expect('ident', 'a type');
    return { kind: 'NamedType', name: name.value, start, end: name.end };
  }

  parseBlock() {
    const open = this.expect('{');
    const body = [];
    while (!this.at('}')) {
      if (this.at('eof')) throw this.error('this `{` is never closed', open.start, open.end);
      const stmt = this.recover(() => this.parseItem(false));
      if (stmt) body.push(stmt);
    }
    this.next();
    return { kind: 'Block', body, start: open.start, end: this.prevEnd };
  }

  parseStatement() {
    const { kind, start } = this.tok;
    switch (kind) {
      case 'let':
      case 'const': {
        this.next();
        const name = this.expect('ident', 'a variable name');
        const typeAnn = this.eat(':') ? this.parseType() : null;
        this.expect('=', `\`=\` (\`${kind}\` bindings must be initialised)`);
        const init = this.parseExpr();
        this.expect(';');
        return { kind: 'Let', isConst: kind === 'const', name: name.value, nameStart: name.start, nameEnd: name.end, typeAnn, init, start, end: this.prevEnd };
      }
      case 'if':
        return this.parseIf();
      case 'while': {
        this.next();
        const cond = this.parseExpr();
        const body = this.parseBlock();
        return { kind: 'While', cond, body, start, end: this.prevEnd };
      }
      case 'for': {
        this.next();
        const name = this.expect('ident', 'a loop variable');
        this.expect('in');
        const from = this.parseExpr();
        this.expect('..', '`..` (loops iterate over a range such as `0..n`)');
        const to = this.parseExpr();
        const body = this.parseBlock();
        return { kind: 'For', name: name.value, nameStart: name.start, nameEnd: name.end, from, to, body, start, end: this.prevEnd };
      }
      case 'return': {
        this.next();
        const value = this.at(';') || this.at('}') ? null : this.parseExpr();
        this.expect(';');
        return { kind: 'Return', value, start, end: this.prevEnd };
      }
      case 'break':
      case 'continue':
        this.next();
        this.expect(';');
        return { kind: kind === 'break' ? 'Break' : 'Continue', start, end: this.prevEnd };
      case '{':
        return this.parseBlock();
      default: {
        const expr = this.parseExpr();
        if (ASSIGN_OPS.has(this.tok.kind)) {
          const op = this.next().kind;
          const value = this.parseExpr();
          this.expect(';');
          return { kind: 'Assign', op, target: expr, value, start, end: this.prevEnd };
        }
        this.expect(';');
        return { kind: 'ExprStmt', expr, start, end: this.prevEnd };
      }
    }
  }

  parseIf() {
    const { start } = this.next();
    const cond = this.parseExpr();
    const then = this.parseBlock();
    let otherwise = null;
    if (this.eat('else')) otherwise = this.at('if') ? this.parseIf() : this.parseBlock();
    return { kind: 'If', cond, then, else: otherwise, start, end: this.prevEnd };
  }

  parseExpr() {
    const cond = this.parseBinary(1);
    if (!this.eat('?')) return cond;
    const then = this.parseExpr();
    this.expect(':', '`:` to complete the `?:` expression');
    const otherwise = this.parseExpr();
    return { kind: 'Ternary', cond, then, else: otherwise, start: cond.start, end: otherwise.end };
  }

  parseBinary(minPrecedence) {
    let left = this.parseUnary();
    for (;;) {
      const precedence = BINARY_PRECEDENCE.get(this.tok.kind);
      if (!precedence || precedence < minPrecedence) return left;
      const op = this.next().kind;
      const right = this.parseBinary(precedence + 1);
      left = { kind: 'Binary', op, left, right, start: left.start, end: right.end };
    }
  }

  parseUnary() {
    const { kind, start } = this.tok;
    if (kind === '-' || kind === '!' || kind === '~') {
      this.next();
      const operand = this.parseUnary();
      return { kind: 'Unary', op: kind, operand, start, end: operand.end };
    }
    return this.parsePostfix();
  }

  parsePostfix() {
    let expr = this.parsePrimary();
    for (;;) {
      if (this.eat('[')) {
        const index = this.parseExpr();
        this.expect(']');
        expr = { kind: 'Index', object: expr, index, start: expr.start, end: this.prevEnd };
      } else if (this.eat('.')) {
        const name = this.expect('ident', 'a field name');
        expr = { kind: 'Field', object: expr, name: name.value, nameStart: name.start, nameEnd: name.end, start: expr.start, end: name.end };
      } else if (this.at('(')) {
        throw this.error('only named functions can be called');
      } else {
        return expr;
      }
    }
  }

  parsePrimary() {
    const tok = this.tok;
    const { start, end } = tok;
    switch (tok.kind) {
      case 'num':
        this.next();
        return { kind: 'Num', value: tok.value, isFloat: tok.isFloat, start, end };
      case 'str':
        this.next();
        return { kind: 'Str', value: tok.value, start, end };
      case 'true':
      case 'false':
        this.next();
        return { kind: 'Bool', value: tok.kind === 'true', start, end };
      case 'ident': {
        this.next();
        if (!this.eat('(')) return { kind: 'Ident', name: tok.value, start, end };
        const args = [];
        while (!this.at(')')) {
          args.push(this.parseExpr());
          if (!this.eat(',')) break;
        }
        this.expect(')');
        return { kind: 'Call', callee: tok.value, calleeStart: start, calleeEnd: end, args, start, end: this.prevEnd };
      }
      case '(': {
        this.next();
        const inner = this.parseExpr();
        this.expect(')');
        return inner;
      }
      case '[': {
        this.next();
        if (this.eat(']')) return { kind: 'ArrayLit', elements: [], start, end: this.prevEnd };
        const first = this.parseExpr();
        if (this.eat(';')) {
          const count = this.parseExpr();
          this.expect(']');
          return { kind: 'ArrayRepeat', value: first, count, start, end: this.prevEnd };
        }
        const elements = [first];
        while (this.eat(',') && !this.at(']')) elements.push(this.parseExpr());
        this.expect(']');
        return { kind: 'ArrayLit', elements, start, end: this.prevEnd };
      }
      default:
        throw this.error(`expected an expression, found ${this.describe(tok)}`);
    }
  }
}

/** Parses a token stream into an AST. Syntax errors are appended to `diagnostics`. */
export function parse(source, tokens, diagnostics) {
  return new Parser(source, tokens, diagnostics).parseProgram();
}
