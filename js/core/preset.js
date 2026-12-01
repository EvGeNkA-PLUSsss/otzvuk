/**
 * Пресеты клавиатур: создание, накопление сэмплов, сериализация,
 * импорт/экспорт и проверка целостности.
 *
 * Пресет не привязан к железу жёстко: он хранит дескрипторы нажатий и
 * параметры обработки. Экспортируется в обычный JSON — его можно передать
 * другому человеку (с той же моделью клавиатуры и похожим микрофоном).
 */
import { DSP_PARAMS, FEATURE_DIMS } from './features.js';
import { TRAINABLE_CODES, TRAINABLE_KEYS, keyLabel } from './layouts.js';
import {
  computeNorm,
  invalidatePreset,
  presetHealth,
  classifyDescriptor,
} from './classifier.js';

export const PRESET_FORMAT = 'otzvuk.preset';
export const BUNDLE_FORMAT = 'otzvuk.bundle';
export const PRESET_VERSION = 1;
export const APP_NAME = 'ОТЗВУК';
export const APP_VERSION = '1.0.0';

let idCounter = 0;

export function newId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return 'p_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  }
  idCounter++;
  return 'p_' + Date.now().toString(36) + idCounter.toString(36);
}

export function round3(x) {
  const r = Math.round(x * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

/** @returns {object} */
export function createPreset({ name = 'Новый пресет', layout = 'ru', device = null, notes = '' } = {}) {
  const now = new Date().toISOString();
  return {
    format: PRESET_FORMAT,
    version: PRESET_VERSION,
    id: newId(),
    name,
    layout,
    notes,
    createdAt: now,
    updatedAt: now,
    sampleRate: DSP_PARAMS.sampleRate,
    dsp: { ...DSP_PARAMS },
    device: device || { label: 'Микрофон браузера' },
    norm: null,
    keys: {},
    metrics: { trainedKeys: 0, totalSamples: 0, loo: null, lastTrainedAt: null },
  };
}

/** Добавить сэмпл нажатия. */
export function addSample(preset, code, descriptor) {
  if (!descriptor || !descriptor.v) throw new Error('addSample: пустой дескриптор');
  if (descriptor.v.length !== FEATURE_DIMS) {
    throw new Error(`addSample: ожидалось ${FEATURE_DIMS} признаков, получено ${descriptor.v.length}`);
  }
  if (!preset.keys[code]) {
    preset.keys[code] = { code, label: keyLabel(code, preset.layout), samples: [] };
  }
  const key = preset.keys[code];
  let suspicious = false;
  if (key.samples.length >= 2) {
    // Сравниваем новое нажатие с уже накопленными: не перепутали ли клавишу.
    try {
      const rt = preset._runtime;
      if (rt) {
        const res = classifyDescriptor(descriptor, preset);
        if (res && res.best && res.best.code !== code && !res.unknown) suspicious = true;
      }
    } catch {
      /* сравнение не критично */
    }
  }
  key.samples.push({
    v: Float32Array.from(descriptor.v),
    stats: { ...descriptor.stats },
    t: Date.now(),
  });
  preset.updatedAt = new Date().toISOString();
  preset.metrics.lastTrainedAt = preset.updatedAt;
  invalidatePreset(preset);
  refreshPresetStats(preset);
  return { count: key.samples.length, code, suspicious };
}

export function removeLastSample(preset, code) {
  const key = preset.keys[code];
  if (!key || key.samples.length === 0) return false;
  key.samples.pop();
  if (key.samples.length === 0) delete preset.keys[code];
  preset.updatedAt = new Date().toISOString();
  invalidatePreset(preset);
  refreshPresetStats(preset);
  return true;
}

export function clearKey(preset, code) {
  if (!preset.keys[code]) return false;
  delete preset.keys[code];
  preset.updatedAt = new Date().toISOString();
  invalidatePreset(preset);
  refreshPresetStats(preset);
  return true;
}

export function sampleCount(preset) {
  let n = 0;
  for (const key of Object.values(preset.keys)) n += key.samples.length;
  return n;
}

export function refreshPresetStats(preset) {
  preset.metrics.trainedKeys = Object.keys(preset.keys).length;
  preset.metrics.totalSamples = sampleCount(preset);
  return preset.metrics;
}

/** Пересчитать нормировку и (опционально) LOO-точность. */
export function finalizePreset(preset, { loo = true } = {}) {
  invalidatePreset(preset);
  preset.norm = computeNorm(preset);
  refreshPresetStats(preset);
  if (loo) {
    const health = presetHealth(preset);
    preset.metrics.trainedKeys = health.trainedKeys;
    preset.metrics.totalSamples = health.totalSamples;
    preset.metrics.loo = health.loo ? health.loo.accuracy : null;
    preset.metrics.tau = health.tau;
    preset.metrics.threshold = health.threshold;
  }
  preset.updatedAt = new Date().toISOString();
  return preset;
}

/** Человекочитаемое описание. */
export function presetSummary(preset) {
  const trained = Object.keys(preset.keys).length;
  const total = sampleCount(preset);
  const loo = preset.metrics?.loo;
  return {
    trained,
    total,
    coverage: Math.round((trained / TRAINABLE_KEYS.length) * 100),
    loo: typeof loo === 'number' ? Math.round(loo * 100) : null,
    updatedAt: preset.updatedAt,
  };
}

/** Каких клавиш не хватает до заданного числа сэмплов. */
export function missingKeys(preset, target = 8, codes = TRAINABLE_CODES) {
  const missing = [];
  for (const code of codes) {
    const key = preset.keys[code];
    const count = key ? key.samples.length : 0;
    if (count < target) missing.push({ code, count, need: target - count });
  }
  return missing;
}

/* ----------------------------- сериализация ----------------------------- */

function encodeSample(sample) {
  const v = new Array(sample.v.length);
  for (let i = 0; i < sample.v.length; i++) v[i] = round3(sample.v[i]);
  return { v, s: sample.stats || {}, t: sample.t || null };
}

function decodeSample(raw) {
  if (!raw || !Array.isArray(raw.v)) throw new Error('Повреждённый сэмпл');
  if (raw.v.length !== FEATURE_DIMS) {
    throw new Error(`Сэмпл несовместим: ${raw.v.length} признаков вместо ${FEATURE_DIMS}`);
  }
  const v = new Float32Array(raw.v.length);
  for (let i = 0; i < raw.v.length; i++) {
    const n = Number(raw.v[i]);
    if (!Number.isFinite(n)) throw new Error('Сэмпл содержит нечисловые признаки');
    v[i] = n;
  }
  return { v, stats: raw.s && typeof raw.s === 'object' ? raw.s : {}, t: raw.t || null };
}

/** Превратить пресет в JSON-совместимый объект. */
export function serializePreset(preset) {
  const keys = {};
  for (const [code, key] of Object.entries(preset.keys)) {
    keys[code] = {
      code,
      label: key.label || keyLabel(code, preset.layout),
      samples: key.samples.map(encodeSample),
    };
  }
  const norm = preset.norm
    ? { mean: Array.from(preset.norm.mean, round3), std: Array.from(preset.norm.std, round3) }
    : null;
  return {
    format: PRESET_FORMAT,
    version: PRESET_VERSION,
    app: `${APP_NAME} ${APP_VERSION}`,
    exportedAt: new Date().toISOString(),
    id: preset.id,
    name: preset.name,
    layout: preset.layout,
    notes: preset.notes || '',
    createdAt: preset.createdAt,
    updatedAt: preset.updatedAt,
    sampleRate: preset.sampleRate || DSP_PARAMS.sampleRate,
    dsp: { ...(preset.dsp || DSP_PARAMS) },
    device: preset.device || null,
    norm,
    keys,
    metrics: {
      trainedKeys: preset.metrics?.trainedKeys ?? Object.keys(keys).length,
      totalSamples: preset.metrics?.totalSamples ?? 0,
      loo: preset.metrics?.loo ?? null,
    },
  };
}

/** Проверить структуру импортируемого объекта. */
export function validatePreset(raw) {
  const errors = [];
  const warnings = [];
  if (!raw || typeof raw !== 'object') return { ok: false, errors: ['Файл не содержит объект пресета'], warnings };
  const body = raw.format === PRESET_FORMAT ? raw : raw;
  if (body.format !== PRESET_FORMAT) errors.push('Неизвестный формат файла (ожидался otzvuk.preset)');
  if (!body.name || typeof body.name !== 'string') errors.push('Не указано имя пресета');
  if (!body.keys || typeof body.keys !== 'object') errors.push('Нет данных о клавишах');
  if (body.version && body.version > PRESET_VERSION) {
    errors.push(`Пресет создан более новой версией (${body.version}); обновите приложение`);
  }
  const dsp = body.dsp || {};
  for (const key of ['frameSize', 'hop', 'nMels', 'nMfcc', 'timeSteps']) {
    if (dsp[key] !== undefined && DSP_PARAMS[key] !== undefined && dsp[key] !== DSP_PARAMS[key]) {
      errors.push(`Несовместимые параметры обработки: ${key}=${dsp[key]}`);
    }
  }
  if (body.sampleRate && body.sampleRate !== DSP_PARAMS.sampleRate) {
    errors.push(`Несовместимая частота дискретизации: ${body.sampleRate}`);
  }
  if (!errors.length) {
    let count = 0;
    for (const [code, key] of Object.entries(body.keys)) {
      if (!Array.isArray(key?.samples)) {
        errors.push(`Клавиша ${code}: нет массива сэмплов`);
        continue;
      }
      count += key.samples.length;
      for (const sample of key.samples) {
        if (!Array.isArray(sample?.v) || sample.v.length !== FEATURE_DIMS) {
          errors.push(`Клавиша ${code}: неверная длина дескриптора`);
          break;
        }
      }
      if (!TRAINABLE_CODES.includes(code)) warnings.push(`Неизвестная клавиша ${code} — будет пропущена`);
    }
    if (count === 0) warnings.push('В пресете нет сэмплов');
    const norm = body.norm;
    if (norm && (!Array.isArray(norm.mean) || norm.mean.length !== FEATURE_DIMS)) {
      warnings.push('Нормировка несовместима — будет пересчитана');
    }
  }
  return { ok: errors.length === 0, errors, warnings, sampleCount: (() => {
    let n = 0;
    for (const key of Object.values(body.keys || {})) if (Array.isArray(key?.samples)) n += key.samples.length;
    return n;
  })() };
}

/** Восстановить рабочий пресет из JSON-объекта. */
export function deserializePreset(raw, { keepId = false } = {}) {
  const check = validatePreset(raw);
  if (!check.ok) {
    const err = new Error(check.errors.join('; '));
    err.validation = check;
    throw err;
  }
  const preset = createPreset({
    name: String(raw.name).slice(0, 80),
    layout: raw.layout === 'en' ? 'en' : 'ru',
    device: raw.device || null,
    notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 500) : '',
  });
  preset.id = keepId && raw.id ? String(raw.id) : newId();
  preset.createdAt = raw.createdAt || preset.createdAt;
  preset.updatedAt = raw.updatedAt || preset.updatedAt;
  preset.dsp = { ...DSP_PARAMS };
  preset.sampleRate = DSP_PARAMS.sampleRate;
  preset.keys = {};
  for (const [code, key] of Object.entries(raw.keys)) {
    if (!TRAINABLE_CODES.includes(code)) continue;
    if (!Array.isArray(key.samples) || key.samples.length === 0) continue;
    preset.keys[code] = {
      code,
      label: key.label || keyLabel(code, preset.layout),
      samples: key.samples.map(decodeSample),
    };
  }
  preset.norm = computeNorm(preset);
  refreshPresetStats(preset);
  if (typeof raw.metrics?.loo === 'number' && Number.isFinite(raw.metrics.loo)) {
    preset.metrics.loo = raw.metrics.loo;
  }
  if (typeof raw.metrics?.trainedKeys === 'number') preset.metrics.trainedKeys = raw.metrics.trainedKeys;
  preset._importWarnings = check.warnings;
  return preset;
}

/** Экспорт одного пресета в файл-объект. */
export function exportPresetFile(preset) {
  return serializePreset(preset);
}

/** Экспорт набора пресетов. */
export function exportBundle(presets) {
  return {
    format: BUNDLE_FORMAT,
    version: PRESET_VERSION,
    app: `${APP_NAME} ${APP_VERSION}`,
    exportedAt: new Date().toISOString(),
    presets: presets.map(serializePreset),
  };
}

/**
 * Разобрать файл импорта: одиночный пресет или набор.
 * @returns {{presets:object[], warnings:string[]}}
 */
export function parseImportFile(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Некорректный файл');
  if (raw.format === BUNDLE_FORMAT) {
    if (!Array.isArray(raw.presets) || raw.presets.length === 0) throw new Error('Набор пуст');
    const presets = [];
    const warnings = [];
    for (const item of raw.presets) {
      try {
        presets.push(deserializePreset(item));
      } catch (e) {
        warnings.push(e.message);
      }
    }
    if (!presets.length) throw new Error('В наборе нет совместимых пресетов');
    return { presets, warnings };
  }
  return { presets: [deserializePreset(raw)], warnings: [] };
}

export function estimatePresetBytes(preset) {
  const samples = sampleCount(preset);
  return samples * FEATURE_DIMS * 4 + samples * 120 + 4096;
}

export { TRAINABLE_KEYS };
