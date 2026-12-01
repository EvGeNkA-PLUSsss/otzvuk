/**
 * Акустический дескриптор нажатия.
 *
 * Идея: короткий фрагмент (≈150 мс) вокруг атаки клавиши раскладываем в
 * мел-спектрограмму, берём MFCC (форму спектра, устойчива к громкости и
 * окраске микрофона), огибающую громкости и траекторию спектрального
 * центроида. Всё приводится к фиксированной длине по времени, поэтому
 * дескрипторы разных нажатий можно сравнивать напрямую.
 */
import { FFT, hannWindow } from './fft.js';

export const DSP_PARAMS = Object.freeze({
  sampleRate: 48000,
  frameSize: 512,
  hop: 128,
  nMels: 36,
  nMfcc: 15, // полный набор DCT-коэффициентов c0..c14; в дескриптор идут c1..c14
  timeSteps: 14,
  fmin: 60,
  fmax: 16000,
  windowMs: 150,
  preMs: 4,
});

const MFCC_COEFFS = DSP_PARAMS.nMfcc - 1; // c0 = общая громкость, он не нужен

/** Число измерений вектора дескриптора. */
export const FEATURE_DIMS = DSP_PARAMS.timeSteps * MFCC_COEFFS + DSP_PARAMS.timeSteps * 3;

/** Доли энергии по трём полосам (низ/середина/верх) — для универсального режима. */
const BAND_LOW_HZ = 600;
const BAND_HIGH_HZ = 2500;

export function hzToMel(hz) {
  return 2595 * Math.log10(1 + hz / 700);
}

export function melToHz(mel) {
  return 700 * (Math.pow(10, mel / 2595) - 1);
}

/**
 * Треугольные мел-фильтры.
 * @returns {{weights: Float32Array[], centersHz: Float32Array}}
 */
export function createMelFilterbank(sampleRate, nfft, nMels, fmin, fmax) {
  const nBins = nfft >> 1;
  const binHz = sampleRate / nfft;
  const minMel = hzToMel(fmin);
  const maxMel = hzToMel(fmax);
  const points = new Float32Array(nMels + 2);
  for (let i = 0; i < nMels + 2; i++) {
    points[i] = melToHz(minMel + ((maxMel - minMel) * i) / (nMels + 1));
  }
  const weights = [];
  const centersHz = new Float32Array(nMels);
  for (let m = 0; m < nMels; m++) {
    const left = points[m];
    const center = points[m + 1];
    const right = points[m + 2];
    centersHz[m] = center;
    const w = new Float32Array(nBins);
    for (let k = 0; k < nBins; k++) {
      const hz = k * binHz;
      if (hz > left && hz < right) {
        w[k] = hz <= center ? (hz - left) / (center - left) : (right - hz) / (right - center);
      }
    }
    weights.push(w);
  }
  return { weights, centersHz, minMel, maxMel, nBins, binHz };
}

/** Матрица DCT-II (ортонормированная) nMfcc × nMels. */
export function createDCT(nMels, nMfcc) {
  const m = [];
  for (let k = 0; k < nMfcc; k++) {
    const row = new Float32Array(nMels);
    const scale = k === 0 ? Math.sqrt(1 / nMels) : Math.sqrt(2 / nMels);
    for (let n = 0; n < nMels; n++) row[n] = scale * Math.cos((Math.PI * k * (n + 0.5)) / nMels);
    m.push(row);
  }
  return m;
}

function percentile(sorted, q) {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] * (1 - (pos - lo)) + sorted[hi] * (pos - lo);
}

/** Линейная передискретизация массива до steps точек. */
function resample(arr, steps) {
  const out = new Float32Array(steps);
  const n = arr.length;
  if (n === 0) return out;
  if (n === 1) {
    out.fill(arr[0]);
    return out;
  }
  const scale = (n - 1) / (steps - 1);
  for (let i = 0; i < steps; i++) {
    const x = i * scale;
    const i0 = Math.floor(x);
    const i1 = Math.min(n - 1, i0 + 1);
    const f = x - i0;
    out[i] = arr[i0] * (1 - f) + arr[i1] * f;
  }
  return out;
}

/**
 * Создаёт экстрактор, привязанный к частоте дискретизации.
 * @param {number} sampleRate
 * @param {object} [overrides]
 */
