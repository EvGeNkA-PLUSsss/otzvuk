/**
 * Захват отдельных нажатий из непрерывного потока микрофона.
 *
 * Браузер присылает звук небольшими блоками, а событие keydown приходит
 * раньше, чем звук физически долетает до микрофона. Поэтому:
 *  1) держим кольцевой буфер последних секунд;
 *  2) на keydown запоминаем позицию события в буфере (с запасом назад);
 *  3) когда звук доехал — ищем в окне поиска самую громкую атаку (onset);
 *  4) вырезаем окно вокруг атаки и считаем дескриптор.
 *
 * Латентность (задержка между событием и атакой) измеряется и запоминается —
 * на следующих нажатиях окно поиска сужается, точность выравнивания растёт.
 */
import { createFeatureExtractor, DSP_PARAMS, percentile } from './features.js';

const RING_SECONDS = 5;
const ENV_HOP = 64;
const ENV_WIN = 128;

export class RingBuffer {
  constructor(capacity) {
    this.capacity = Math.max(1024, Math.floor(capacity));
    this.data = new Float32Array(this.capacity);
    this.end = 0; // абсолютный индекс следующего сэмпла
  }

  get start() {
    return Math.max(0, this.end - this.capacity);
  }

  push(chunk) {
    const cap = this.capacity;
    let offset = this.end % cap;
    let remaining = chunk.length;
    let src = 0;
    while (remaining > 0) {
      const n = Math.min(remaining, cap - offset);
      this.data.set(chunk.subarray(src, src + n), offset);
      src += n;
      remaining -= n;
      offset = (offset + n) % cap;
    }
    this.end += chunk.length;
  }

  /** @returns {Float32Array|null} */
  read(startAbs, length) {
    if (length <= 0) return null;
    if (startAbs < this.start || startAbs + length > this.end) return null;
    const out = new Float32Array(length);
    const cap = this.capacity;
    let offset = startAbs % cap;
    let remaining = length;
    let dst = 0;
    while (remaining > 0) {
      const n = Math.min(remaining, cap - offset);
      out.set(this.data.subarray(offset, offset + n), dst);
      dst += n;
      remaining -= n;
      offset = (offset + n) % cap;
    }
    return out;
  }
}

export class PressAnalyzer {
  /**
   * @param {number} sampleRate
   * @param {object} [dspOverrides]
   */
  constructor(sampleRate = DSP_PARAMS.sampleRate, dspOverrides = {}) {
    this.sampleRate = sampleRate;
    this.extractor = createFeatureExtractor(sampleRate, dspOverrides);
    this.ring = new RingBuffer(sampleRate * RING_SECONDS);
    this.noiseRms = 3e-4;
    this.level = { rms: 0, peak: 0, clipping: false };
    this.lastEnvelope = null;
    this._levelPost = 0;
  }

  get available() {
    return this.ring.end;
  }

