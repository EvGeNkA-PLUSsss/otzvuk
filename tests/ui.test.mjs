/**
 * UI-проверка «ОТЗВУКА» в Chromium через Playwright.
 * Запуск: node tests/ui.test.mjs   (сервер должен быть на 127.0.0.1:5211)
 * Скриншоты складываются в tests/screenshots/.
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.OTZVUK_URL || 'http://127.0.0.1:5211/';
const CHROME = 'C:\\Users\\EvGeN\\AppData\\Local\\ms-playwright\\chromium-1148\\chrome-win\\chrome.exe';
const SHOTS = path.join(process.cwd(), 'tests', 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

const problems = [];
let step = 0;

function log(name, ok, extra = '') {
  step++;
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${String(step).padStart(2, '0')}. ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) problems.push(name + (extra ? ': ' + extra : ''));
}

async function main() {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--no-sandbox',
    ],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
    deviceScaleFactor: 1,
    acceptDownloads: true,
    locale: 'ru-RU',
  });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const shot = async (name, fullPage = false) => {
    await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage });
  };

  // --- загрузка -------------------------------------------------------------
  const response = await page.goto(BASE, { waitUntil: 'networkidle' });
  log('страница открыта', response && response.status() === 200, `http ${response && response.status()}`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 15000 });
  log('приложение инициализировалось', true);
  await shot('01-capture');

  // Проверка панелей и навигации
  for (const tab of ['training', 'decode', 'presets', 'demo', 'help', 'capture']) {
    await page.click(`.nav-item[data-tab="${tab}"]`);
    await page.waitForTimeout(150);
    const visible = await page.isVisible(`.panel[data-panel="${tab}"]`);
    log(`вкладка «${tab}» открывается`, visible);
  }

  // --- демо-пайплайн --------------------------------------------------------
  await page.click('.nav-item[data-tab="demo"]');
  await page.waitForTimeout(200);
  await page.selectOption('#demo-samples', '4');
  await page.selectOption('#demo-phrase', { index: 0 });
  await page.click('#demo-run');
  await page.waitForFunction(
    () => document.querySelector('#demo-status')?.textContent?.includes('завершён') ?? false,
    { timeout: 90000 },
  );
  const metricsText = await page.textContent('#demo-metrics');
  const hasAccuracy = /Точность/.test(metricsText) && /%/.test(metricsText);
  const accuracyMatch = metricsText.match(/(\d+)\s*%/) || metricsText.match(/(\d+)%/);
  log('демо-тест выполняется и даёт метрики', hasAccuracy, accuracyMatch ? accuracyMatch[0] : '');
  const transcriptText = await page.textContent('#demo-transcript');
  log('распознавание показывает расшифровку', transcriptText.length > 20);
  log('есть таблица нажатий', (await page.$$('#demo-table tbody tr')).length > 5);
  await page.waitForTimeout(400);
  await shot('02-demo', true);

  // --- пресеты и экспорт ----------------------------------------------------
  await page.click('.nav-item[data-tab="presets"]');
  await page.waitForTimeout(250);
  const cardCount = (await page.$$('#presets-grid .preset-card')).length;
  log('демо-пресет появился в списке', cardCount >= 1, `${cardCount} карт.`);
  await shot('03-presets');

  const downloadPromise = page.waitForEvent('download', { timeout: 15000 });
  await page.click('#presets-grid .preset-card [data-action="export"]');
  const download = await downloadPromise;
  const exportedPath = path.join(SHOTS, 'exported-preset.json');
  await download.saveAs(exportedPath);
  const exported = JSON.parse(fs.readFileSync(exportedPath, 'utf8'));
  log('экспорт пресета даёт валидный JSON', exported.format === 'otzvuk.preset' && Object.keys(exported.keys).length > 10);

  // --- импорт ----------------------------------------------------------------
  const beforeImport = (await page.$$('#presets-grid .preset-card')).length;
  const fileChooserPromise = page.waitForEvent('filechooser', { timeout: 10000 });
  await page.click('#presets-import');
  const chooser = await fileChooserPromise;
  await chooser.setFiles(exportedPath);
  await page.waitForTimeout(700);
  const afterImport = (await page.$$('#presets-grid .preset-card')).length;
  log('импорт пресета добавляет карточку', afterImport === beforeImport + 1, `${beforeImport} → ${afterImport}`);

  // --- сохранение после перезагрузки ---------------------------------------
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('body[data-ready="1"]', { timeout: 15000 });
  await page.click('.nav-item[data-tab="presets"]');
  await page.waitForTimeout(300);
  const afterReload = (await page.$$('#presets-grid .preset-card')).length;
  log('пресеты сохраняются между сессиями', afterReload === afterImport, `${afterReload} карт.`);

  // --- микрофон (fake device) ----------------------------------------------
  await page.click('#mic-toggle');
  try {
    await page.waitForFunction(
      () => document.querySelector('#mic-toggle')?.classList.contains('is-on'),
      { timeout: 15000 },
    );
    log('микрофон включается (fake device)', true);
    await page.waitForTimeout(900);
    await page.click('.nav-item[data-tab="capture"]');
    await page.waitForTimeout(400);
    log('оверлей «включите микрофон» скрыт', !(await page.isVisible('#scope-overlay')));
    const diag = await page.evaluate(() => ({
      queued: document.querySelector('#diag-queued')?.textContent,
      captured: document.querySelector('#diag-captured')?.textContent,
      latency: document.querySelector('#diag-latency')?.textContent,
      device: document.querySelector('#diag-device')?.textContent,
    }));
    log('диагностика захвата отображается', diag.queued != null && diag.captured != null && diag.device?.length > 0, diag.device);
    await page.evaluate(() => {
      const input = document.querySelector('#capture-sensitivity');
      input.value = '2';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const sens = await page.evaluate(() => window.__OTZVUK__.state.settings.sensitivity);
    log('чувствительность меняется', Math.abs(sens - 2) < 0.001, String(sens));
    await page.click('#capture-calibrate');
    await page.waitForTimeout(300);
    log('калибровка задержки сбрасывается без ошибок', pageErrors.length === 0);
    await shot('04-capture-live');
    // нажмём клавиши — проверим, что интерфейс не падает
    for (const key of ['KeyA', 'KeyS', 'KeyD', 'Space']) {
      await page.keyboard.press(key);
      await page.waitForTimeout(160);
    }
    log('нажатия не вызывают ошибок интерфейса', pageErrors.length === 0, pageErrors.join('; '));
  } catch (err) {
    log('микрофон включается (fake device)', false, err.message.split('\n')[0]);
  }

  // --- универсальный режим расшифровки -------------------------------------
  await page.click('.nav-item[data-tab="decode"]');
  await page.waitForTimeout(200);
  await page.click('#decode-mode [data-mode="universal"]');
  await page.waitForTimeout(250);
  for (const key of ['KeyJ', 'KeyK', 'Space', 'KeyL']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(150);
  }
  const tapeText = await page.textContent('#decode-tape');
  log('универсальный режим работает без обучения', tapeText.length > 0);

  // --- расшифровка по пресету: детерминированная подача дескрипторов --------
  await page.evaluate(() => {
    const app = window.__OTZVUK__;
    const preset = app.state.presets.find((p) => p.device?.synthetic) || app.state.presets[0];
    if (preset) app.ctx.actions.setActivePreset(preset.id, { silent: true });
  });
  await page.click('#decode-mode [data-mode="preset"]');
  await page.waitForTimeout(300);
  const injected = await page.evaluate(() => {
    const { state, panels } = window.__OTZVUK__;
    const preset = state.presets.find((p) => p.id === state.activePresetId);
    if (!preset) return { pushed: 0, text: '', entries: 0, feed: 0 };
    const codes = ['KeyA', 'KeyS', 'KeyD', 'Space', 'KeyF', 'KeyJ'];
    let pushed = 0;
    for (const code of codes) {
      const sample = preset.keys[code]?.samples?.[0];
      if (!sample) continue;
      panels.decode.onPress({
        code,
        key: '',
        descriptor: { v: sample.v, stats: sample.stats },
        stats: sample.stats,
        latencyMs: 42,
        at: Date.now(),
      });
      pushed++;
    }
    return {
      pushed,
      text: state.decode.text,
      entries: state.decode.entries.length,
      feed: document.querySelectorAll('#decode-feed .decode-item').length,
      lowConf: state.decode.unknown,
    };
  });
  log(
    'расшифровка по пресету собирает текст',
    injected.pushed >= 5 && injected.entries === injected.pushed && injected.text.length > 0,
    `«${injected.text}» · ошибок ${injected.lowConf}`,
  );
  await shot('05-decode');

  // --- захват: детерминированное нажатие ------------------------------------
  await page.click('.nav-item[data-tab="capture"]');
  await page.waitForTimeout(200);
  const capture = await page.evaluate(() => {
    const { state, panels } = window.__OTZVUK__;
    const preset = state.presets.find((p) => p.id === state.activePresetId);
    if (!preset) return { stamp: '', feed: 0 };
    const sample = preset.keys.KeyJ?.samples?.[0];
    if (sample) {
      panels.capture.onPress({
        code: 'KeyJ',
        key: 'j',
        descriptor: { v: sample.v, stats: sample.stats },
        stats: sample.stats,
        latencyMs: 55,
        at: Date.now(),
      });
    }
    return {
      stamp: document.querySelector('#stamp-char')?.textContent || '',
      label: document.querySelector('#stamp-label')?.textContent || '',
      feed: document.querySelectorAll('#capture-feed .feed-item').length,
    };
  });
  log('захват показывает последнее нажатие', capture.feed > 0 && capture.stamp.length > 0, `${capture.stamp} · ${capture.label}`);
  await shot('04-capture-live');

  // --- обучение: детерминированное добавление ------------------------------
  await page.click('.nav-item[data-tab="training"]');
  await page.waitForTimeout(250);
  await page.selectOption('#train-preset-select', { index: 0 });
  await page.waitForTimeout(300);
  const beforeCount = await page.evaluate(() => {
    const { state } = window.__OTZVUK__;
    const preset = state.presets.find((p) => p.id === state.activePresetId);
    return preset ? Object.values(preset.keys).reduce((a, k) => a + k.samples.length, 0) : 0;
  });
  await page.evaluate(() => {
    const { state, panels } = window.__OTZVUK__;
    const preset = state.presets.find((p) => p.id === state.activePresetId);
    const sample = preset.keys.KeyA?.samples?.[0];
    if (sample) {
      panels.training.onPress({
        code: 'KeyA',
        key: 'a',
        descriptor: { v: sample.v, stats: sample.stats },
        stats: sample.stats,
        latencyMs: 48,
        at: Date.now(),
      });
    }
  });
  const afterCount = await page.evaluate(() => {
    const { state } = window.__OTZVUK__;
    const preset = state.presets.find((p) => p.id === state.activePresetId);
    return preset ? Object.values(preset.keys).reduce((a, k) => a + k.samples.length, 0) : 0;
  });
  log('обучение добавляет образцы', afterCount === beforeCount + 1, `${beforeCount} → ${afterCount}`);
  for (const key of ['KeyA', 'KeyS']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(150);
  }
  await shot('06-training', true);

  // --- справка и настройки --------------------------------------------------
  await page.click('.nav-item[data-tab="help"]');
  await page.waitForTimeout(150);
  await page.click('#settings-btn');
  await page.waitForTimeout(250);
  const modalVisible = await page.isVisible('#modal');
  log('модалка настроек открывается', modalVisible);
  const micSelectOptions = await page.$$eval('#modal select', (sels) => (sels[0] ? sels[0].options.length : 0));
  log('в настройках есть выбор микрофона', micSelectOptions >= 1, `${micSelectOptions} вариантов`);
  await page.click('#modal .modal-actions .btn:not(.btn--primary)');
  await page.waitForTimeout(200);
  await shot('07-help');

  // --- ошибки ---------------------------------------------------------------
  const meaningfulErrors = consoleErrors.filter((e) => !/favicon|net::ERR|AudioContext/i.test(e));
  log('нет ошибок в консоли', meaningfulErrors.length === 0, meaningfulErrors.slice(0, 3).join(' | '));
  log('нет необработанных исключений', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

  await browser.close();

  console.log('\n' + '-'.repeat(60));
  if (problems.length) {
    console.log('ПРОБЛЕМЫ:');
    for (const p of problems) console.log('  - ' + p);
    process.exitCode = 1;
  } else {
    console.log('UI-проверка пройдена');
  }
  console.log('Скриншоты: ' + SHOTS);
}

main().catch((err) => {
  console.error('\nUI-ТЕСТ УПАЛ:', err);
  process.exitCode = 1;
});
