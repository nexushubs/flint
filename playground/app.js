import { compile } from '../src/compiler/index.js';
import { Editor } from './editor.js';
import { Runner } from './runner.js';
import { annotateWat } from './highlight.js';
import examples from 'virtual:examples';

const COMPILE_DELAY = 220;
const MAX_CONSOLE_LINES = 600;

const $ = (id) => document.getElementById(id);

const editor = new Editor($('editor'), scheduleCompile);
const canvas = $('screen');
const ctx = canvas.getContext('2d');
let compiled = null;
let frameMs = null;
let compileTimer;
let rafPending = false;
let runtimeError = '';
let problems = [];
let editing = false;
let hasFrame = false;
let currentExample = '';
let lastHealth = '';

function printLine(text, isError = false) {
  const out = $('console-out');
  const div = document.createElement('div');
  if (isError) div.className = 'err-line';
  div.textContent = text;
  out.appendChild(div);
  while (out.childElementCount > MAX_CONSOLE_LINES) out.firstChild.remove();
}

function selectTab(name) {
  for (const tab of document.querySelectorAll('.tab')) {
    tab.classList.toggle('active', tab.dataset.tab === name);
    tab.setAttribute('aria-pressed', String(tab.dataset.tab === name));
  }
  for (const panel of document.querySelectorAll('.panel')) panel.hidden = panel.id !== 'panel-' + name;
}
for (const tab of document.querySelectorAll('.tab')) {
  tab.addEventListener('click', () => selectTab(tab.dataset.tab));
}
selectTab('console');

function draw(msg) {
  canvas.hidden = !msg.pixels;
  $('canvas-empty').hidden = Boolean(msg.pixels);
  $('png-btn').disabled = !msg.pixels;
  if (!msg.pixels) return;
  if (canvas.width !== msg.width || canvas.height !== msg.height) {
    canvas.width = msg.width;
    canvas.height = msg.height;
    canvas.style.setProperty('--ratio', msg.width / msg.height);
  }
  ctx.putImageData(new ImageData(msg.pixels, msg.width, msg.height), 0, 0);
}

const runner = new Runner({
  onReady(msg) {
    hasFrame = msg.hasFrame;
    draw(msg);
    updateStats();
    if (hasFrame) pump();
  },
  onFrame(msg) {
    frameMs = frameMs ? frameMs * 0.85 + msg.ms * 0.15 : msg.ms;
    draw(msg);
    updateStats();
    pump();
  },
  onError(err) {
    const where = err.line ? ' (line ' + err.line + (err.fn ? ', in ' + err.fn : '') + ')' : '';
    runtimeError = 'runtime error' + where + ': ' + err.message;
    printLine(runtimeError, true);
    selectTab('console');
    $('panel-console').scrollTop = $('panel-console').scrollHeight;
    updateStats();
  },
  onPrints(lines) {
    for (const line of lines) printLine(line);
    $('panel-console').scrollTop = $('panel-console').scrollHeight;
  },
});

function pump() {
  if (rafPending || !runner.playing) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    runner.tick();
  });
}

canvas.addEventListener('pointermove', (event) => {
  const rect = canvas.getBoundingClientRect();
  runner.mouse.x = (event.clientX - rect.left) * (canvas.width / rect.width);
  runner.mouse.y = (event.clientY - rect.top) * (canvas.height / rect.height);
});
canvas.addEventListener('pointerdown', (event) => {
  canvas.setPointerCapture(event.pointerId);
  runner.mouse.down = true;
  const rect = canvas.getBoundingClientRect();
  runner.mouse.x = (event.clientX - rect.left) * (canvas.width / rect.width);
  runner.mouse.y = (event.clientY - rect.top) * (canvas.height / rect.height);
});
canvas.addEventListener('pointerup', () => { runner.mouse.down = false; });
canvas.addEventListener('pointercancel', () => { runner.mouse.down = false; });

// ------------------------------------------------------------------ compile

function scheduleCompile() {
  clearTimeout(compileTimer);
  editing = true;
  clearExampleLink();
  currentExample = '';
  draft = editor.value;
  draftOption.hidden = false;
  picker.value = '';
  save();
  updateStats();
  compileTimer = setTimeout(recompile, COMPILE_DELAY);
}

function startProgram() {
  $('console-out').replaceChildren();
  $('png-btn').disabled = true;
  canvas.hidden = true;
  $('canvas-empty').hidden = true;
  runtimeError = '';
  hasFrame = false;
  frameMs = null;
  runner.resetClock();
  runner.load(compiled.bytes, compiled.debug);
  updateStats();
}

function recompile() {
  clearTimeout(compileTimer);
  editing = false;
  const result = compile(editor.value);
  problems = result.diagnostics;
  showProblems(problems);
  if (!result.ok) {
    updateStats();
    return;
  }
  compiled = result;
  $('wat-out').innerHTML = annotateWat(result.wat());
  startProgram();
}