export function createFeatureExtractor(sampleRate = DSP_PARAMS.sampleRate, overrides = {}) {
  const p = { ...DSP_PARAMS, ...overrides, sampleRate };
  const fft = new FFT(p.frameSize);
  const windowFn = hannWindow(p.frameSize);
  const mel = createMelFilterbank(
    sampleRate,
    p.frameSize,
    p.nMels,
    p.fmin,
    Math.min(p.fmax, sampleRate * 0.49),
  );
  const dct = createDCT(p.nMels, p.nMfcc);
  const nBins = p.frameSize >> 1;
  const binHz = sampleRate / p.frameSize;
  const power = new Float32Array(nBins);
  const re = new Float32Array(p.frameSize);
  const im = new Float32Array(p.frameSize);
  const T = p.timeSteps;
  const D = T * MFCC_COEFFS + T * 3;

  const lowBands = [];
  const highBands = [];
  for (let m = 0; m < p.nMels; m++) {
    if (mel.centersHz[m] < BAND_LOW_HZ) lowBands.push(m);
    else if (mel.centersHz[m] > BAND_HIGH_HZ) highBands.push(m);
  }
  const midBands = [];
  for (let m = 0; m < p.nMels; m++) {
    if (mel.centersHz[m] >= BAND_LOW_HZ && mel.centersHz[m] <= BAND_HIGH_HZ) midBands.push(m);
  }

  /**
   * @param {Float32Array} samples фрагмент, начинающийся чуть раньше атаки
   * @returns {{v: Float32Array, stats: object}}
   */
  function extract(samples) {
    const nFrames = Math.max(1, 1 + Math.floor((samples.length - p.frameSize) / p.hop));
    const melE = new Float32Array(nFrames * p.nMels);
    const ceps = new Float32Array(nFrames * p.nMfcc);
    const energies = new Float32Array(nFrames);
    const centroids = new Float32Array(nFrames);
    const meanMel = new Float32Array(p.nMels);

    let peakAmp = 0;
    let sumSq = 0;
    for (let i = 0; i < samples.length; i++) {
      const a = Math.abs(samples[i]);
      if (a > peakAmp) peakAmp = a;
      sumSq += samples[i] * samples[i];
    }
    const rms = Math.sqrt(sumSq / Math.max(1, samples.length));

    let maxMel = 0;
    for (let f = 0; f < nFrames; f++) {
      const off = f * p.hop;
      for (let i = 0; i < p.frameSize; i++) {
        re[i] = samples[off + i] * windowFn[i];
        im[i] = 0;
      }
      fft.transform(re, im);
      let total = 0;
      let centroidNum = 0;
      for (let k = 0; k < nBins; k++) {
        const pw = re[k] * re[k] + im[k] * im[k];
        power[k] = pw;
        total += pw;
        centroidNum += pw * k * binHz;
      }
      centroids[f] = total > 1e-20 ? centroidNum / total : 0;
      let frameEnergy = 0;
      for (let m = 0; m < p.nMels; m++) {
        const w = mel.weights[m];
        let acc = 0;
        for (let k = 0; k < nBins; k++) acc += power[k] * w[k];
        melE[f * p.nMels + m] = acc;
        meanMel[m] += acc;
        frameEnergy += acc;
        if (acc > maxMel) maxMel = acc;
      }
      energies[f] = frameEnergy;
    }

    // Логарифмируем с ОТНОСИТЕЛЬНЫМ полом: он масштабируется вместе с сигналом,
    // поэтому дескриптор не зависит от громкости микрофона/записи.
    const floor = Math.max(maxMel * 1e-6, 1e-30);
    const logFloor = Math.log(floor);
    const logMel = new Float32Array(p.nMels);
    for (let f = 0; f < nFrames; f++) {
      for (let m = 0; m < p.nMels; m++) {
        const e = melE[f * p.nMels + m];
        logMel[m] = e > floor ? Math.log(e) : logFloor;
      }
      for (let c = 0; c < p.nMfcc; c++) {
        const row = dct[c];
        let acc = 0;
        for (let m = 0; m < p.nMels; m++) acc += logMel[m] * row[m];
        ceps[f * p.nMfcc + c] = acc;
      }
      energies[f] = Math.log(energies[f] + floor);
    }

    for (let m = 0; m < p.nMels; m++) meanMel[m] /= nFrames;

    // --- огибающая громкости (нормированная, форма атаки/затухания) ---
    let peakEnergy = 0;
    let peakFrame = 0;
    for (let f = 0; f < nFrames; f++) {
      const e = Math.exp(energies[f]);
      if (e > peakEnergy) {
        peakEnergy = e;
        peakFrame = f;
      }
    }
    const env = new Float32Array(nFrames);
    for (let f = 0; f < nFrames; f++) {
      env[f] = peakEnergy > 1e-20 ? Math.sqrt(Math.exp(energies[f]) / peakEnergy) : 0;
    }

    // --- время затухания и «длительность» клика ---
    let decayFrame = nFrames - 1;
    for (let f = peakFrame; f < nFrames; f++) {
      if (env[f] < 0.12) {
        decayFrame = f;
        break;
      }
    }
    const frameMs = (p.hop / sampleRate) * 1000;
    const decayMs = Math.max(0, (decayFrame - peakFrame) * frameMs);
    let firstActive = -1;
    let lastActive = -1;
    for (let f = 0; f < nFrames; f++) {
      if (env[f] > 0.18) {
        if (firstActive < 0) firstActive = f;
        lastActive = f;
      }
    }
    const durationMs = firstActive < 0 ? 0 : Math.max(frameMs, (lastActive - firstActive + 1) * frameMs);
    let sharp = 0;
    for (let f = 1; f < nFrames; f++) {
      const d = (env[f] - env[f - 1]) / frameMs;
      if (d > sharp) sharp = d;
    }

    // --- траектории в фиксированное число отсчётов ---
    const v = new Float32Array(D);
    let cursor = 0;
    for (let c = 1; c < p.nMfcc; c++) {
      const src = new Float32Array(nFrames);
      for (let f = 0; f < nFrames; f++) src[f] = ceps[f * p.nMfcc + c];
      const rs = resample(src, T);
      let mean = 0;
      for (let i = 0; i < T; i++) mean += rs[i];
      mean /= T;
      for (let i = 0; i < T; i++) v[cursor + i] = rs[i] - mean; // CMN: убираем окраску тракта
      cursor += T;
    }
    // Средний спектральный «наклон» нажатия (полезен при сравнении внутри пресета).
    for (let c = 1; c < p.nMfcc; c++) {
      let mean = 0;
      for (let f = 0; f < nFrames; f++) mean += ceps[f * p.nMfcc + c];
      v[cursor++] = mean / nFrames;
    }
    const envRs = resample(env, T);
    for (let i = 0; i < T; i++) v[cursor++] = envRs[i];
    const centRs = resample(centroids, T);
    for (let i = 0; i < T; i++) v[cursor++] = Math.min(1.5, centRs[i] / (sampleRate / 2));

    // --- сводные признаки для универсального режима и контроля качества ---
    let centroidMean = 0;
    let centroidSq = 0;
    for (let f = 0; f < nFrames; f++) {
      centroidMean += centroids[f];
      centroidSq += centroids[f] * centroids[f];
    }
    centroidMean /= nFrames;
    const centroidStd = Math.sqrt(Math.max(0, centroidSq / nFrames - centroidMean * centroidMean));

    let lowE = 0;
    let midE = 0;
    let highE = 0;
    let allE = 0;
    for (let m = 0; m < p.nMels; m++) allE += meanMel[m];
    for (const m of lowBands) lowE += meanMel[m];
    for (const m of midBands) midE += meanMel[m];
    for (const m of highBands) highE += meanMel[m];
    const eps = allE > 1e-20 ? allE : 1;

    const stats = {
      peak: peakAmp,
      rms,
      peakDb: 20 * Math.log10(peakAmp + 1e-9),
      centroidHz: centroidMean,
      centroidStdHz: centroidStd,
      lowRatio: lowE / eps,
      midRatio: midE / eps,
      highRatio: highE / eps,
      decayMs,
      durationMs,
      sharpness: sharp,
      peakMs: peakFrame * frameMs,
      frames: nFrames,
    };

    return { v, stats };
  }

  return { extract, params: p, featureDims: D, mel, dct };
}

export { percentile };
