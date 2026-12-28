# Embed Flint

Run this as an ES module from the project root. The compiler and runtime work in Node.js and modern browsers.

```js
import { compile, formatDiagnostic } from './src/compiler/index.js';
import { load } from './src/host/runtime.js';

const result = compile('fn twice(x: int) -> int { return x * 2; } print(twice(21));');
if (!result.ok) {
  for (const d of result.diagnostics) console.error(formatDiagnostic(d, result.file));
} else {
  const app = load(result.bytes, { onPrint: console.log });
  app.start();
  console.log(app.exports.twice(8)); // 16
}
```

A successful compile includes `bytes`, `stats`, `debug` and a lazy `wat()` listing. Diagnostics use one-based lines and columns and zero-based source offsets. Call `describeError(error, result.debug)` from the runtime to map execution failures to source locations where the engine supplies Wasm stack offsets.

## Drive a frame

1. Create a fresh instance with `load(bytes, { onPrint, clock })`. Both callbacks are optional.
2. Call `app.start()` once. Check `app.width` and `app.height` for a static image.
3. If `app.hasFrame`, call `app.setMouse(x, y, down)` and `app.frame(seconds)` for each frame.
4. Read `app.pixels()` after drawing. This returns a live RGBA view. Copy it with `.slice()` to keep it across further allocations.
5. Release the entire instance to reclaim its memory. In Node, `encodePng(pixels, width, height, scale)` from `src/host/png.js` returns a PNG buffer.

## Binary interface

The Wasm module exports linear `memory` and all user functions. Scalar integers and booleans use `i32`, floats use `f64`, structs expand in field order, and arrays expand to an `i32` byte pointer and an `i32` length. Multiple results use Wasm multi-value returns. The instance owns pointers. The host is responsible for passing valid arguments.

A numeric module can be import-free. Other programs request a subset of `env` functions for printing, math, time and runtime errors. Inspect `WebAssembly.Module.imports(new WebAssembly.Module(result.bytes))` before using a custom host. [The shipped host](../src/host/runtime.js) defines the contract, including the optional `__start` export and framebuffer globals. A downloaded binary contains no JavaScript host or source debug table. Treat internals prefixed with `__` as version-specific.

The Node package exports the compiler at `flint`, runtime at `flint/runtime` and PNG encoder at `flint/png` when installed from a local tarball. The source checkout can be used directly without installing it.
