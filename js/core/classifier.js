/**
 * Сравнение дескрипторов и распознавание клавиши.
 *
 * Основной режим — k-ближайших соседей в пространстве z-нормированных
 * дескрипторов. Плюс «универсальный» режим без обучения: по акустическим
 * признакам определяет только тип клавиши (пробел / служебная / буква).
 */
import { TRAINABLE_KEYS, keyLabel, KEY_BY_CODE } from './layouts.js';
import { percentile, DSP_PARAMS, FEATURE_DIMS } from './features.js';

const DEFAULT_TAU = 0.9;

function meanSquaredDiff(a, b) {
  let acc = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    acc += d * d;
  }
  return acc / a.length;
}

export function zscore(v, norm) {
  const out = new Float32Array(v.length);
  const mean = norm.mean;
  const std = norm.std;
  for (let i = 0; i < v.length; i++) out[i] = (v[i] - mean[i]) / std[i];
  return out;
}

/** Пересчитать среднее и СКО по всем сэмплам пресета. */
export function computeNorm(preset) {
  const samples = [];
  for (const key of Object.values(preset.keys)) {
    for (const s of key.samples) samples.push(s.v);
  }
  const dims = samples.length ? samples[0].length : 0;
  const mean = new Float32Array(dims);
  const std = new Float32Array(dims);
  if (!samples.length) return { mean, std };
  for (const v of samples) for (let i = 0; i < dims; i++) mean[i] += v[i];
  for (let i = 0; i < dims; i++) mean[i] /= samples.length;
  for (const v of samples) for (let i = 0; i < dims; i++) std[i] += (v[i] - mean[i]) ** 2;
  for (let i = 0; i < dims; i++) {
    std[i] = Math.sqrt(std[i] / samples.length);
    if (!Number.isFinite(std[i]) || std[i] < 0.08) std[i] = 0.08;
  }
  return { mean, std };
}

/**
 * Подготовить пресет к распознаванию: z-векторы, типичный разброс, порог.
 * Результат кэшируется на объекте пресета (не сериализуется).
 */
export function preparePreset(preset) {
  if (preset._runtime) return preset._runtime;
  if (!preset.norm || !preset.norm.mean || preset.norm.mean.length === 0) {
    preset.norm = computeNorm(preset);
  }
  const entries = [];
  /** @type {Map<string, {code:string,label:string,zs:Float32Array[],count:number,intra:number|null}>} */
  const byCode = new Map();
  for (const [code, key] of Object.entries(preset.keys)) {
    if (!key || !Array.isArray(key.samples) || key.samples.length === 0) continue;
    const zs = key.samples.map((s) => zscore(s.v, preset.norm));
    const entry = { code, label: keyLabel(code, preset.layout || 'ru'), zs, count: zs.length, intra: null };
    entries.push(entry);
    byCode.set(code, entry);
  }
  // Типичный разброс внутри одной клавиши.
  const intraList = [];
  for (const entry of entries) {
    if (entry.count < 2) continue;
    const ds = [];
    for (let i = 0; i < entry.zs.length; i++) {
      for (let j = i + 1; j < Math.min(entry.zs.length, i + 7); j++) {
        ds.push(meanSquaredDiff(entry.zs[i], entry.zs[j]));
      }
    }
    ds.sort((a, b) => a - b);
    entry.intra = percentile(ds, 0.5);
    intraList.push(entry.intra);
  }
  intraList.sort((a, b) => a - b);
  const tau = Math.max(0.12, intraList.length ? percentile(intraList, 0.6) : DEFAULT_TAU);
  const threshold = Math.max(0.3, tau * 2.1 + 0.08);
  const runtime = { entries, byCode, tau, threshold, preparedAt: Date.now() };
  preset._runtime = runtime;
  return runtime;
}

export function invalidatePreset(preset) {
  preset._runtime = null;
}

/**
 * Распознать дескриптор по пресету.
 * @param {{v: Float32Array, stats: object}} descriptor
 * @param {object} preset
 * @param {{topN?:number, minConfidence?:number, exclude?:{code:string,index:number}}} [opts]
 */
export function classifyDescriptor(descriptor, preset, opts = {}) {
  const rt = preparePreset(preset);
  const z = zscore(descriptor.v, preset.norm);
  return classifyZ(z, rt, opts);
}

