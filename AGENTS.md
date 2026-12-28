# Flint development

- Use Node.js 20 or newer. Run `npm test` for compiler, runtime, examples and CLI checks.
- Run `npm ci` for development tooling. Use `npx --no-install playwright-core install chromium` or set `CHROME_BIN` to a local browser. Run `npm run verify` before release.
- Keep the compiler and host dependency-free at runtime. Browser modules must work with the simple module bundler in `scripts/build.mjs`.
- Generate `dist/flint.html` with `npm run bundle`. Edit original sources and include the regenerated file.
- Cover changes with focused regression tests. Update the reference and docs when semantics change.
