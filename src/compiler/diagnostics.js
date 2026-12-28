/** Source text plus a line index, used to turn byte offsets into line/column positions. */
export class SourceFile {
  constructor(text) {
    this.text = text;
    this.lineStarts = [0];
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) === 10) this.lineStarts.push(i + 1);
    }
  }

  /** 1-based line number containing `offset`. */
  lineOf(offset) {
    const starts = this.lineStarts;
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  position(offset) {
    const line = this.lineOf(offset);
    return { line, col: offset - this.lineStarts[line - 1] + 1 };
  }

  lineText(line) {
    const start = this.lineStarts[line - 1];
    const end = line < this.lineStarts.length ? this.lineStarts[line] : this.text.length;
    return this.text.slice(start, end).replace(/[\r\n]+$/, '');
  }
}

export function diagnostic(message, start, end, hint = null) {
  return { severity: 'error', message, start, end: Math.max(end, start), hint };
}

const ANSI = { red: '\x1b[31;1m', blue: '\x1b[34;1m', bold: '\x1b[1m', dim: '\x1b[2m', reset: '\x1b[0m' };

/** Renders a diagnostic with a source excerpt and a caret underline, rustc style. */
export function formatDiagnostic(diag, file, { color = false, filename = null } = {}) {
  const paint = (code, text) => (color ? `${ANSI[code]}${text}${ANSI.reset}` : text);
  const { line, col } = file.position(diag.start);
  const text = file.lineText(line).replace(/\t/g, ' ');
  const gutter = ' '.repeat(String(line).length);
  const width = Math.max(1, Math.min(diag.end - diag.start, text.length - col + 1));
  const where = filename ? `${filename}:${line}:${col}` : `${line}:${col}`;
  const out = [
    `${paint('red', 'error')}${paint('bold', `: ${diag.message}`)}`,
    `${gutter}${paint('blue', '-->')} ${where}`,
    `${gutter} ${paint('blue', '|')}`,
    `${paint('blue', `${line} |`)} ${text}`,
    `${gutter} ${paint('blue', '|')} ${' '.repeat(col - 1)}${paint('red', '^'.repeat(width))}`,
  ];
  if (diag.hint) out.push(`${gutter} ${paint('blue', '=')} ${paint('bold', 'hint')}: ${diag.hint}`);
  return out.join('\n');
}
