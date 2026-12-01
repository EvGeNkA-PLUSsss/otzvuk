/**
 * Синтетическая клавиатура и офлайн-симуляция всего тракта.
 *
 * Зачем: проверить DSP, выравнивание по атаке и классификатор без живого
 * микрофона и без реальной клавиатуры. Демо-режим в интерфейсе гоняет тот же
 * конвейер (кольцевой буфер → детект атаки → дескриптор → kNN), что и микрофон.
 */
import { PressAnalyzer } from './analyzer.js';
import { DSP_PARAMS, createFeatureExtractor } from './features.js';
import { addSample, createPreset, finalizePreset } from './preset.js';
import { classifyDescriptor } from './classifier.js';
import { TRAINABLE_CODES } from './layouts.js';

export { textToCodes } from './layouts.js';

export function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng) {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Акустический «портрет» клавиши: резонансы, клик, амплитуда. */
export function keyProfile(code, seed = 1) {
  const rng = mulberry32(hashString(code) ^ (seed * 0x9e3779b9));
  const isModifier = /Shift|Control|Alt|Meta|CapsLock/.test(code);
  if (code === 'Space') {
    return {
      resonances: [
        [110 + rng() * 30, 1.0, 0.16],
        [260 + rng() * 60, 0.6, 0.12],
        [640 + rng() * 120, 0.18, 0.06],
      ],
      click: { freq: 1500 + rng() * 600, decay: 0.004, amp: 0.12 },
      decay: 0.085 + rng() * 0.03,
      amp: 0.6 + rng() * 0.12,
    };
  }
  if (code === 'Enter') {
    return {
      resonances: [
        [185 + rng() * 40, 1.0, 0.13],
        [430 + rng() * 80, 0.55, 0.09],
        [980 + rng() * 200, 0.2, 0.05],
      ],
      click: { freq: 2100 + rng() * 800, decay: 0.005, amp: 0.16 },
      decay: 0.062 + rng() * 0.02,
      amp: 0.52 + rng() * 0.08,
    };
  }
  if (code === 'Backspace') {
    return {
      resonances: [
        [270 + rng() * 60, 1.0, 0.1],
        [620 + rng() * 120, 0.5, 0.06],
        [1500 + rng() * 300, 0.22, 0.04],
      ],
      click: { freq: 2600 + rng() * 900, decay: 0.004, amp: 0.18 },
      decay: 0.045 + rng() * 0.018,
      amp: 0.44 + rng() * 0.08,
    };
  }
  if (isModifier) {
    return {
      resonances: [
        [700 + rng() * 200, 1.0, 0.04],
        [1600 + rng() * 400, 0.4, 0.03],
      ],
      click: { freq: 3500 + rng() * 1000, decay: 0.003, amp: 0.1 },
      decay: 0.02 + rng() * 0.008,
      amp: 0.13 + rng() * 0.04,
    };
  }
  const base = 460 + rng() * 640;
  return {
    resonances: [
      [base, 1.0, 0.05 + rng() * 0.02],
      [base * (1.9 + rng() * 0.5), 0.55, 0.03 + rng() * 0.015],
      [base * (3.1 + rng() * 0.9), 0.28, 0.02 + rng() * 0.01],
    ],
    click: { freq: 3200 + rng() * 2200, decay: 0.0025 + rng() * 0.0015, amp: 0.24 + rng() * 0.12 },
    decay: 0.024 + rng() * 0.02,
    amp: 0.22 + rng() * 0.1,
  };
}

/**
 * Отрисовать один щелчок. Атака начинается с `offset` сэмпла.
 * @returns {Float32Array}
 */
export function renderPress(profile, sampleRate, durationMs, offset, rng, jitter = true) {
  const length = Math.round((durationMs * sampleRate) / 1000);
  const out = new Float32Array(length);
  const freqScale = jitter ? 1 + (rng() - 0.5) * 0.035 : 1;
  const gain = (jitter ? 1 + (rng() - 0.5) * 0.18 : 1) * profile.amp;
  const attack = 0.0013 + rng() * 0.0008;
  const phases = profile.resonances.map(() => rng() * Math.PI * 2);
  const decayScale = jitter ? 1 + (rng() - 0.5) * 0.2 : 1;
  const decay = profile.decay * decayScale;
  const clickDecay = profile.click.decay * (jitter ? 1 + (rng() - 0.5) * 0.4 : 1);
  const clickPhase = rng() * Math.PI * 2;

  for (let i = offset; i < length; i++) {
    const t = (i - offset) / sampleRate;
    if (t < 0) continue;
    const envelope = (1 - Math.exp(-t / attack)) * Math.exp(-t / decay);
    let s = 0;
    for (let r = 0; r < profile.resonances.length; r++) {
      const [f, a, d] = profile.resonances[r];
      s += a * Math.exp(-t / d) * Math.sin(2 * Math.PI * f * freqScale * t + phases[r]);
    }
    let value = s * envelope * gain;
    const clickEnv = Math.exp(-t / clickDecay);
    const click = profile.click.amp * clickEnv * Math.sin(2 * Math.PI * profile.click.freq * t + clickPhase);
    const noise = 0.55 * gaussian(rng) * clickEnv;
    value += (click + noise) * gain * 0.8;
    out[i] += value;
  }
  return out;
}

/** Простой однополюсный фильтр — имитация окраски микрофона. */
function lowpass(signal, sampleRate, cutoffHz) {
  const dt = 1 / sampleRate;
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const alpha = dt / (rc + dt);
  let prev = 0;
  for (let i = 0; i < signal.length; i++) {
    prev += alpha * (signal[i] - prev);
    signal[i] = prev;
  }
  return signal;
}

/**
 * Сгенерировать поток клавиатуры с событиями keydown.
 * @returns {{audio:Float32Array, presses:Array, sampleRate:number, inputLatencyMs:number}}
 */
export function buildKeyboardStream(codes, options = {}) {
  const sampleRate = options.sampleRate || DSP_PARAMS.sampleRate;
  const seed = options.seed ?? 1;
  const rng = mulberry32(hashString('stream') ^ (seed * 2654435761));
  const preRollMs = options.preRollMs ?? 380;
  const tailMs = options.tailMs ?? 420;
  const inputLatencyMs = options.inputLatencyMs ?? 35 + rng() * 45;
  const jitterMs = options.jitterMs ?? 1.6;
  const gapMin = options.gapMinMs ?? 95;
  const gapMax = options.gapMaxMs ?? 185;
  const profileSeed = options.profileSeed ?? 1;
  const profiles = new Map();
  const getProfile = (code) => {
    if (!profiles.has(code)) profiles.set(code, keyProfile(code, profileSeed));
    return profiles.get(code);
  };

  const layout = options.layout || 'ru';
  const events = [];
  let cursor = Math.round((preRollMs * sampleRate) / 1000);
  const chunks = [];
  let totalSamples = 0;

  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    const profile = getProfile(code);
    const spacing = Math.round(((gapMin + rng() * (gapMax - gapMin)) * sampleRate) / 1000);
    if (rng() < 0.08) cursor += Math.round((0.2 + rng() * 0.35) * sampleRate);
    cursor += spacing;
    const pressLength = Math.round((0.22 * sampleRate));
    const press = renderPress(profile, sampleRate, 220, 0, mulberry32(hashString(code) ^ Math.floor(rng() * 1e9)));
    const onset = cursor;
    chunks.push({ onset, audio: press });
    totalSamples = Math.max(totalSamples, onset + press.length);
    const eventIndex = onset - (inputLatencyMs * sampleRate) / 1000 + ((rng() - 0.5) * 2 * jitterMs * sampleRate) / 1000;
    events.push({
      code,
      char: null,
      eventIndex,
      onsetIndex: onset,
      latencyMs: inputLatencyMs,
      shift: false,
      layout,
    });
    cursor += Math.round((0.06 * sampleRate));
  }

  const tail = Math.round((tailMs * sampleRate) / 1000);
  totalSamples += tail;
  const audio = new Float32Array(totalSamples);
  // фоновый шум комнаты
  const noiseAmp = options.noiseAmp ?? 0.0016;
  for (let i = 0; i < audio.length; i++) audio[i] = gaussian(rng) * noiseAmp;
  // лёгкий гул
  const humAmp = options.humAmp ?? 0.0006;
  for (let i = 0; i < audio.length; i++) audio[i] += humAmp * Math.sin((2 * Math.PI * 50 * i) / sampleRate);
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.audio.length; i++) {
      const idx = chunk.onset + i;
      if (idx < audio.length) audio[idx] += chunk.audio[i];
    }
  }
  const gain = options.gain ?? 1;
  if (gain !== 1) for (let i = 0; i < audio.length; i++) audio[i] *= gain;
  if (options.lowpassHz) lowpass(audio, sampleRate, options.lowpassHz);
  return { audio, presses: events, sampleRate, inputLatencyMs };
}

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Прогнать поток через реальный анализатор и классификатор.
 * Латентность выравнивания «выучивается» так же, как в приложении.
 */
