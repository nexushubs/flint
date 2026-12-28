import { tokenize } from '../src/compiler/lexer.js';
import { BUILTIN_NAMES } from '../src/compiler/builtins.js';

const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const TYPE_NAMES = new Set(['int', 'float', 'bool']);

/**
 * Renders source as syntax-highlighted HTML, covering every character exactly once.
 * `ranges` (source offsets) are painted with a wavy red underline.
 */
export function highlight(source, ranges = []) {
  const { tokens } = tokenize(source, { trivia: true });
  let html = '';
  let pos = 0;
  let rangeIndex = 0;

  const paint = (text, cls) => {
    if (!text) return;
    const content = escapeHtml(text);
    html += cls ? `<span class="${cls}">${content}</span>` : content;
  };
  const paintRange = (start, end, cls) => {
    // Emit [start, end) in pieces, splitting at squiggle boundaries.
    let at = start;
    while (at < end) {
      while (rangeIndex < ranges.length && ranges[rangeIndex].end <= at) rangeIndex += 1;
      const range = rangeIndex < ranges.length ? ranges[rangeIndex] : null;
      const inside = range && at >= range.start && at < range.end;
      const next = inside ? Math.min(end, range.end) : range && range.start < end ? range.start : end;
      paint(source.slice(at, next), inside ? 'squiggle' : cls);
      at = next;
    }
  };

  for (const token of tokens) {
    if (token.kind === 'eof') break;
    if (token.start > pos) paintRange(pos, token.start, null); // whitespace
    let cls = null;
    switch (token.cat) {
      case 'kw': cls = token.value === 'true' || token.value === 'false' ? 'tk-num' : 'tk-kw'; break;
      case 'num': cls = 'tk-num'; break;
      case 'str': cls = 'tk-str'; break;
      case 'comment': cls = 'tk-comment'; break;
      case 'error': cls = 'tk-error'; break;
      case 'ident': cls = TYPE_NAMES.has(token.value) ? 'tk-type' : BUILTIN_NAMES.has(token.value) ? 'tk-builtin' : 'tk-ident'; break;
      default: cls = 'tk-op';
    }
    paintRange(token.start, token.end, cls);
    pos = token.end;
  }
  paintRange(pos, source.length, null);
  return html;
}

/** Wraps each line of `html` (from `highlight`) so lines can be targeted individually. Not needed for now. */
export function annotateWat(wat) {
  return escapeHtml(wat).replace(/^(\s*)(;;.*)$/gm, '$1<span class="wat-line">$2</span>');
}