// Keep diagnostics separate from the last successful worker's frame updates.
function updateStats() {
  const blocked = editing || problems.length > 0 || !compiled;
  $('download-btn').disabled = blocked;
  $('restart-btn').disabled = blocked;
  $('pause-btn').disabled = !hasFrame || Boolean(runtimeError);
  const stats = $('stats');
  const parts = [];
  let state = 'ok';
  if (editing) state = 'checking…';
  else if (problems.length) {
    state = problems.length + (problems.length === 1 ? ' error' : ' errors');
    if (compiled) parts.push('showing last good version');
  } else if (runtimeError) state = runtimeError;
  else if (compiled) {
    parts.push((compiled.stats.bytes / 1024).toFixed(1) + ' KB wasm', 'compiled in ' + compiled.stats.ms.toFixed(1) + ' ms');
    if (hasFrame && frameMs !== null) parts.push(runner.playing ? frameMs.toFixed(1) + ' ms/frame' : 'paused');
  }
  const label = document.createElement('span');
  label.className = editing ? '' : problems.length || runtimeError ? 'bad' : 'ok';
  label.textContent = state;
  stats.replaceChildren(label, parts.join('  ·  '));
  if (state !== lastHealth) $('health').textContent = lastHealth = state;
}

function showProblems(diagnostics) {
  editor.setRanges(diagnostics.map((d) => ({ start: d.start, end: Math.max(d.end, d.start + 1), line: d.line })));
  $('problem-count').textContent = diagnostics.length > 0 ? String(diagnostics.length) : '';
  const list = $('problems-list');
  list.innerHTML = '';
  if (diagnostics.length === 0) {
    list.innerHTML = '<div class="problems-empty">no problems — the program compiled cleanly</div>';
    return;
  }
  for (const diag of diagnostics) {
    const item = document.createElement('button');
    item.className = 'problem';
    item.innerHTML = `<span class="loc">${diag.line}:${diag.col}</span> <span class="msg"></span>${diag.hint ? ` <span class="hint"></span>` : ''}`;
    item.querySelector('.msg').textContent = diag.message;
    if (diag.hint) item.querySelector('.hint').textContent = diag.hint;
    item.addEventListener('click', () => editor.reveal(diag.line, diag.col));
    list.appendChild(item);
  }
}

// ------------------------------------------------------------------ actions

const picker = $('example-picker');
const draftOption = new Option('your draft', '');
picker.add(draftOption);
for (const example of examples) picker.add(new Option(example.name, example.file));
const STORAGE_KEY = 'flint.playground.v1';
let draft = null;

function clearExampleLink() {
  if (!location.search || location.protocol === 'file:') return;
  const url = new URL(location.href);
  url.searchParams.delete('example');
  history.replaceState(history.state, '', url);
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ draft, file: currentExample }));
  } catch { /* A local file or private browser can have storage disabled. */ }
}

function loadExample(file) {
  const example = examples.find((item) => item.file === file);
  currentExample = example?.file ?? '';
  picker.value = currentExample;
  editor.value = example?.source ?? draft;
  editor.input.scrollTop = 0;
  editor.input.scrollLeft = 0;
  editor.input.setSelectionRange(0, 0);
  editor.syncScroll();
  selectTab('console');
  setPlaying(true);
  recompile();
  save();
}
picker.addEventListener('change', () => {
  clearExampleLink();
  loadExample(picker.value);
});

function setPlaying(playing) {
  runner.setPlaying(playing);
  $('pause-btn').classList.toggle('paused', !playing);
  $('pause-btn').textContent = playing ? 'pause' : 'resume';
  updateStats();
  if (playing) pump();
}
$('pause-btn').addEventListener('click', () => setPlaying(!runner.playing));
$('restart-btn').addEventListener('click', () => {
  setPlaying(true);
  startProgram();
});

function download(blob, extension) {
  if (!blob) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = (currentExample.split('.')[0] || 'sketch') + '.' + extension;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

$('download-btn').addEventListener('click', () => download(new Blob([compiled.bytes], { type: 'application/wasm' }), 'wasm'));
$('source-btn').addEventListener('click', () => download(new Blob([editor.value], { type: 'text/plain' }), 'flint'));
$('png-btn').addEventListener('click', () => canvas.toBlob((blob) => download(blob, 'png')));

document.addEventListener('keydown', (event) => {
  if ($('reference').open) return;
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault();
    setPlaying(true);
    recompile();
    return;
  }
  if (event.target !== document.body || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === ' ') { event.preventDefault(); $('pause-btn').click(); }
  if (event.key.toLowerCase() === 'r') $('restart-btn').click();
});

$('reference-link').addEventListener('click', () => $('reference').showModal());
$('reference-close').addEventListener('click', () => $('reference').close());
$('reference').addEventListener('click', (event) => {
  if (event.target === $('reference')) $('reference').close();
});

