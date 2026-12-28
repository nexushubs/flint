#!/usr/bin/env node
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { compile, formatDiagnostic } from '../src/compiler/index.js';
import { load, describeError } from '../src/host/runtime.js';
import { encodePng } from '../src/host/png.js';

const USAGE = `flint — pixel graphics and simulations compiled to WebAssembly

Usage:
  flint run <file>                 compile and run; prints go to stdout
  flint check <file>               report errors without running
  flint build <file> [-o out.wasm] write the WebAssembly binary
  flint wat <file>                 print the generated WebAssembly as text
  flint render <file> [-o out.png] run frames headlessly and save the framebuffer

Options:
  -o, --out <path>     output path
      --frames <n>     frames to run for \`run\` and \`render\` (default 1)
      --dt <seconds>   simulated time per frame (default 1/60)
      --scale <n>      integer magnification for \`render\` (default 1)
      --mouse <x,y>    hold the mouse button down at this position
      --no-bounds      omit array bounds checks`;

function fail(message, status = 1) {
  console.error(message);
  process.exit(status);
}

function usageError(message) {
  fail(`flint: ${message}\nRun flint --help for usage.`, 2);
}

function parseOptions() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        out: { type: 'string', short: 'o' },
        frames: { type: 'string', default: '1' },
        dt: { type: 'string', default: String(1 / 60) },
        scale: { type: 'string', default: '1' },
        mouse: { type: 'string' },
        'no-bounds': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (err) {
    usageError(err.message);
  }
}

const { values: options, positionals } = parseOptions();
const [command, path] = positionals;
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}
if (!command || !path) fail(USAGE, 2);
if (!['check', 'build', 'run', 'render', 'wat'].includes(command)) usageError(`unknown command ${command}`);
if (positionals.length !== 2) usageError('expected one input file');
if (options.out !== undefined && (!options.out || !['build', 'render'].includes(command))) usageError('--out requires a filename and build or render');
const frames = Number(options.frames);
const dt = Number(options.dt);
const scale = Number(options.scale);
if (!Number.isSafeInteger(frames) || frames < 1) usageError('--frames must be a positive integer');
if (!Number.isFinite(dt) || dt <= 0) usageError('--dt must be a positive finite number');
if (!Number.isSafeInteger(scale) || scale < 1) usageError('--scale must be a positive integer');
const mouse = options.mouse?.split(',');
if (mouse && (mouse.length !== 2 || mouse.some((s) => !s.trim() || !Number.isFinite(Number(s))))) {
  usageError('--mouse expects two finite coordinates, e.g. --mouse=20,15');
}

function save(out, data) {
  const src = statSync(path);
  const dest = statSync(out, { throwIfNoEntry: false });
  if (resolve(out) === resolve(path) || (dest && src.dev === dest.dev && src.ino === dest.ino)) {
    usageError('output would overwrite the input file');
  }
  writeFileSync(out, data);
}

function execute(result) {
  try {
    const program = load(result.bytes, { onPrint: (line) => console.log(line) });
    if (mouse) program.setMouse(Number(mouse[0]), Number(mouse[1]), true);
    program.start();
    const started = performance.now();
    for (let i = 0; program.hasFrame && i < frames; i += 1) program.frame(i * dt);
    return { program, msPerFrame: program.hasFrame ? (performance.now() - started) / frames : 0 };
  } catch (err) {
    const { message, line, fn } = describeError(err, result.debug);
    fail(`runtime error: ${message}${line ? `\n  at ${path}:${line}${fn ? ` (in ${fn})` : ''}` : ''}`);
  }
}

try {
  const color = process.stderr.isTTY;
  const result = compile(readFileSync(path, 'utf8'), { boundsChecks: !options['no-bounds'] });
  if (!result.ok) {
    for (const diag of result.diagnostics) console.error(`${formatDiagnostic(diag, result.file, { color, filename: path })}\n`);
    console.error(`${result.diagnostics.length} error${result.diagnostics.length === 1 ? '' : 's'}`);
    process.exit(1);
  }

  switch (command) {
    case 'check':
      console.log(`ok — ${result.stats.bytes} bytes of WebAssembly, compiled in ${result.stats.ms.toFixed(1)} ms`);
      break;
    case 'build': {
      const out = options.out ?? `${basename(path).replace(/\.[^.]+$/, '')}.wasm`;
      save(out, result.bytes);
      console.log(`wrote ${out} (${result.stats.bytes} bytes)`);
      break;
    }
    case 'wat':
      console.log(result.wat());
      break;
    case 'run':
      execute(result);
      break;
    case 'render': {
      const { program, msPerFrame } = execute(result);
      if (program.width <= 0 || program.height <= 0) {
        console.error('this program never called `screen(width, height)`, so there is nothing to render');
        process.exit(1);
      }
      const out = options.out ?? `${basename(path).replace(/\.[^.]+$/, '')}.png`;
      save(out, encodePng(program.pixels(), program.width, program.height, scale));
      console.log(`wrote ${out} (${program.width}x${program.height}, ${msPerFrame.toFixed(2)} ms/frame over ${options.frames} frames)`);
      break;
    }
  }
} catch (err) {
  fail(`flint: ${err.message}`);
}