  /** Добавить блок звука из AudioWorklet. */
  push(chunk) {
    this.ring.push(chunk);
    // Оценка уровня и шумового пола.
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < chunk.length; i++) {
      const v = chunk[i];
      sumSq += v * v;
      const a = Math.abs(v);
      if (a > peak) peak = a;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, chunk.length));
    this.level.rms = this.level.rms * 0.82 + rms * 0.18;
    this.level.peak = Math.max(peak, this.level.peak * 0.9);
    this.level.clipping = peak > 0.985;
    if (rms > 1e-7 && rms < this.noiseRms * 2.5) {
      this.noiseRms = this.noiseRms * 0.985 + rms * 0.015;
    }
    this.noiseRms = Math.max(2e-5, Math.min(0.08, this.noiseRms));
    return this.level;
  }

  /** Последние n сэмплов для осциллографа. */
  getWaveform(n) {
    const end = this.ring.end;
    const start = Math.max(this.ring.start, end - n);
    return this.ring.read(start, end - start);
  }

  /**
   * Найти нажатие рядом с позицией события.
   * @param {number} eventIndex позиция keydown в абсолютных сэмплах (может быть дробной)
   * @param {object} [opts]
   * @returns {{ok:true, descriptor:object, latencyMs:number, window:Float32Array, ...}|{ok:false, reason:string}}
   */
  capture(eventIndex, opts = {}) {
    const sr = this.sampleRate;
    const fromMs = opts.searchFromMs ?? -60;
    const toMs = opts.searchToMs ?? 280;
    const windowMs = opts.windowMs ?? this.extractor.params.windowMs;
    const preMs = opts.preMs ?? this.extractor.params.preMs;
    const sensitivity = Math.max(0.25, Math.min(4, opts.sensitivity ?? 1));

    if (!Number.isFinite(eventIndex)) return { ok: false, reason: 'no-index' };

    const ringStart = this.ring.start;
    const regionStartF = Math.max(ringStart + 1, eventIndex + (fromMs * sr) / 1000);
    const regionEndF = Math.min(this.ring.end, eventIndex + (toMs * sr) / 1000);
    if (regionStartF >= regionEndF) {
      return { ok: false, reason: eventIndex + (toMs * sr) / 1000 > this.ring.end ? 'pending' : 'expired' };
    }
    if (regionEndF - regionStartF < 0.06 * sr) return { ok: false, reason: 'pending' };

    const regionStart = Math.floor(regionStartF);
    const regionEnd = Math.floor(regionEndF);
    const region = this.ring.read(regionStart, regionEnd - regionStart);
    if (!region) return { ok: false, reason: 'pending' };

    // Огибающая (RMS по коротким кадрам).
    const nFrames = Math.max(1, 1 + Math.floor((region.length - ENV_WIN) / ENV_HOP));
    const env = new Float32Array(nFrames);
    for (let i = 0; i < nFrames; i++) {
      const off = i * ENV_HOP;
      let acc = 0;
      for (let j = 0; j < ENV_WIN; j++) {
        const v = region[off + j];
        acc += v * v;
      }
      env[i] = Math.sqrt(acc / ENV_WIN);
    }

    const sorted = Float32Array.from(env).sort();
    const localNoise = percentile(sorted, 0.3);
    // Порог намеренно низкий: тихие мембранные клавиатуры и встроенные
    // микрофоны дают щелчки порядка 0.001. Шум отсекается относительно
    // шумового пола, а чувствительность даёт пользователю запас.
    const baseThreshold = Math.max(localNoise * 2.4, this.noiseRms * 2.4, 0.00045);
    const threshold = baseThreshold / sensitivity;

    // Ищем ПЕРВЫЙ заметный подъём после события: при быстрой печати в окне
    // может оказаться несколько нажатий, и самое громкое — не обязательно наше.
    let peakIdx = -1;
    let maxEnv = 0;
    for (let i = 0; i < nFrames; i++) if (env[i] > maxEnv) maxEnv = env[i];
    const minRel = Math.max(threshold, maxEnv * 0.1);
    for (let i = 1; i < nFrames; i++) {
      if (env[i] < minRel) continue;
      if (env[i] < env[i - 1]) continue;
      const limit = Math.min(nFrames - 1, i + Math.ceil((0.03 * sr) / ENV_HOP));
      let localPeak = i;
      for (let j = i + 1; j <= limit; j++) if (env[j] > env[localPeak]) localPeak = j;
      if (env[localPeak] >= threshold) {
        peakIdx = localPeak;
        break;
      }
    }
    if (peakIdx < 0) {
      let fallback = 0;
      for (let i = 1; i < nFrames; i++) if (env[i] > env[fallback]) fallback = i;
      if (env[fallback] < threshold) {
        return { ok: false, reason: 'silent', peak: env[fallback], threshold };
      }
      peakIdx = fallback;
    }

    // Идём назад от пика до подъёма атаки.
    const floor = Math.max(threshold * 0.9, env[peakIdx] * 0.22);
    let onsetIdx = peakIdx;
    const backLimit = Math.max(0, peakIdx - Math.ceil((0.03 * sr) / ENV_HOP));
    while (onsetIdx > backLimit && env[onsetIdx - 1] > floor) onsetIdx--;

    const onsetAbs = regionStart + onsetIdx * ENV_HOP;
    const windowStart = Math.round(onsetAbs - (preMs * sr) / 1000);
    const windowLength = Math.round((windowMs * sr) / 1000);
    if (windowStart < ringStart) return { ok: false, reason: 'expired' };
    if (windowStart + windowLength > this.ring.end) return { ok: false, reason: 'pending' };
    const win = this.ring.read(windowStart, windowLength);
    if (!win) return { ok: false, reason: 'pending' };

    const { v, stats } = this.extractor.extract(win);
    this.lastEnvelope = env;
    return {
      ok: true,
      descriptor: { v, stats },
      latencyMs: ((onsetAbs - eventIndex) / sr) * 1000,
      peak: env[peakIdx],
      noise: this.noiseRms,
      threshold,
      window: win,
      windowStart,
      envelope: env,
      envHopMs: (ENV_HOP / sr) * 1000,
    };
  }
}
