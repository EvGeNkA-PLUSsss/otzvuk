/**
 * Тесты ядра «ОТЗВУКА». Запуск: npm test
 * Без браузера и микрофона: DSP проверяется на синтетическом сигнале.
 */
import assert from 'node:assert/strict';
import { FFT } from '../js/core/fft.js';
import { createFeatureExtractor, DSP_PARAMS, FEATURE_DIMS, hzToMel, melToHz } from '../js/core/features.js';
import { PressAnalyzer, RingBuffer } from '../js/core/analyzer.js';
import {
  classifyDescriptor,
  presetHealth,
  preparePreset,
  universalClassify,
  OnlineClusterer,
} from '../js/core/classifier.js';
import {
  addSample,
  createPreset,
  deserializePreset,
  exportBundle,
  finalizePreset,
  parseImportFile,
  serializePreset,
  validatePreset,
} from '../js/core/preset.js';
import {
  buildKeyboardStream,
  keyProfile,
  renderPress,
  simulateSession,
  synthesizePreset,
  textToCodes,
  mulberry32,
} from '../js/core/synth.js';
import { TRAINABLE_CODES, codeToChar, charToCode } from '../js/core/layouts.js';

const results = [];
let failures = 0;

async function test(name, fn) {
  const start = performance.now();
  try {
    await fn();
    const ms = performance.now() - start;
    results.push({ name, ok: true, ms });
    console.log(`  ok   ${name}  (${ms.toFixed(0)} ms)`);
  } catch (err) {
    failures++;
    results.push({ name, ok: false, error: err });
    console.log(`  FAIL ${name}`);
    console.log('       ' + (err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n       ') : err));
  }
}

function naiveDft(input) {
  const n = input.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let sr = 0;
    let si = 0;
    for (let t = 0; t < n; t++) {
      const a = (-2 * Math.PI * k * t) / n;
      sr += input[t] * Math.cos(a);
      si += input[t] * Math.sin(a);
    }
    re[k] = sr;
    im[k] = si;
  }
  return { re, im };
}

console.log('\nОТЗВУК — тесты ядра\n');

await test('FFT совпадает с наивным ДПФ', () => {
  const n = 256;
  const rng = mulberry32(42);
  const signal = new Float32Array(n);
  for (let i = 0; i < n; i++) signal[i] = rng() * 2 - 1;
  const re = Float32Array.from(signal);
  const im = new Float32Array(n);
  new FFT(n).transform(re, im);
  const ref = naiveDft(signal);
  let maxErr = 0;
  for (let i = 0; i < n; i++) {
    maxErr = Math.max(maxErr, Math.abs(re[i] - ref.re[i]), Math.abs(im[i] - ref.im[i]));
  }
  assert.ok(maxErr < 1e-3, `макс. расхождение ${maxErr}`);
});

await test('Mel-преобразование обратимо, фильтры не пустые', () => {
  for (const hz of [20, 100, 1000, 8000, 20000]) {
    const back = melToHz(hzToMel(hz));
    assert.ok(Math.abs(back - hz) < 1e-6 * Math.max(1, hz), `hz=${hz} -> ${back}`);
  }
  const extractor = createFeatureExtractor(48000);
  assert.equal(extractor.featureDims, FEATURE_DIMS);
  for (const w of extractor.mel.weights) {
    let sum = 0;
    for (const v of w) sum += v;
    assert.ok(sum > 0.5, 'мел-фильтр пустой');
  }
});

await test('Дескриптор: размерность и устойчивость к громкости', () => {
  const extractor = createFeatureExtractor(48000);
  const rng = mulberry32(7);
  const profile = keyProfile('KeyA', 3);
  const length = Math.round((DSP_PARAMS.windowMs * 48000) / 1000);
  const pre = Math.round((DSP_PARAMS.preMs * 48000) / 1000);
  const render = renderPress(profile, 48000, (length / 48000) * 1000, pre, rng, false);
  const loud = new Float32Array(length);
  loud.set(render.subarray(0, length - pre), pre);
  const quiet = Float32Array.from(loud, (x) => x * 0.3);
  const a = extractor.extract(loud);
  const b = extractor.extract(quiet);
  assert.equal(a.v.length, FEATURE_DIMS);
  let diff = 0;
  for (let i = 0; i < FEATURE_DIMS; i++) diff += (a.v[i] - b.v[i]) ** 2;
  diff = Math.sqrt(diff / FEATURE_DIMS);
  assert.ok(diff < 0.25, `дескриптор зависит от громкости: ${diff}`);
  assert.ok(a.stats.peak > b.stats.peak);
});

const DEMO_CODES = [
  ...'qwertyuiop'.split('').map((c) => 'Key' + c.toUpperCase()),
  ...'asdfghjkl'.split('').map((c) => 'Key' + c.toUpperCase()),
  ...'zxcvbnm'.split('').map((c) => 'Key' + c.toUpperCase()),
  'Space',
  'Enter',
  'Backspace',
  'Digit1',
  'Comma',
];

let demoPreset = null;
let demoHealth = null;

await test('Синтетический пресет: обучение и LOO-точность > 80%', () => {
  demoPreset = synthesizePreset({
    codes: DEMO_CODES,
    samplesPerKey: 8,
    seed: 11,
    lowpassHz: 11000,
  });
  assert.equal(Object.keys(demoPreset.keys).length, DEMO_CODES.length);
  demoHealth = presetHealth(demoPreset);
  console.log(
    `       сэмплов: ${demoHealth.totalSamples}, ключей: ${demoHealth.trainedKeys}, ` +
      `LOO: ${(demoHealth.loo.accuracy * 100).toFixed(1)}%, tau=${demoHealth.tau.toFixed(3)}, ` +
      `порог=${demoHealth.threshold.toFixed(3)}`,
  );
  assert.ok(demoHealth.loo, 'LOO не посчитан');
  assert.ok(demoHealth.loo.accuracy > 0.8, `низкая LOO-точность: ${demoHealth.loo.accuracy}`);
});

const PHRASE_TEXT = 'привет как дела у меня всё хорошо а у тебя как настроение сегодня';
const PHRASE_CODES = textToCodes(PHRASE_TEXT, 'ru').codes;

await test('Симуляция сессии: реальный тракт распознаёт > 75% нажатий', () => {
  const res = simulateSession(demoPreset, PHRASE_CODES, {
    seed: 23,
    inputLatencyMs: 38,
    gapMinMs: 110,
    gapMaxMs: 190,
    lowpassHz: 11000,
    noiseAmp: 0.0018,
  });
  console.log(
    `       нажатий: ${res.detected}/${res.total}, точность: ${(res.accuracy * 100).toFixed(1)}%, ` +
      `латентность: вход ${res.meanLatencyMs?.toFixed(0)} мс, средняя ошибка ${res.latencyErrorMean?.toFixed(1)} мс, ` +
      `время ${res.elapsedMs} мс`,
  );
  assert.ok(res.detected >= res.total - 2, `пропущено нажатий: ${res.total - res.detected}`);
  assert.ok(res.accuracy > 0.75, `низкая точность симуляции: ${res.accuracy}`);
  assert.ok(res.latencyErrorMean < 30, `плохое выравнивание: ${res.latencyErrorMean} мс`);
});

await test('Симуляция: большая задержка входа (150 мс) и тихий сигнал', () => {
  const res = simulateSession(demoPreset, PHRASE_CODES.slice(0, 25), {
    seed: 51,
    inputLatencyMs: 150,
    gapMinMs: 140,
    gapMaxMs: 220,
    gain: 0.35,
    noiseAmp: 0.0022,
    lowpassHz: 9000,
  });
  console.log(
    `       точность: ${(res.accuracy * 100).toFixed(1)}%, выученная латентность ${res.learnedLatencyMs?.toFixed(0)} мс, ` +
      `ошибка ${res.latencyErrorMean?.toFixed(1)} мс`,
  );
  assert.ok(res.detected >= res.total - 3, `пропущено нажатий: ${res.total - res.detected}`);
  assert.ok(res.accuracy > 0.6, `низкая точность при большой латентности: ${res.accuracy}`);
});

await test('Симуляция: Bluetooth-задержка 450 мс и широкое окно поиска', () => {
  const res = simulateSession(demoPreset, PHRASE_CODES.slice(0, 22), {
    seed: 77,
    inputLatencyMs: 450,
    gapMinMs: 160,
    gapMaxMs: 240,
    lowpassHz: 10000,
    noiseAmp: 0.0018,
  });
  console.log(
    `       точность: ${(res.accuracy * 100).toFixed(1)}%, выученная латентность ${res.learnedLatencyMs?.toFixed(0)} мс, ` +
      `ошибка ${res.latencyErrorMean?.toFixed(1)} мс`,
  );
  assert.ok(res.detected >= res.total - 3, `пропущено нажатий: ${res.total - res.detected}`);
  assert.ok(res.accuracy > 0.6, `низкая точность при Bluetooth-задержке: ${res.accuracy}`);
  assert.ok(res.latencyErrorMean < 40, `плохое выравнивание: ${res.latencyErrorMean}`);
});

await test('Накопление сэмплов в пресет и пересчёт нормировки', () => {
  const preset = createPreset({ name: 'Тест' });
  const extractor = createFeatureExtractor(48000);
  const rng = mulberry32(5);
  const length = Math.round((DSP_PARAMS.windowMs * 48000) / 1000);
  const pre = Math.round((DSP_PARAMS.preMs * 48000) / 1000);
  for (let i = 0; i < 4; i++) {
    const profile = keyProfile('KeyK', 1);
    const render = renderPress(profile, 48000, (length / 48000) * 1000, pre, rng);
    const buf = new Float32Array(length);
    buf.set(render.subarray(0, length - pre), pre);
    const { v, stats } = extractor.extract(buf);
    const r = addSample(preset, 'KeyK', { v, stats });
    assert.equal(r.count, i + 1);
  }
  finalizePreset(preset);
  assert.equal(preset.metrics.totalSamples, 4);
  assert.equal(preset.metrics.trainedKeys, 1);
  assert.equal(preset.norm.mean.length, FEATURE_DIMS);
  assert.ok(preset.norm.std.every((s) => s > 0));
});

await test('Экспорт/импорт пресета: предсказания не меняются', () => {
  const exported = serializePreset(demoPreset);
  const json = JSON.stringify(exported);
  const restored = deserializePreset(JSON.parse(json));
  assert.equal(Object.keys(restored.keys).length, Object.keys(demoPreset.keys).length);
  const extractor = createFeatureExtractor(48000);
  const rng = mulberry32(99);
  const length = Math.round((DSP_PARAMS.windowMs * 48000) / 1000);
  const pre = Math.round((DSP_PARAMS.preMs * 48000) / 1000);
  const profile = keyProfile('KeyD', 11);
  const render = renderPress(profile, 48000, (length / 48000) * 1000, pre, rng);
  const buf = new Float32Array(length);
  buf.set(render.subarray(0, length - pre), pre);
  const { v, stats } = extractor.extract(buf);
  const before = classifyDescriptor({ v, stats }, demoPreset);
  const after = classifyDescriptor({ v, stats }, restored);
  assert.equal(before.best.code, after.best.code);
  assert.ok(Math.abs(before.confidence - after.confidence) < 0.05);

  const bundle = exportBundle([demoPreset, demoPreset]);
  const parsed = parseImportFile(JSON.parse(JSON.stringify(bundle)));
  assert.equal(parsed.presets.length, 2);
  assert.equal(parsed.presets[0].id === parsed.presets[1].id, false, 'идентификаторы должны различаться');
});

await test('Валидация отбраковывает битые пресеты', () => {
  assert.equal(validatePreset({}).ok, false);
  assert.equal(validatePreset({ format: 'otzvuk.preset', name: 'x', keys: { KeyA: { samples: [{ v: [1, 2] }] } } }).ok, false);
  assert.equal(validatePreset(serializePreset(demoPreset)).ok, true);
  const broken = serializePreset(demoPreset);
  broken.dsp.frameSize = 1024;
  assert.equal(validatePreset(broken).ok, false);
  assert.throws(() => deserializePreset({ format: 'nope', name: 'x', keys: {} }));
});

await test('Универсальный режим определяет тип клавиши на синтетике', () => {
  const extractor = createFeatureExtractor(48000);
  const length = Math.round((DSP_PARAMS.windowMs * 48000) / 1000);
  const pre = Math.round((DSP_PARAMS.preMs * 48000) / 1000);
  const rng = mulberry32(123);
  const truth = { Space: 'space', Enter: 'enter', Backspace: 'backspace', ShiftLeft: 'modifier', KeyF: 'letter', KeyJ: 'letter' };
  let correct = 0;
  let total = 0;
  for (const [code, expected] of Object.entries(truth)) {
    for (let i = 0; i < 5; i++) {
      const profile = keyProfile(code, 2);
      const render = renderPress(profile, 48000, (length / 48000) * 1000, pre, rng);
      const buf = new Float32Array(length);
      buf.set(render.subarray(0, length - pre), pre);
      const { v, stats } = extractor.extract(buf);
      const res = universalClassify({ v, stats });
      if (res.best.code === expected) correct++;
      total++;
    }
  }
  const acc = correct / total;
  console.log(`       точность классов: ${(acc * 100).toFixed(1)}%`);
  assert.ok(acc > 0.7, `эвристика классов слабая: ${acc}`);
});

await test('Кластеризация: одинаковые клавиши в одном кластере', () => {
  const extractor = createFeatureExtractor(48000);
  const length = Math.round((DSP_PARAMS.windowMs * 48000) / 1000);
  const pre = Math.round((DSP_PARAMS.preMs * 48000) / 1000);
  const rng = mulberry32(321);
  const clusterer = new OnlineClusterer();
  const ids = { KeyA: new Set(), KeyK: new Set() };
  for (let i = 0; i < 6; i++) {
    for (const code of ['KeyA', 'KeyK']) {
      const profile = keyProfile(code, 4);
      const render = renderPress(profile, 48000, (length / 48000) * 1000, pre, rng);
      const buf = new Float32Array(length);
      buf.set(render.subarray(0, length - pre), pre);
      const { v } = extractor.extract(buf);
      ids[code].add(clusterer.add(v).id);
    }
  }
  const a = [...ids.KeyA];
  const k = [...ids.KeyK];
  const overlap = a.filter((x) => k.includes(x));
  console.log(`       KeyA: ${a.join(',')} | KeyK: ${k.join(',')}`);
  assert.ok(a.length <= 2 && k.length <= 2, 'слишком много кластеров на клавишу');
  assert.equal(overlap.length, 0, 'разные клавиши попали в общий кластер');
});

await test('Анализатор: тишина не даёт ложных нажатий', () => {
  const analyzer = new PressAnalyzer(48000);
  const rng = mulberry32(9);
  const silence = new Float32Array(48000);
  for (let i = 0; i < silence.length; i++) silence[i] = (rng() - 0.5) * 0.0008;
  for (let i = 0; i < silence.length; i += 1024) analyzer.push(silence.subarray(i, i + 1024));
  const cap = analyzer.capture(24000, { searchFromMs: -60, searchToMs: 300 });
  assert.equal(cap.ok, false);
  assert.equal(cap.reason, 'silent');
});

await test('Кольцевой буфер читает и затирает корректно', () => {
  const rb = new RingBuffer(1024);
  const rng = mulberry32(77);
  const all = new Float32Array(3000);
  for (let i = 0; i < all.length; i++) all[i] = rng();
  for (let i = 0; i < all.length; i += 100) rb.push(all.subarray(i, i + 100));
  assert.equal(rb.end, 3000);
  const back = rb.read(2000, 500);
  assert.ok(back);
  for (let i = 0; i < 500; i++) assert.ok(Math.abs(back[i] - all[2000 + i]) < 1e-6);
  assert.equal(rb.read(1000, 500), null, 'старые данные должны быть недоступны');
});

await test('Раскладка: коды и символы согласованы', () => {
  assert.equal(charToCode('ф', 'ru'), 'KeyA');
  assert.equal(charToCode('a', 'ru'), 'KeyA');
  assert.equal(codeToChar('KeyA', 'ru'), 'ф');
  assert.equal(codeToChar('KeyA', 'en'), 'a');
  assert.equal(codeToChar('Digit3', 'ru', true), '№');
  assert.equal(codeToChar('Slash', 'ru', true), ',');
  assert.equal(codeToChar('Space', 'ru'), ' ');
  assert.ok(TRAINABLE_CODES.length > 40, 'мало обучаемых клавиш');
});

await test('Пресс-тест классификации (скорость)', () => {
  const extractor = createFeatureExtractor(48000);
  const rng = mulberry32(4);
  const length = Math.round((DSP_PARAMS.windowMs * 48000) / 1000);
  const pre = Math.round((DSP_PARAMS.preMs * 48000) / 1000);
  const t0 = performance.now();
  const n = 120;
  for (let i = 0; i < n; i++) {
    const profile = keyProfile('KeyG', 11);
    const render = renderPress(profile, 48000, (length / 48000) * 1000, pre, rng);
    const buf = new Float32Array(length);
    buf.set(render.subarray(0, length - pre), pre);
    const { v, stats } = extractor.extract(buf);
    classifyDescriptor({ v, stats }, demoPreset);
  }
  const ms = performance.now() - t0;
  console.log(`       ${n} распознаваний за ${ms.toFixed(0)} мс (${(ms / n).toFixed(2)} мс/шт)`);
  assert.ok(ms / n < 5, 'классификация слишком медленная');
});

console.log('\n' + '-'.repeat(60));
if (failures) {
  console.log(`ПРОВАЛЕНО: ${failures} из ${results.length}`);
  process.exitCode = 1;
} else {
  console.log(`Все тесты пройдены: ${results.length}`);
}
console.log('');
