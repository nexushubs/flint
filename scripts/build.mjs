// Bundles the playground into one self-contained HTML file.
//
// The project has no dependencies and no build framework; this script is the
// entire toolchain. It walks the module graph, turns ES module syntax into a
// tiny lazy registry, inlines the CSS, the example programs and the worker
// script (itself a bundle), and emits dist/flint.html — a double-clickable file.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLES_DIR = resolve(ROOT, 'examples');

function resolveImport(spec, fromFile) {
  if (spec === 'virtual:examples') return spec;
  if (spec === 'virtual:worker') return spec;
  return resolve(dirname(fromFile), spec);
}

/** Reads a module, rewrites its imports/exports into registry form, and records dependencies. */
function loadModule(file, modules, order) {
  const key = relative(ROOT, file);
  if (modules.has(key)) return;
  let source = readFileSync(file, 'utf8');
  const deps = [];

  const keyOf = (spec) => {
    const resolved = resolveImport(spec, file);
    return resolved.startsWith('virtual:') ? resolved : relative(ROOT, resolved);
  };

  source = source.replace(/^import\s*\{([^}]*)\}\s*from\s*'([^']+)'\s*;/gm, (match, names, spec) => {
    deps.push(spec);
    const pairs = names.split(',').map((n) => n.trim()).filter(Boolean).map((n) => {
      const [imported, local] = n.split(/\s+as\s+/);
      return `${(local ?? imported).trim()}: ${imported.trim()}`;
    });
    return `const { ${pairs.join(', ')} } = require(${JSON.stringify(keyOf(spec))});`;
  });
  source = source.replace(/^import\s+(\w+)\s+from\s*'([^']+)'\s*;/gm, (match, name, spec) => {
    deps.push(spec);
    return `const ${name} = require(${JSON.stringify(keyOf(spec))}).default;`;
  });

  const exported = [];
  source = source.replace(/^export\s+function\s+(\w+)/gm, (match, name) => {
    exported.push(name);
    return `function ${name}`;
  });
  source = source.replace(/^export\s+class\s+(\w+)/gm, (match, name) => {
    exported.push(name);
    return `class ${name}`;
  });
  source = source.replace(/^export\s+(const|let)\s+(\w+)\s*=/gm, (match, kind, name) => {
    exported.push(name);
    return `${kind} ${name} =`;
  });
  source = source.replace(/^export\s+default\s+/gm, 'exports.default = ');
  source = source.replace(/^export\s*\{([^}]*)\}\s*;/gm, (match, names) => {
    const pairs = names.split(',').map((n) => n.trim()).filter(Boolean).map((n) => {
      const [local, exported] = n.split(/\s+as\s+/);
      return `${(exported ?? local).trim()}: ${local.trim()}`;
    });
    return `Object.assign(exports, { ${pairs.join(', ')} });`;
  });

  if (exported.length > 0) {
    source += `\nObject.assign(exports, { ${exported.join(', ')} });`;
  }

  modules.set(key, source);
  order.push(key);
  for (const dep of deps) {
    if (dep.startsWith('virtual:')) continue;
    loadModule(resolveImport(dep, file), modules, order);
  }
}

/** Builds a standalone script string from an entry module. */
export function bundle(entry) {
  const modules = new Map();
  const order = [];
  loadModule(resolve(ROOT, entry), modules, order);

  const parts = [
    '(function () {',
    'var __modules = {};',
    'var __cache = {};',
    'function require(id) {',
    '  if (__cache[id]) return __cache[id].exports;',
    '  var module = { exports: {} };',
    '  __cache[id] = module;',
    '  __modules[id](module, module.exports, require);',
    '  return module.exports;',
    '}',
  ];
  for (const key of order) {
    parts.push(`__modules[${JSON.stringify(key)}] = function (module, exports, require) {`);
    parts.push(modules.get(key));
    parts.push('};');
  }
  parts.push(`require(${JSON.stringify(relative(ROOT, resolve(ROOT, entry)))});`);
  parts.push('})();');
  return parts.join('\n');
}

/** The example programs as a virtual module. */
function examplesModule() {
  const names = {
    'raymarch.flint': 'raymarched blobs',
    'pathtracer.flint': 'path tracer',
    'mandelbrot.flint': 'mandelbrot deep dive',
    'reaction.flint': 'reaction–diffusion',
    'sand.flint': 'falling sand',
    'boids.flint': 'boids',
    'fire.flint': 'doom fire',
    'benchmark.flint': 'console & benchmarks',
  };
  const entries = [];
  for (const [file, name] of Object.entries(names)) {
    const source = readFileSync(resolve(EXAMPLES_DIR, file), 'utf8');
    entries.push(`  { name: ${JSON.stringify(name)}, file: ${JSON.stringify(file)}, source: ${JSON.stringify(source)} }`);
  }
  return `exports.default = [\n${entries.join(',\n')}\n];`;
}

export function buildPlayground() {
  const template = readFileSync(resolve(ROOT, 'playground/template.html'), 'utf8');
  const css = readFileSync(resolve(ROOT, 'playground/style.css'), 'utf8');
  const worker = bundle('playground/worker.js');
  const main = bundle('playground/app.js');
  // Splice the virtual modules into the main bundle: examples and the worker source string.
  const workerInject = `__modules['virtual:worker'] = function (module, exports) { exports.default = ${JSON.stringify(worker)}; };\n`;
  const examplesInject = `__modules['virtual:examples'] = function (module, exports) { ${examplesModule()} };\n`;
  const full = main.replace("function require(id) {", () => `${workerInject}${examplesInject}function require(id) {`);

  const license = readFileSync(resolve(ROOT, 'LICENSE'), 'utf8').trim();
  const html = template.replace('<!DOCTYPE html>', () => '<!DOCTYPE html>\n<!--\n' + license + '\n-->')
    .replace('/*STYLE*/', () => css)
    .replace('/*SCRIPT*/', () => full.replace(/<\/script/gi, '<\\/script'));

  mkdirSync(resolve(ROOT, 'dist'), { recursive: true });
  const out = resolve(ROOT, 'dist/flint.html');
  writeFileSync(out, html);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = buildPlayground();
  const bytes = readFileSync(out).length;
  console.log(`wrote ${out} (${(bytes / 1024).toFixed(1)} KB)`);
}
