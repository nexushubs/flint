// Assemble just the public project site and the same offline bundle we ship.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { compile } from '../src/compiler/index.js';
import { load } from '../src/host/runtime.js';
import { encodePng } from '../src/host/png.js';

const root = new URL('../', import.meta.url);
const site = new URL('_site/', root);
rmSync(site, { recursive: true, force: true });
mkdirSync(new URL('playground/', site), { recursive: true });
for (const file of ['index.html', 'style.css', 'artwork.webp']) {
  copyFileSync(new URL('pages/' + file, root), new URL(file, site));
}
copyFileSync(new URL('LICENSE', root), new URL('LICENSE.txt', site));
copyFileSync(new URL('dist/flint.html', root), new URL('playground/index.html', site));

// Use real pixels from the examples. A fixed time step makes previews repeatable.
for (const [name, frames] of [['raymarch', 24], ['mandelbrot', 170], ['reaction', 100]]) {
  const source = readFileSync(new URL('examples/' + name + '.flint', root), 'utf8');
  const result = compile(source);
  if (!result.ok) throw new Error(name + ' failed to compile');
  const app = load(result.bytes);
  app.start();
  for (let frame = 0; frame < frames; frame++) app.frame(frame / 60);
  writeFileSync(new URL(name + '.png', site), encodePng(app.pixels(), app.width, app.height));
}
console.log('Built _site/ for /flint/');
