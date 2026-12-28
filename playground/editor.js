import { highlight } from './highlight.js';

/**
 * A small code editor: a transparent textarea layered over a highlighted copy
 * of the same text, plus a line-number gutter. Errors arrive as squiggles and
 * an error-line band. Handles Tab, Enter auto-indent, outdenting `}`, and
 * Cmd/Ctrl+/ line comments.
 */
export class Editor {
  constructor(root, onChange) {
    this.input = root.querySelector('#input');
    this.highlightLayer = root.querySelector('#highlight-layer');
    this.gutter = root.querySelector('#gutter');
    this.errline = root.querySelector('#errline');
    this.onChange = onChange;
    this.ranges = [];

    this.input.addEventListener('input', () => {
      this.render();
      this.onChange();
    });
    this.input.addEventListener('scroll', () => this.syncScroll());
    this.input.addEventListener('keydown', (event) => this.onKeydown(event));
  }

  get value() { return this.input.value; }

  set value(text) {
    this.input.value = text;
    this.render();
  }

  setRanges(ranges) {
    this.ranges = ranges;
    this.render();
  }

  render() {
    const text = this.value;
    const html = highlight(text, this.ranges);
    this.highlightLayer.innerHTML = `${html}\n`;
    this.gutter.innerHTML = text
      .split('\n')
      .map((_, i) => `<div data-line="${i + 1}">${i + 1}</div>`)
      .join('');
    const errLines = new Set(this.ranges.map((r) => r.line));
    for (const div of this.gutter.children) {
      div.classList.toggle('err', errLines.has(Number(div.dataset.line)));
    }
    const first = this.ranges[0];
    if (first) {
      this.errline.hidden = false;
      this.errline.style.top = `${8 + (first.line - 1) * 19 - this.input.scrollTop}px`;
    } else {
      this.errline.hidden = true;
    }
    this.syncScroll();
  }

  syncScroll() {
    const top = this.input.scrollTop;
    const left = this.input.scrollLeft;
    this.highlightLayer.scrollTop = top;
    this.highlightLayer.scrollLeft = left;
    this.gutter.scrollTop = top;
    const first = this.ranges[0];
    if (first) this.errline.style.top = `${8 + (first.line - 1) * 19 - top}px`;
  }

  /** Moves the caret to a 1-based line/column and focuses the editor. */
  reveal(line, col) {
    const lines = this.value.split('\n');
    let offset = 0;
    for (let i = 0; i < line - 1 && i < lines.length; i += 1) offset += lines[i].length + 1;
    offset += col - 1;
    this.input.focus();
    this.input.setSelectionRange(offset, offset);
    this.input.scrollTop = Math.max(0, (line - 1) * 19 - this.input.clientHeight / 2);
    this.syncScroll();
  }

  indentAt(index) {
    const upto = this.value.slice(0, index);
    const lineStart = upto.lastIndexOf('\n') + 1;
    return (/^[ \t]*/.exec(upto.slice(lineStart)) ?? [''])[0];
  }

  onKeydown(event) {
    if (event.key === 'Escape') {
      this.releaseTab = true;
      return;
    }
    const leave = this.releaseTab && event.key === 'Tab';
    if (event.key !== 'Shift') this.releaseTab = false;
    if (leave || event.isComposing) return;
    const el = this.input;
    const { selectionStart: start, selectionEnd: end } = el;

    if (event.key === 'Tab') {
      event.preventDefault();
      document.execCommand('insertText', false, '  ');
      return;
    }
    if (event.key === 'Enter' && start === end) {
      event.preventDefault();
      let indent = this.indentAt(start);
      const before = el.value.slice(0, start).replace(/[ \t]+$/, '');
      if (before.endsWith('{')) indent += '  ';
      document.execCommand('insertText', false, `\n${indent}`);
      // If the cursor sat between braces, leave a closing line behind.
      if (el.value[el.selectionStart] === '}') {
        const pos = el.selectionStart;
        document.execCommand('insertText', false, `\n${indent.slice(0, -2)}`);
        el.setSelectionRange(pos, pos);
      }
      return;
    }
    if (event.key === '}' && start === end) {
      const lineStart = el.value.lastIndexOf('\n', start - 1) + 1;
      if (/^[ \t]*$/.test(el.value.slice(lineStart, start)) && el.value.slice(lineStart, start).length >= 2) {
        el.setSelectionRange(start - 2, start);
        document.execCommand('insertText', false, '');
        el.setSelectionRange(el.selectionStart, el.selectionStart);
      }
      return; // let the } insert normally
    }
    if ((event.metaKey || event.ctrlKey) && event.key === '/') {
      event.preventDefault();
      this.toggleComment();
    }
  }

  toggleComment() {
    const el = this.input;
    const text = el.value;
    const startLine = text.lastIndexOf('\n', el.selectionStart - 1) + 1;
    let endLine = text.indexOf('\n', el.selectionEnd);
    if (endLine === -1) endLine = text.length;


    const lines = text.slice(startLine, endLine).split('\n');
    const allCommented = lines.every((line) => line.trim() === '' || line.trimStart().startsWith('//'));
    const toggled = lines.map((line) => {
      if (line.trim() === '') return line;
      if (allCommented) return line.replace(/^(\s*)\/\/\s?/, '$1');
      return `${(/^[ \t]*/.exec(line))[0]}// ${line.trimStart()}`;
    });
    el.setSelectionRange(startLine, endLine);
    document.execCommand('insertText', false, toggled.join('\n'));
    el.setSelectionRange(startLine, startLine + toggled.join('\n').length);
    this.render();
    this.onChange();
  }
}
