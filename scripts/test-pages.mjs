import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, sep } from 'node:path';
import { chromium, firefox, webkit } from 'playwright-core';

// Mount the generated files under the same project path as GitHub Pages.
// The server only serves files present at startup, including nested assets.
const project = 'flint';
const sibling = 'kite';
const root = new URL('../_site/', import.meta.url);
const files = new Set((await readdir(root, { recursive: true })).map((file) => file.split(sep).join('/')));
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.png': 'image/png', '.txt': 'text/plain', '.md': 'text/markdown' };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const prefix = '/' + project + '/';
  const file = path.slice(prefix.length) + (path.endsWith('/') ? 'index.html' : '');
  if (!path.startsWith(prefix) || !files.has(file) || !mime[extname(file)]) {
    res.writeHead(404).end();
    return;
  }
  const data = await readFile(new URL(file, root));
  res.writeHead(200, { 'Content-Type': mime[extname(file)] }).end(data);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = 'http://127.0.0.1:' + server.address().port + '/' + project + '/';
const engine = process.env.BROWSER_ENGINE ?? 'chromium';
let browser;
try {
  const type = { chromium, firefox, webkit }[engine];
  browser = await type.launch(engine === 'chromium'
    ? { executablePath: process.env.CHROME_BIN, args: ['--no-proxy-server'] }
    : {});
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (res) => { if (res.status() >= 400) errors.push(res.url()); });
  await page.goto(url);
  const hrefs = await page.locator('a').evaluateAll((links) => links.map((link) => link.href));
  for (const href of ['https://nexushubs.com/', 'https://github.com/nexushubs/' + project, 'https://github.com/nexushubs/' + sibling, new URL('../' + sibling + '/', url).href]) {
    assert.ok(hrefs.includes(href), 'Missing link to ' + href);
  }
  await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode())));
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Page overflows at ' + width);
  }
  const links = hrefs.filter((link) => link.includes('?example='));
  assert.equal(new Set(links).size, 8);
  const picker = page.getByRole('combobox');
  const input = page.locator('textarea');
  const draft = 'print(314);';
  const pending = page.waitForEvent('download');
  await page.getByText('Download HTML').click();
  const downloaded = await pending;
  assert.equal(downloaded.suggestedFilename(), 'flint.html');
  assert.deepEqual(await readFile(await downloaded.path()), await readFile(new URL('../dist/flint.html', import.meta.url)));
  await page.getByText('Open playground').click();
  await input.fill(draft);
  await page.locator('#console-out').getByText('314').waitFor();
  for (const link of links) {
    await page.goto(link);
    assert.equal(await picker.inputValue(), new URL(link).searchParams.get('example') + '.flint');
    await page.locator('#stats').filter({ hasText: 'ms/frame' }).waitFor();
    assert.equal(await page.locator('#problem-count').textContent(), '');
  }
  await picker.selectOption('');
  await page.locator('#console-out').getByText('314').waitFor();
  assert.equal(page.url(), url + 'playground/');
  await page.goto(url + 'playground/?example=unrecognized');
  await page.getByRole('combobox').waitFor();
  assert.equal(await input.inputValue(), draft);
  await page.getByRole('link', { name: 'Flint home' }).click();
  assert.equal(page.url(), url);
  assert.deepEqual(errors, []);
  console.log(project + ' Pages links, examples and draft recovery passed in ' + engine);
} finally {
  await browser?.close();
  server.close();
}