export function classifyZ(z, rt, opts = {}) {
  const topN = opts.topN ?? 3;
  const exclude = opts.exclude || null;
  if (!rt.entries.length) {
    return { top: [], best: null, confidence: 0, margin: 0, unknown: true, reason: 'empty' };
  }
  const scored = [];
  for (const entry of rt.entries) {
    let best1 = Infinity;
    let best2 = Infinity;
    let bestIdx = -1;
    for (let i = 0; i < entry.zs.length; i++) {
      if (exclude && exclude.code === entry.code && exclude.index === i) continue;
      const d = meanSquaredDiff(z, entry.zs[i]);
      if (d < best1) {
        best2 = best1;
        best1 = d;
        bestIdx = i;
      } else if (d < best2) {
        best2 = d;
      }
    }
    if (!Number.isFinite(best1)) continue;
    const d = Number.isFinite(best2) ? best1 * 0.65 + best2 * 0.35 : best1;
    scored.push({ code: entry.code, label: entry.label, distance: d, nearest: bestIdx, count: entry.count });
  }
  scored.sort((a, b) => a.distance - b.distance);
  const tau = rt.tau;
  const bestD = scored[0].distance;
  const secondD = scored[1]?.distance ?? bestD + tau * 3;
  // Уверенность = отрыв от второго кандидата × «попадание» в типичный разброс.
  // Это устойчивее чистого softmax: при близких кандидатах значение падает,
  // при явном лидере — растёт, а абсолютное расстояние штрафует чужаков.
  const margin = scored.length > 1 ? (secondD - bestD) / (secondD + bestD + 1e-9) : 1;
  const fit = Math.exp(-Math.max(0, bestD - tau * 0.55) / (tau * 1.6));
  const rawConfidence = clamp((0.35 + 0.65 * margin) * fit, 0, 0.995);
  // Калибровка «сырого» отрыва в оценку вероятности верного ответа:
  // при 50 близких классах даже верное нажатие редко имеет большой отрыв.
  const confidence = clamp(1 / (1 + Math.exp(-(rawConfidence - 0.27) / 0.1)), 0, 0.995);
  const top = scored.slice(0, topN).map((s, index) => ({
    code: s.code,
    label: s.label,
    distance: s.distance,
    confidence: index === 0 ? confidence : confidence * Math.exp(-(s.distance - bestD) / (tau * 1.1)),
    count: s.count,
  }));
  const best = top[0];
  const unknown = rawConfidence < 0.08 || confidence < 0.2 || bestD > rt.threshold;
  return {
    best: best || null,
    top,
    confidence: best ? confidence : 0,
    rawConfidence,
    margin,
    unknown: Boolean(unknown),
    tau,
    threshold: rt.threshold,
  };
}

/**
 * Leave-one-out точность: каждый сэмпл классифицируем по остальным.
 * @returns {{accuracy:number, total:number, correct:number, perKey:Map<string,{total:number,correct:number}>}|null}
 */
export function looAccuracy(preset, runtime = preparePreset(preset)) {
  const totalSamples = runtime.entries.reduce((acc, e) => acc + e.count, 0);
  if (totalSamples < 8) return null;
  const perKey = new Map();
  let correct = 0;
  let total = 0;
  for (const entry of runtime.entries) {
    if (entry.count < 2) continue;
    for (let i = 0; i < entry.count; i++) {
      const res = classifyZ(entry.zs[i], runtime, { exclude: { code: entry.code, index: i }, topN: 1 });
      if (!res.best) continue;
      total++;
      const ok = res.best.code === entry.code;
      if (ok) correct++;
      const pk = perKey.get(entry.code) || { total: 0, correct: 0 };
      pk.total++;
      if (ok) pk.correct++;
      perKey.set(entry.code, pk);
    }
  }
  if (!total) return null;
  return { accuracy: correct / total, total, correct, perKey };
}

/** Краткая сводка качества пресета. */
export function presetHealth(preset, options = {}) {
  const rt = preparePreset(preset);
  let totalSamples = 0;
  let trainedKeys = 0;
  for (const entry of rt.entries) {
    totalSamples += entry.count;
    trainedKeys++;
  }
  const loo = options.skipLoo ? null : looAccuracy(preset, rt);
  return {
    trainedKeys,
    totalSamples,
    coverage: trainedKeys / TRAINABLE_KEYS.length,
    tau: rt.tau,
    threshold: rt.threshold,
    loo,
    worstKeys: loo
      ? [...loo.perKey.entries()]
          .map(([code, s]) => ({ code, accuracy: s.correct / s.total, total: s.total }))
          .filter((k) => k.total >= 2)
          .sort((a, b) => a.accuracy - b.accuracy)
          .slice(0, 3)
      : [],
  };
}

/* ------------------------------------------------------------------ */
/* Универсальный режим: обучение не нужно, распознаём тип клавиши.      */
/* ------------------------------------------------------------------ */

function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}

const UNIVERSAL_CLASSES = ['space', 'enter', 'backspace', 'modifier', 'letter'];

const UNIVERSAL_LABELS = {
  space: 'Пробел',
  enter: 'Enter',
  backspace: 'Backspace',
  modifier: 'Модификатор',
  letter: 'Буква/символ',
};

/**
 * Гауссова модель классов по акустическим признакам. Значения подобраны по
 * измерениям на синтетической клавиатуре и хорошо отражают физику: крупные
 * клавиши звучат ниже и дольше, модификаторы — тише и звонче.
 * Формат: [центр, ширина, вес].
 */