export function simulateSession(preset, codes, options = {}) {
  const stream = buildKeyboardStream(codes, options);
  const analyzer = new PressAnalyzer(stream.sampleRate);
  const CHUNK = 1024;
  const results = [];
  const latencies = [];
  let inputLatencyUsed = null;
  const startedAt = Date.now();
  const pending = stream.presses.map((p, order) => ({ ...p, order, done: false }));
  let lastPair = null;

  const attempt = (press, force = false) => {
    const eventIndex = press.eventIndex;
    // После первой пары «событие → атака» ищем в узком окне вокруг
    // измеренной задержки: это отсекает звук предыдущего нажатия.
    const learned = lastPair ? ((lastPair.onsetIndex - lastPair.eventIndex) / stream.sampleRate) * 1000 : null;
    let opts = learned == null
      ? { searchFromMs: -50, searchToMs: 1100 }
      : { searchFromMs: learned - 60, searchToMs: learned + 95 };
    let cap = analyzer.capture(eventIndex, opts);
    if (!cap.ok && cap.reason === 'pending' && !force) return;
    if (!cap.ok && learned != null && cap.reason !== 'pending') {
      cap = analyzer.capture(eventIndex, {
        searchFromMs: learned - 170,
        searchToMs: learned + 220,
      });
    }
    if (!cap.ok && cap.reason === 'pending' && !force) return;    press.done = true;
    const record = {
      code: press.code,
      order: press.order,
      ok: cap.ok,
      reason: cap.ok ? null : cap.reason,
      latencyMs: cap.ok ? cap.latencyMs : null,
      predicted: null,
      confidence: 0,
      unknown: true,
      top: [],
      stats: cap.ok ? cap.descriptor.stats : null,
      inputLatencyMs: press.latencyMs,
    };
    if (cap.ok) {
      lastPair = {
        eventIndex,
        onsetIndex: eventIndex + (cap.latencyMs * stream.sampleRate) / 1000,
      };
      if (latencies.length < 80 && cap.latencyMs > -60 && cap.latencyMs < 1150) latencies.push(cap.latencyMs);
      inputLatencyUsed = median(latencies);
      const cls = preset ? classifyDescriptor(cap.descriptor, preset) : null;
      if (cls && cls.best) {
        record.predicted = cls.best.code;
        record.confidence = cls.confidence;
        record.unknown = cls.unknown;
        record.top = cls.top;
      }
    }
    results.push(record);
  };

  for (let pos = 0; pos < stream.audio.length; pos += CHUNK) {
    analyzer.push(stream.audio.subarray(pos, Math.min(pos + CHUNK, stream.audio.length)));
    const available = analyzer.available;
    for (const press of pending) {
      if (press.done) continue;
      const need = press.eventIndex + ((320 + 150) * stream.sampleRate) / 1000;
      if (available < need) continue;
      attempt(press);
    }
  }
  for (const press of pending) if (!press.done) attempt(press, true);
  results.sort((a, b) => a.order - b.order);

  const decoded = results.filter((r) => r.ok);
  const correct = decoded.filter((r) => r.predicted === r.code).length;
  const latErr = decoded
    .filter((r) => r.latencyMs != null)
    .map((r) => Math.abs(r.latencyMs - r.inputLatencyMs));
  const confusion = new Map();
  for (const r of decoded) {
    if (!r.predicted) continue;
    const key = `${r.code}→${r.predicted}`;
    confusion.set(key, (confusion.get(key) || 0) + 1);
  }
  return {
    results,
    accuracy: decoded.length ? correct / decoded.length : 0,
    detected: decoded.length,
    total: codes.length,
    meanLatencyMs: inputLatencyUsed,
    learnedLatencyMs: latencies.length ? median(latencies) : null,
    latencyErrorMean: latErr.length ? latErr.reduce((a, b) => a + b, 0) / latErr.length : null,
    confusion,
    sampleRate: stream.sampleRate,
    durationMs: (stream.audio.length / stream.sampleRate) * 1000,
    elapsedMs: Date.now() - startedAt,
    stream,
  };
}

