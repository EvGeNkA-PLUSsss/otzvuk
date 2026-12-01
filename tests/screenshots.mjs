/**
 * Снимает скриншоты для README и проверяет адаптивность.
 * Запуск: node tests/screenshots.mjs (сервер на 127.0.0.1:5211).
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:5211/';
const CHROME = 'C:\\Users\\EvGeN\\AppData\\Local\\ms-playwright\\chromium-1148\\chrome-win\\chrome.exe';
const DOCS = path.join(process.cwd(), 'docs');
fs.mkdirSync(DOCS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, locale: 'ru-RU' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.waitForSelector('body[data-ready="1"]');
await sleep(400);

// --- демо ------------------------------------------------------------------
await page.click('.nav-item[data-tab="demo"]');
await page.waitForTimeout(300);
await page.selectOption('#demo-samples', '6');
await page.click('#demo-run');
await page.waitForFunction(() => document.querySelector('#demo-status')?.textContent?.includes('завершён'), { timeout: 90000 });
await sleep(5200);
await page.screenshot({ path: path.join(DOCS, 'screenshot-demo.png') });

// --- захват -----------------------------------------------------------------
await page.click('.nav-item[data-tab="capture"]');
await page.click('#mic-toggle');
await page.waitForFunction(() => document.querySelector('#mic-toggle')?.classList.contains('is-on'), { timeout: 15000 });
await page.waitForTimeout(700);
await page.evaluate(() => {
  const app = window.__OTZVUK__;
  const preset = app.state.presets.find((p) => p.device?.synthetic) || app.state.presets[0];
  if (preset) app.ctx.actions.setActivePreset(preset.id, { silent: true });
  const sample = preset?.keys?.KeyJ?.samples?.[0];
  if (sample) {
    app.panels.capture.onPress({
      code: 'KeyJ',
      key: 'j',
      descriptor: { v: sample.v, stats: sample.stats },
      stats: sample.stats,
      latencyMs: 47,
      at: Date.now(),
    });
  }
});
await sleep(4800);
await page.screenshot({ path: path.join(DOCS, 'screenshot-capture.png') });

// --- обучение ---------------------------------------------------------------
await page.click('.nav-item[data-tab="training"]');
await page.waitForTimeout(400);
await page.selectOption('#train-preset-select', { index: 0 });
await sleep(800);
const coverage = await page.textContent('#train-coverage-label');
await page.screenshot({ path: path.join(DOCS, 'screenshot-training.png') });

// --- расшифровка ------------------------------------------------------------
await page.click('.nav-item[data-tab="decode"]');
await page.waitForTimeout(300);
await page.evaluate(() => {
  const { state, panels } = window.__OTZVUK__;
  const preset = state.presets.find((p) => p.id === state.activePresetId);
  if (!preset) return;
  for (const code of ['KeyA', 'KeyS', 'KeyD', 'Space', 'KeyF', 'KeyJ', 'Space', 'KeyK', 'KeyL', 'Space', 'KeyA']) {
    const sample = preset.keys[code]?.samples?.[0];
    if (!sample) continue;
    panels.decode.onPress({
      code,
      key: '',
      descriptor: { v: sample.v, stats: sample.stats },
      stats: sample.stats,
      latencyMs: 44,
      at: Date.now(),
    });
  }
});
await sleep(4800);
await page.screenshot({ path: path.join(DOCS, 'screenshot-decode.png') });

// --- пресеты ---------------------------------------------------------------
await page.click('.nav-item[data-tab="presets"]');
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(DOCS, 'screenshot-presets.png') });

// --- мобильный вид ----------------------------------------------------------
const mobile = await context.newPage();
await mobile.setViewportSize({ width: 400, height: 860 });
await mobile.goto(BASE, { waitUntil: 'networkidle' });
await mobile.waitForSelector('body[data-ready="1"]');
await mobile.waitForTimeout(500);
await mobile.screenshot({ path: path.join(DOCS, 'screenshot-mobile.png') });
const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
console.log('мобильный горизонтальный оверфлоу:', overflow, 'px');
await mobile.close();

await browser.close();
console.log('скриншоты сохранены в docs/');
console.log('ошибки:', errors.length ? errors : 'нет');
console.log('покрытие в обучении:', coverage);
