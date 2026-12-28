import { SourceFile, diagnostic, formatDiagnostic } from './diagnostics.js';
import { tokenize } from './lexer.js';
import { parse } from './parser.js';
import { check } from './checker.js';
import { generate } from './codegen.js';
import { encodeModule } from './wasm.js';
import { printWat } from './wat.js';
import { PRELUDE } from './builtins.js';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * Compiles Flint source to a WebAssembly binary.
 *
 * On success: `{ ok: true, bytes, debug, wat(), stats, diagnostics: [] }`.
 * On failure: `{ ok: false, diagnostics }`, where each diagnostic has `message`, `start`, `end`
 * (source offsets), 1-based `line`/`col`, and an optional `hint`.
 */
export function compile(source, { boundsChecks = true } = {}) {
  try {
    return compileSource(source, boundsChecks);
  } catch (err) {
    if (!(err instanceof RangeError) || !/call stack|recursion/i.test(err.message)) throw err;
    const file = new SourceFile(source);
    const diag = diagnostic('source is nested too deeply', 0, 1, 'split the expression into smaller bindings');
    return { ok: false, file, diagnostics: [{ ...diag, line: 1, col: 1 }] };
  }
}

function compileSource(source, boundsChecks) {
  const started = now();
  const file = new SourceFile(source);
  const diagnostics = [];
  const fail = () => {
    diagnostics.sort((a, b) => a.start - b.start);
    for (const diag of diagnostics) Object.assign(diag, file.position(diag.start));
    return { ok: false, diagnostics, file };
  };

  // Each phase only runs on input the previous one accepted, so one mistake is reported once.
  const lexed = tokenize(source);
  for (const error of lexed.errors) diagnostics.push(error);
  if (diagnostics.length > 0) return fail();
  const program = parse(source, lexed.tokens, diagnostics);
  if (diagnostics.length > 0) return fail();

  const preludeErrors = [];
  const prelude = parse(PRELUDE, tokenize(PRELUDE).tokens, preludeErrors);
  const checked = check(prelude, program, diagnostics);
  if (preludeErrors.length > 0) throw new Error(`prelude failed to parse: ${preludeErrors[0].message}`);
  if (diagnostics.length > 0) return fail();

  const module = generate(checked, file, { boundsChecks });
  const { bytes, debug } = encodeModule(module);
  if (!WebAssembly.validate(bytes)) {
    diagnostics.push(diagnostic('generated WebAssembly failed validation in this engine', 0, 1, 'check engine size limits or report a compiler issue'));
    return fail();
  }
  return {
    ok: true,
    bytes,
    debug,
    diagnostics,
    file,
    wat: () => printWat(module, file),
    stats: { ms: now() - started, bytes: bytes.length, functions: module.funcs.length, imports: module.imports.length },
  };
}

export { SourceFile, diagnostic, formatDiagnostic, tokenize };