/**
 * Собрать «демо-пресет» из синтетических нажатий (без кольцевого буфера —
 * сразу считаем дескрипторы). Полезно, чтобы посмотреть интерфейс без микрофона.
 */
export function synthesizePreset({
  name = 'Демо: синтетическая клавиатура',
  layout = 'ru',
  samplesPerKey = 8,
  seed = 7,
  profileSeed = 1,
  codes = TRAINABLE_CODES,
  gain = 1,
  noiseAmp = 0.0016,
  lowpassHz = 12000,
  jitter = true,
} = {}) {
  const sampleRate = DSP_PARAMS.sampleRate;
  const extractor = createFeatureExtractor(sampleRate);
  const preset = createPreset({ name, layout, device: { label: 'Синтетический генератор', synthetic: true } });
  const windowMs = DSP_PARAMS.windowMs;
  const preMs = DSP_PARAMS.preMs;
  const windowLength = Math.round((windowMs * sampleRate) / 1000);
  const preSamples = Math.round((preMs * sampleRate) / 1000);
  const renderLength = windowLength + preSamples;

  let seedCounter = seed;
  for (const code of codes) {
    const profile = keyProfile(code, profileSeed);
    for (let n = 0; n < samplesPerKey; n++) {
      const rng = mulberry32(hashString(code) ^ ((seedCounter++ * 2654435761) >>> 0));
      const render = renderPress(profile, sampleRate, (renderLength / sampleRate) * 1000, 0, rng, jitter);
      const buf = new Float32Array(renderLength);
      for (let i = 0; i < buf.length; i++) buf[i] = gaussian(rng) * noiseAmp;
      // нажатие начинаем с preMs от начала окна
      const offset = preSamples;
      for (let i = 0; i < render.length && offset + i < buf.length; i++) buf[offset + i] += render[i] * gain;
      if (lowpassHz) lowpass(buf, sampleRate, lowpassHz);
      const { v, stats } = extractor.extract(buf);
      addSample(preset, code, { v, stats });
    }
  }
  finalizePreset(preset, { loo: true });
  return preset;
}
