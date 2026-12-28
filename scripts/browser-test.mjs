import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright-core';

const engine = process.env.BROWSER_ENGINE ?? 'chromium';
const browserType = { chromium, firefox, webkit }[engine];
if (!browserType) throw new Error('Set BROWSER_ENGINE to chromium, firefox or webkit');
const launchOptions = engine === 'chromium'
  ? { executablePath: process.env.CHROME_BIN, args: ['--no-proxy-server'] }
  : {};

const browser = await browserType.launch(launchOptions);
try {
  const page = await browser.newPage({ viewport: { width: 1380, height: 860 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.setDefaultTimeout(15000);
  const source = page.locator('#input');
  const stats = page.locator('#stats');
  const text = (selector, part) => page.locator(selector).filter({ hasText: part }).first().waitFor();
  const frame = () => text('#stats', 'ms/frame');
  const enter = async (program) => {
    await source.fill(program);
    await source.press('Control+Enter');
  };
  const download = async (selector, filename) => {
    const pending = page.waitForEvent('download');
    await page.click(selector);
    const file = await pending;
    assert.equal(file.suggestedFilename(), filename);
    return readFile(await file.path());
  };

  await page.goto(new URL('../dist/flint.html', import.meta.url).href);
  await frame();
  await page.waitForFunction(() => document.querySelector('#screen').getContext('2d').getImageData(40, 40, 1, 1).data[3] === 255);
  if (process.env.CAPTURE_DOCS) {
    await page.click('[data-tab="wat"]');
    await page.screenshot({ path: 'docs/playground.png' });
    await page.click('[data-tab="console"]');
  }
  await page.click('#pause-btn');
  await text('#stats', 'paused');
  await page.click('#restart-btn');
  await frame();
  await page.click('#reference-link');
  await page.locator('dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog').waitFor({ state: 'hidden' });

  for (const file of await page.locator('#example-picker option').evaluateAll((items) => items.map((item) => item.value).filter(Boolean))) {
    await page.selectOption('#example-picker', file);
    await page.click('#restart-btn');
    await frame();
    assert.equal(await page.locator('#problem-count').textContent(), '');
  }
  await source.fill('let broken = ;');
  await text('#stats', 'last good version');
  await page.waitForTimeout(160);
  assert.match(await stats.textContent(), /1 error/);
  assert.ok(await page.isDisabled('#download-btn'));
  await page.click('[data-tab="problems"]');
  await page.click('.problem');
  assert.equal(await source.evaluate((node) => node.selectionStart), 13);
  await page.click('[data-tab="console"]');

  await enter('print(42);');
  await text('#console-out', '42');
  assert.equal(await page.locator('#console-out').innerText(), '42');
  assert.ok(await page.isDisabled('#pause-btn'));
  await enter('screen(4, 4); clear(rgb(1, 0, 0));');
  await page.waitForFunction(() => !document.querySelector('#png-btn').disabled);
  assert.deepEqual(await page.locator('#screen').evaluate((el) => Array.from(el.getContext('2d').getImageData(0, 0, 1, 1).data)), [255, 0, 0, 255]);
  assert.ok(WebAssembly.validate(await download('#download-btn', 'sketch.wasm')));
  assert.equal((await download('#png-btn', 'sketch.png')).subarray(1, 4).toString(), 'PNG');
  assert.equal((await download('#source-btn', 'sketch.flint')).toString(), await source.inputValue());
  await enter('fn frame() {\n let zero = 0;\n print("before");\n print(1 / zero);\n}');
  await text('#console-out', 'integer division by zero');
  assert.match(await stats.textContent(), /line 4, in frame/);
  assert.match(await page.locator('#console-out').innerText(), /^before\nruntime error/);
  await enter('while true {}');
  await text('#stats', 'No response');
  await enter('print("restored");');
  await text('#console-out', 'restored');
  await page.selectOption('#example-picker', 'boids.flint');
  await frame();
  await page.selectOption('#example-picker', '');
  await page.reload();
  await text('#console-out', 'restored');
  await page.setViewportSize({ width: 375, height: 740 });
  await page.selectOption('#example-picker', 'mandelbrot.flint');
  await frame();
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth && document.querySelector('#input').clientHeight > 100));
  if (process.env.CAPTURE_DOCS) await page.screenshot({ path: process.env.CAPTURE_DOCS + '/flint-mobile.png' });
  assert.deepEqual(errors, []);
  console.log('Flint browser checks passed in', engine);
} finally {
  await browser.close();
}
