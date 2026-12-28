# Contributing to Flint

Good first contributions include a compact sketch, a smaller diagnostic reproduction, or a compiler test. For a new language feature, include the shortest useful program and describe the generated Wasm and per-frame allocation cost.

## Local checks

The CLI, compiler tests and bundler need Node.js 20 or newer. Browser checks require a development dependency and Chromium.

```sh
npm ci
npx --no-install playwright-core install chromium
npm run verify
```

If Chromium or Chrome is already installed, set `CHROME_BIN` to the executable path and skip the browser installation. `npm run verify` runs Node tests, rebuilds the offline playground, and checks it in a real browser. Run `npm test` while iterating. The generated `dist/flint.html` belongs in source control. Include a rebuilt copy when changing the compiler, runtime, playground or examples.

For additional browser checks, install Firefox and WebKit with `npx --no-install playwright-core install firefox webkit`. Set `BROWSER_ENGINE=firefox` or `BROWSER_ENGINE=webkit` when running `npm run test:browser`. The default is Chromium.

## Where changes belong

- [Compiler entry](src/compiler/index.js) runs the lexer, parser, checker, code generator and binary encoder in order. The compiler validates every module before returning it.
- [Types](src/compiler/types.js) defines the flattened value layout. [Code generation](src/compiler/codegen.js), [binary encoding](src/compiler/wasm.js) and [text output](src/compiler/wat.js) should agree.
- [Built-ins](src/compiler/builtins.js) defines the prelude. [The host](src/host/runtime.js) supplies imports and frame access for both the worker and the CLI.
- [Runner](playground/runner.js) owns one worker per compile. [The app](playground/app.js) keeps new editor diagnostics separate from output from the previous valid program.
- [Tests](test/) include randomized comparisons against JavaScript, CLI subprocess tests and all example programs. [Browser tests](scripts/browser-test.mjs) use the single-file build.

Keep runtime modules dependency-free. Add a regression test for a bug fix. Include reproduction steps, expected output, actual output, and the Node or browser version with bug reports.

## Release check

Run `npm run verify` and `npm pack --dry-run`. Review the package contents, license and generated HTML. `npm pack` creates a local tarball. The package stays private to prevent accidental registry publication. CI checks that the committed HTML matches the build.

## GitHub Pages

Run `npm run pages` to assemble `_site/` and `npm run test:pages` to exercise the production site at the project path. The homepage is at `/flint/`. The editor is at `/flint/playground/`. The site uses relative paths for local assets. The hero illustration was generated with `shot`. The example previews come from running the actual programs.

CI runs the checks on pull requests and pushes. Publishing requires the upstream `nexushubs/flint` repository, a successful check matrix, the current `master` commit, and a repository variable called `PAGES_ENABLED` set to `true`. In Settings → Pages choose GitHub Actions. Configure the `github-pages` environment for `master`. Run the verification workflow on `master` to deploy manually. Pull requests never publish.

To pause deployments set `PAGES_ENABLED` to `false`. To restore a previous site, revert the change on `master` and let the checks run again. Pausing leaves the current site online. Use Pages settings to unpublish if needed. [GitHub Pages workflow reference](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).