const UNIVERSAL_MODEL = {
  space: { logC: [8.85, 0.2, 1.3], decay: [116, 24, 1.2], low: [0.96, 0.05, 0.9], db: [-1, 4, 0.5] },
  enter: { logC: [9.22, 0.22, 1.3], decay: [98, 20, 1.0], low: [0.95, 0.06, 0.9], db: [-2, 4, 0.4] },
  backspace: { logC: [9.32, 0.24, 1.3], decay: [71, 18, 1.0], low: [0.78, 0.11, 0.6], db: [-3.3, 4.5, 0.4] },
  modifier: { logC: [10.05, 0.45, 0.9], decay: [33, 13, 0.9], low: [0.1, 0.16, 0.3], db: [-16, 5.5, 1.5] },
  letter: { logC: [9.95, 0.62, 0.9], decay: [45, 16, 0.7], low: [0.32, 0.26, 0.35], db: [-8, 5.5, 0.4] },
};

function gaussLog(x, mu, sigma) {
  const d = (x - mu) / sigma;
  return -0.5 * d * d - Math.log(sigma);
}

/**
 * Универсальный режим: без обучения по пресету определяет тип клавиши
 * (пробел / Enter / Backspace / модификатор / обычная).
 */
export function universalClassify(descriptor) {
  const s = descriptor.stats;
  const features = {
    logC: Math.log2(clamp(s.centroidHz, 80, 9000)),
    decay: clamp(s.decayMs, 0, 260),
    low: clamp(s.lowRatio, 0, 1),
    db: clamp(s.peakDb, -60, 0),
  };
  const logs = {};
  for (const cls of UNIVERSAL_CLASSES) {
    const model = UNIVERSAL_MODEL[cls];
    let score = 0;
    for (const [name, value] of Object.entries(features)) {
      const param = model[name];
      if (!param) continue;
      score += param[2] * gaussLog(value, param[0], param[1]);
    }
    logs[cls] = score;
  }
  const maxLog = Math.max(...Object.values(logs));
  const exps = {};
  let sum = 0;
  for (const cls of UNIVERSAL_CLASSES) {
    const e = Math.exp(logs[cls] - maxLog);
    exps[cls] = e;
    sum += e;
  }
  const ranked = UNIVERSAL_CLASSES.map((c) => ({
    code: c,
    label: UNIVERSAL_LABELS[c],
    confidence: exps[c] / sum,
    score: logs[c],
  })).sort((a, b) => b.score - a.score);
  return {
    best: ranked[0],
    top: ranked.slice(0, 3),
    confidence: ranked[0].confidence,
    unknown: ranked[0].confidence < 0.45,
    kind: 'universal',
  };
}

/**
 * Онлайн-кластеризация нажатий. Нужна, чтобы в универсальном режиме показать,
 * какие нажатия звучат одинаково: одинаковые клавиши попадают в один кластер.
 */
export class OnlineClusterer {
  constructor({ threshold = 0.24, maxClusters = 24 } = {}) {
    this.threshold = threshold;
    this.maxClusters = maxClusters;
    this.clusters = [];
    // Масштабы разных групп признаков, чтобы расстояние не определялось
    // только самыми «громкими» измерениями.
    const T = DSP_PARAMS.timeSteps;
    const mfcc = DSP_PARAMS.nMfcc - 1;
    this.scale = new Float32Array(FEATURE_DIMS);
    let cursor = 0;
    for (let i = 0; i < T * mfcc; i++) this.scale[cursor++] = 1.6;
    for (let i = 0; i < mfcc; i++) this.scale[cursor++] = 1.6;
    for (let i = 0; i < T; i++) this.scale[cursor++] = 0.3;
    for (let i = 0; i < T; i++) this.scale[cursor++] = 0.12;
  }

  _z(v) {
    const out = new Float32Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = v[i] / (this.scale?.[i] || 1);
    return out;
  }

  /** @returns {{id:number, isNew:boolean, distance:number}} */
  add(v) {
    const z = this._z(v);
    let bestId = -1;
    let bestD = Infinity;
    for (const c of this.clusters) {
      const d = meanSquaredDiff(z, c.centroid);
      if (d < bestD) {
        bestD = d;
        bestId = c.id;
      }
    }
    let result;
    if (bestId >= 0 && bestD < this.threshold) {
      const c = this.clusters.find((x) => x.id === bestId);
      c.count++;
      for (let i = 0; i < z.length; i++) c.centroid[i] += (z[i] - c.centroid[i]) / c.count;
      result = { id: bestId, isNew: false, distance: bestD };
    } else if (this.clusters.length >= this.maxClusters) {
      result = { id: bestId >= 0 ? bestId : 0, isNew: false, distance: bestD };
    } else {
      const id = this.clusters.length;
      this.clusters.push({ id, centroid: z, count: 1 });
      result = { id, isNew: true, distance: bestD };
    }
    return result;
  }

  reset() {
    this.clusters = [];
  }
}

export function universalLabel(code) {
  return UNIVERSAL_LABELS[code] || code;
}

export { KEY_BY_CODE, UNIVERSAL_LABELS, TRAINABLE_KEYS };