$('reference-body').innerHTML = `
<h2>shape of a program</h2>
<p>Top-level statements run once, in order. If you define <code>fn init()</code> it runs next;
if you define <code>fn frame(t: float)</code> it runs once per animation frame, with <code>t</code>
in seconds. Declare the framebuffer size anywhere at the top level with <code>screen(width, height)</code>,
then draw with <code>pixel(x, y, rgb(r, g, b))</code>, where the channels are 0.0–1.0.</p>
<pre>fn init() { screen(200, 120); }

fn frame(t: float) {
  for y in 0..height() {
    for x in 0..width() {
      pixel(x, y, rgb(x / 200.0, y / 120.0, 0.5 + 0.5 * sin(t)));
    }
  }
}</pre>
<h2>types</h2>
<p><code>int</code> (32-bit, wraps), <code>float</code> (64-bit), <code>bool</code>. Ints widen to floats
implicitly; the reverse needs <code>int(x)</code>. Arrays are <code>[T]</code>, made with
<code>[value; length]</code> or <code>[a, b, c]</code>, read and written with <code>a[i]</code>,
measured with <code>len(a)</code>. Array access is bounds-checked; violations are reported with the line number.</p>
<h2>structs</h2>
<p>Structs are plain values — no allocation, no identity. If every field is a float, arithmetic
operators work component-wise:</p>
<pre>struct Vec3 { x: float, y: float, z: float }

fn dot(a: Vec3, b: Vec3) -> float { return a.x * b.x + a.y * b.y + a.z * b.z; }

let v = Vec3(1, 2, 3) * 2 + Vec3(0.5, 0, 0);
print(dot(v, -v));</pre>
<h2>syntax</h2>
<table>
<tr><th>binding</th><td><code>let x = 1; let y: float = 2; const N = 10;</code></td></tr>
<tr><th>functions</th><td><code>fn add(a: int, b: int) -> int { return a + b; }</code></td></tr>
<tr><th>control flow</th><td><code>if</code> / <code>else</code>, <code>while</code>, <code>for i in 0..n</code>, <code>break</code>, <code>continue</code>, <code>return</code></td></tr>
<tr><th>operators</th><td><code>+ - * / %</code> &nbsp;<code>&amp; | ^ &lt;&lt; &gt;&gt; &gt;&gt;&gt;</code> &nbsp;<code>== != &lt; &lt;= &gt; &gt;=</code> &nbsp;<code>&amp;&amp; || !</code> &nbsp;<code>cond ? a : b</code></td></tr>
<tr><th>compound</th><td><code>+= -= *= /= %= &amp;= |= ^= &lt;&lt;= &gt;&gt;=</code></td></tr>
</table>
<h2>built-ins</h2>
<p><code>sqrt floor ceil trunc sin cos tan asin acos atan atan2 exp log pow</code> (floats),
<code>abs min max</code> (ints or floats), <code>clamp mix fract round sign step smoothstep</code>,
<code>rgb(r, g, b)</code>, <code>pixel(x, y, color)</code>, <code>clear(color)</code>,
<code>width() height()</code>, <code>rand() rand_int() seed(n)</code>, <code>clock()</code>,
<code>print(...)</code>, <code>len(a)</code>, <code>int(x) float(x)</code>,
and <code>mouse_x() mouse_y() mouse_down()</code> for input.</p>
<h2>things worth knowing</h2>
<p>Small single-expression functions can be inlined. Constants are folded. Every function is
exported from the wasm module, so a <code>flint build</code> binary is usable from any host.
Integer division by zero and out-of-bounds indexing trap with the offending line; unbounded recursion is
caught too. Arrays share memory. Assigning one to another variable aliases it. Allocate long-lived arrays once in initialization. Memory is reclaimed on restart.</p>
<p>Use Ctrl/Cmd + Enter to restart and Ctrl/Cmd + / to toggle a comment. Press Escape before Tab to leave the editor. The playground keeps one draft in this browser when storage is available. Save the source to keep your own copy.</p>
`;

// The same bundle runs as a downloaded file or under the Pages project path.
if (location.pathname.endsWith('/playground/') && location.protocol !== 'file:') {
  $('brand-name').href = '../';
}
let initial = examples[0].file;
try {
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
  if (typeof saved?.draft === 'string') draft = saved.draft;
  if (examples.some((item) => item.file === saved?.file) || (saved?.file === '' && draft !== null)) initial = saved.file;
} catch { /* Invalid or inaccessible storage. */ }
// Only bundled examples can be selected through a URL. Keep the stored draft.
const requested = new URLSearchParams(location.search).get('example');
const linked = examples.find((item) => item.file === requested + '.flint');
if (linked) initial = linked.file;
draftOption.hidden = draft === null;
loadExample(initial);
