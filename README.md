# Flint

[Open the playground](https://nexushubs.github.io/flint/playground/) · [Project site](https://nexushubs.github.io/flint/) · [Language guide](docs/language.md) · [Nexushubs Software](https://nexushubs.com)

**Write a simulation, see every pixel, and export the WebAssembly.**

Flint is a small, statically typed language for creative coding. Use it to paint pixels, simulate particles, or trace rays. Its compiler, runtime, and eight examples fit in a [single offline playground](dist/flint.html).

![Flint running a ray marcher alongside the source and generated WebAssembly text](docs/playground.png)

## Try it in a browser

For an offline copy, download [flint.html](dist/flint.html) and open the saved file in a modern browser. If your code host displays the source, use its raw file download. No install or server is required.

1. Choose **falling sand**, click a material in the strip at the bottom of the canvas, and drag to paint.
2. Choose **raymarched blobs**, change `R1` from `0.53` to `0.8`, and watch the geometry change.
3. Pause on a frame you like. Save the image with **png**, your program with **source**, or the compiled module with **wasm**.

The editor keeps one **your draft** entry when browser storage is available. Download your source before starting another sketch. The **wat** tab shows how each source line translates into WebAssembly instructions.

## A first sketch

Paste this into the editor. Change `6.0` to adjust the speed or `0.15` to change the spacing between rings.

```rust
screen(240, 160);

fn frame(t: float) {
  for y in 0..height() {
    for x in 0..width() {
      let dx = x - 120.0;
      let dy = y - 80.0;
      let r = sqrt(dx * dx + dy * dy);
      let wave = 0.5 + 0.5 * cos(0.15 * r - 6.0 * t);
      pixel(x, y, rgb(wave, wave * wave, 1.0 - wave));
    }
  }
}
```

Flint compiles directly to a Wasm binary. The editor runs the program in a worker, copies the framebuffer to a canvas, and keeps the last successful version visible while you correct errors. A program can also draw once or simply call `print(42);`.

## Use the command line

From a checkout with Node.js 20 or newer, the compiler and renderer need no installed packages.

```sh
node bin/flint.mjs check examples/boids.flint
node bin/flint.mjs run examples/benchmark.flint
node bin/flint.mjs render examples/fire.flint --frames 90 --scale 3 -o fire.png
node bin/flint.mjs build examples/sand.flint -o sand.wasm
node bin/flint.mjs wat examples/mandelbrot.flint
```

The renderer advances time by 1/60 second per frame. Use `--dt` to change it and `--mouse=80,40` to simulate a held pointer. For a repeatable render, call `seed(n)` in the program and avoid wall-clock input. Run `node bin/flint.mjs --help` for all flags.

## What to explore

| Interest | Start here |
| --- | --- |
| Cellular automata | [Fire](examples/fire.flint), [sand](examples/sand.flint), [reaction–diffusion](examples/reaction.flint) |
| Particle motion | [Boids](examples/boids.flint) |
| Light and geometry | [Ray marching](examples/raymarch.flint), [path tracing](examples/pathtracer.flint) |
| Numerical programming | [Mandelbrot](examples/mandelbrot.flint), [console benchmarks](examples/benchmark.flint) |

Read the [language guide](docs/language.md), [embedding guide](docs/embedding.md), or [contributor guide](CONTRIBUTING.md). The compiler and host are plain JavaScript modules with no runtime dependencies. Browser tests use Playwright Core.

Flint favors explicit loops, mutable arrays, and value structs. Allocate working buffers once and reuse them. Arrays live until their Wasm instance is discarded. Run trusted programs on the CLI. See [execution limits](SECURITY.md).

**Also from [Nexushubs Software](https://nexushubs.com)** — [Kite](https://github.com/nexushubs/kite) is our functional language for learning how type inference, pattern matching, and bytecode execution work. Choose Flint when you want to build an image or simulation. Choose Kite when you want to inspect how a program is typed and evaluated.

[MIT license](LICENSE) · Copyright © 2026 Nexushubs Software
