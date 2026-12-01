/**
 * Визуализация звука: осциллограмма, спектрограмма, индикаторы уровня.
 * Данные берутся из AudioEngine (PressAnalyzer), поэтому отрисовка не
 * вмешивается в обработку.
 */
import { FFT, hannWindow } from '../core/fft.js';
import { clamp } from './util.js';

const SPECTRO_COLS = 420;
const SPECTRO_BANDS = 72;
const SPECTRO_MIN_HZ = 60;
const SPECTRO_MAX_HZ = 16000;

const COLOR_STOPS = [
  [0.0, [12, 10, 8]],
  [0.18, [45, 27, 14]],
  [0.42, [122, 52, 20]],
  [0.66, [196, 102, 30]],
  [0.85, [242, 169, 59]],
  [1.0, [255, 229, 178]],
];

function colorFor(t) {
  const x = clamp(t, 0, 1);
  for (let i = 1; i < COLOR_STOPS.length; i++) {
    if (x <= COLOR_STOPS[i][0]) {
      const [a, ca] = COLOR_STOPS[i - 1];
      const [b, cb] = COLOR_STOPS[i];
      const f = (x - a) / (b - a || 1);
      return [
        Math.round(ca[0] + (cb[0] - ca[0]) * f),
        Math.round(ca[1] + (cb[1] - ca[1]) * f),
        Math.round(ca[2] + (cb[2] - ca[2]) * f),
      ];
    }
  }
  return COLOR_STOPS[COLOR_STOPS.length - 1][1];
}

function setupCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function drawScopeGrid(ctx, w, h, { labels = true } = {}) {
  ctx.clearRect(0, 0, w, h);
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(242,169,59,0.05)');
  grad.addColorStop(1, 'rgba(242,169,59,0.01)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(242,169,59,0.10)';
  ctx.lineWidth = 1;
  const cols = 8;
  for (let i = 0; i <= cols; i++) {
    const x = Math.round((w / cols) * i) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let i = 0; i <= 4; i++) {
    const y = Math.round((h / 4) * i) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(242,169,59,0.20)';
  ctx.beginPath();
  ctx.moveTo(0, h / 2 + 0.5);
  ctx.lineTo(w, h / 2 + 0.5);
  ctx.stroke();

  if (labels) {
    ctx.fillStyle = 'rgba(242,169,59,0.55)';
    ctx.font = '10px "Cascadia Mono", Consolas, monospace';
    ctx.textBaseline = 'top';
    ctx.fillText('−40 мс', 4, 4);
    ctx.fillText('0', w / 2 - 3, 4);
    ctx.fillText('+40 мс', w - 46, 4);
  }
}

/** Осциллограф, «живой» режим. */
class ScopeView {
  constructor(canvas) {
    this.canvas = canvas;
    this.gain = 1;
    this.history = [];
  }

  draw(samples) {
    const { ctx, w, h } = setupCanvas(this.canvas);
    drawScopeGrid(ctx, w, h);
    if (!samples || samples.length < 8) {
      this._idle(ctx, w, h);
      return;
    }
    let peak = 0;
    for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
    const targetGain = peak > 1e-5 ? Math.min(60, 0.82 / peak) : 1;
    this.gain += (targetGain - this.gain) * 0.2;

    ctx.save();
    ctx.strokeStyle = '#f2a93b';
    ctx.lineWidth = 1.4;
    ctx.shadowColor = 'rgba(242,169,59,0.55)';
    ctx.shadowBlur = 6;
    ctx.beginPath();
    const n = samples.length;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * w;
      const y = h / 2 - clamp(samples[i] * this.gain, -1, 1) * (h / 2 - 6);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();

    if (peak > 0.985) {
      ctx.fillStyle = 'rgba(198,90,60,0.95)';
      ctx.font = '10px "Cascadia Mono", Consolas, monospace';
      ctx.textAlign = 'left';
      ctx.fillText('ПЕРЕГРУЗ', 8, h - 16);
      ctx.textAlign = 'left';
    }
  }

  _idle(ctx, w, h) {
    ctx.strokeStyle = 'rgba(242,169,59,0.4)';
    ctx.beginPath();
    ctx.moveTo(0, h / 2 + 0.5);
    ctx.lineTo(w, h / 2 + 0.5);
    ctx.stroke();
  }
}

/** Спектрограмма, «живой» режим с прокруткой. */
class SpectrogramView {
  constructor(canvas) {
    this.canvas = canvas;
    this.fft = new FFT(1024);
    this.window = hannWindow(1024);
    this.off = document.createElement('canvas');
    this.off.width = SPECTRO_COLS;
    this.off.height = SPECTRO_BANDS;
    this.offCtx = this.off.getContext('2d');
    this.lastEnd = -1;
    this.columnCounter = 0;
    this._bands = this._makeBands();
    this._clear();
  }

  _makeBands() {
    const sr = 48000;
    const bins = this.fft.size >> 1;
    const binHz = sr / this.fft.size;
    const bands = [];
    for (let b = 0; b < SPECTRO_BANDS; b++) {
      const f0 = SPECTRO_MIN_HZ * Math.pow(SPECTRO_MAX_HZ / SPECTRO_MIN_HZ, b / SPECTRO_BANDS);
      const f1 = SPECTRO_MIN_HZ * Math.pow(SPECTRO_MAX_HZ / SPECTRO_MIN_HZ, (b + 1) / SPECTRO_BANDS);
      const k0 = Math.max(1, Math.floor(f0 / binHz));
      const k1 = Math.min(bins - 1, Math.max(k0 + 1, Math.ceil(f1 / binHz)));
      bands.push([k0, k1]);
    }
    return bands;
  }

  _clear() {
    this.offCtx.fillStyle = '#0c0a07';
    this.offCtx.fillRect(0, 0, SPECTRO_COLS, SPECTRO_BANDS);
  }

  reset() {
    this._clear();
    this.lastEnd = -1;
  }

  /** Добавить колонку по последним 1024 сэмплам. */
  pushColumn(samples) {
    if (!samples || samples.length < 1024) return;
    const re = new Float32Array(1024);
    const im = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) re[i] = samples[samples.length - 1024 + i] * this.window[i];
    this.fft.transform(re, im);
    const powers = new Float32Array(SPECTRO_BANDS);
    let maxLog = -12;
    for (let b = 0; b < SPECTRO_BANDS; b++) {
      const [k0, k1] = this._bands[b];
      let acc = 0;
      for (let k = k0; k <= k1; k++) acc += re[k] * re[k] + im[k] * im[k];
      const log = Math.log10(acc / (k1 - k0 + 1) + 1e-14);
      powers[b] = log;
      if (log > maxLog) maxLog = log;
    }
    this.offCtx.drawImage(this.off, -1, 0);
    for (let b = 0; b < SPECTRO_BANDS; b++) {
      const norm = clamp((powers[b] - (maxLog - 4.2)) / 4.2, 0, 1);
      const [r, g, bl] = colorFor(norm);
      this.offCtx.fillStyle = `rgb(${r},${g},${bl})`;
      this.offCtx.fillRect(SPECTRO_COLS - 1, SPECTRO_BANDS - 1 - b, 1, 1);
    }
  }

  draw() {
    const { ctx, w, h } = setupCanvas(this.canvas);
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.off, 0, 0, SPECTRO_COLS, SPECTRO_BANDS, 0, 0, w, h);
    // сетка частот
    ctx.strokeStyle = 'rgba(242,169,59,0.10)';
    ctx.fillStyle = 'rgba(242,169,59,0.45)';
    ctx.font = '9px "Cascadia Mono", Consolas, monospace';
    ctx.textBaseline = 'middle';
    for (const hz of [200, 1000, 4000, 12000]) {
      const t = Math.log(hz / SPECTRO_MIN_HZ) / Math.log(SPECTRO_MAX_HZ / SPECTRO_MIN_HZ);
      const y = h - t * h;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(w, Math.round(y) + 0.5);
      ctx.stroke();
      const label = hz >= 1000 ? hz / 1000 + ' к' : hz + '';
      ctx.fillText(label, 6, y - 7);
    }
  }
}

/** Статичная отрисовка фрагмента для демо. */
export function drawStaticWaveform(canvas, audio, sampleRate, presses = []) {
  const { ctx, w, h } = setupCanvas(canvas);
  drawScopeGrid(ctx, w, h, { labels: false });
  if (!audio || !audio.length) return;
  const n = audio.length;
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(audio[i]));
  const gain = peak > 1e-5 ? 0.82 / peak : 1;
  ctx.strokeStyle = '#f2a93b';
  ctx.lineWidth = 1;
  ctx.beginPath();
  const step = Math.max(1, Math.floor(n / w / 2));
  for (let i = 0; i < n; i += step) {
    const x = (i / n) * w;
    const y = h / 2 - clamp(audio[i] * gain, -1, 1) * (h / 2 - 4);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.strokeStyle = 'rgba(99,182,165,0.75)';
  for (const press of presses) {
    const x = (press.onsetIndex / n) * w;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  // подпись времени
  ctx.fillStyle = 'rgba(242,169,59,0.5)';
  ctx.font = '10px "Cascadia Mono", Consolas, monospace';
  const seconds = n / sampleRate;
  ctx.fillText(seconds.toFixed(1) + ' с', w - 46, h - 16);
}

/**
 * Статичная спектрограмма: вычисляет колонки по всему фрагменту.
 * @param {HTMLCanvasElement} canvas
 * @param {Float32Array} audio
 * @param {number} sampleRate
 */
export function drawStaticSpectrogram(canvas, audio, sampleRate = 48000) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  if (!audio || audio.length < 2048) return;
  const cols = Math.min(SPECTRO_COLS, Math.max(1, Math.round(audio.length / 1024)));
  const fft = new FFT(1024);
  const win = hannWindow(1024);
  const bins = fft.size >> 1;
  const binHz = sampleRate / fft.size;
  const off = document.createElement('canvas');
  off.width = cols;
  off.height = SPECTRO_BANDS;
  const octx = off.getContext('2d');
  const re = new Float32Array(1024);
  const im = new Float32Array(1024);
  const bands = [];
  for (let b = 0; b < SPECTRO_BANDS; b++) {
    const f0 = SPECTRO_MIN_HZ * Math.pow(SPECTRO_MAX_HZ / SPECTRO_MIN_HZ, b / SPECTRO_BANDS);
    const f1 = SPECTRO_MIN_HZ * Math.pow(SPECTRO_MAX_HZ / SPECTRO_MIN_HZ, (b + 1) / SPECTRO_BANDS);
    const k0 = Math.max(1, Math.floor(f0 / binHz));
    const k1 = Math.min(bins - 1, Math.max(k0 + 1, Math.ceil(f1 / binHz)));
    bands.push([k0, k1]);
  }
  const hop = Math.floor(audio.length / cols);
  for (let c = 0; c < cols; c++) {
    const start = Math.max(0, Math.min(audio.length - 1024, c * hop));
    for (let i = 0; i < 1024; i++) re[i] = audio[start + i] * win[i];
    im.fill(0);
    fft.transform(re, im);
    const powers = new Float32Array(SPECTRO_BANDS);
    let maxLog = -12;
    for (let b = 0; b < SPECTRO_BANDS; b++) {
      const [k0, k1] = bands[b];
      let acc = 0;
      for (let k = k0; k <= k1; k++) acc += re[k] * re[k] + im[k] * im[k];
      const log = Math.log10(acc / (k1 - k0 + 1) + 1e-14);
      powers[b] = log;
      if (log > maxLog) maxLog = log;
    }
    for (let b = 0; b < SPECTRO_BANDS; b++) {
      const norm = clamp((powers[b] - (maxLog - 4.2)) / 4.2, 0, 1);
      const [r, g, bl] = colorFor(norm);
      octx.fillStyle = `rgb(${r},${g},${bl})`;
      octx.fillRect(c, SPECTRO_BANDS - 1 - b, 1, 1);
    }
  }
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(off, 0, 0, cols, SPECTRO_BANDS, 0, 0, w, h);
  ctx.strokeStyle = 'rgba(242,169,59,0.10)';
  ctx.fillStyle = 'rgba(242,169,59,0.45)';
  ctx.font = '9px "Cascadia Mono", Consolas, monospace';
  for (const hz of [1000, 4000, 12000]) {
    const t = Math.log(hz / SPECTRO_MIN_HZ) / Math.log(SPECTRO_MAX_HZ / SPECTRO_MIN_HZ);
    const y = h - t * h;
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(w, y + 0.5);
    ctx.stroke();
    ctx.fillText(hz >= 1000 ? hz / 1000 + ' к' : hz + '', 6, y - 7);
  }
}

/* ------------------------- живой диспетчер отрисовки ------------------------ */

export class Visualizer {
  constructor() {
    this.scopeCanvas = document.getElementById('scope-canvas');
    this.spectroCanvas = document.getElementById('spectro-canvas');
    this.scope = this.scopeCanvas ? new ScopeView(this.scopeCanvas) : null;
    this.spectro = this.spectroCanvas ? new SpectrogramView(this.spectroCanvas) : null;
    this.engine = null;
    this.levelHosts = [];
    this.running = false;
    this._raf = null;
    this._lastSpectroEnd = -1;
    for (const id of ['level-bars', 'capture-level-bars']) {
      const host = document.getElementById(id);
      if (host) {
        host.innerHTML = '';
        for (let i = 0; i < 24; i++) host.append(document.createElement('i'));
        this.levelHosts.push(host);
      }
    }
  }

  setEngine(engine) {
    this.engine = engine;
  }

  resetSpectrogram() {
    if (this.spectro) this.spectro.reset();
  }

  start() {
    if (this.running) return;
    this.running = true;
    const loop = () => {
      if (!this.running) return;
      this._frame();
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
  }

  _frame() {
    const engine = this.engine;
    const running = engine && engine.running && engine.analyzer;
    let samples = null;
    if (running) {
      const n = Math.round(engine.sampleRate * 0.08);
      samples = engine.analyzer.getWaveform(n);
    }
    if (this.scope) this.scope.draw(samples);

    if (this.spectro) {
      if (running) {
        const end = engine.analyzer.available;
        if (this._lastSpectroEnd < 0) this._lastSpectroEnd = end;
        const step = 1024;
        let guard = 0;
        while (end - this._lastSpectroEnd >= step && guard < 4) {
          const tail = engine.analyzer.getWaveform(4096);
          if (tail && tail.length >= 1024) this.spectro.pushColumn(tail);
          this._lastSpectroEnd += step;
          guard++;
        }
        if (guard >= 4) this._lastSpectroEnd = end;
      }
      this.spectro.draw();
    }

    // индикаторы уровня
    const level = running ? engine.level : { rms: 0, peak: 0 };
    const value = clamp(level.rms * 6 + level.peak * 0.5, 0, 1);
    const barCount = this.levelHosts[0] ? this.levelHosts[0].children.length : 24;
    const active = Math.round(value * barCount);
    for (const host of this.levelHosts) {
      const children = host.children;
      for (let i = 0; i < children.length; i++) {
        children[i].classList.toggle('is-on', i < active);
        children[i].classList.toggle('is-hot', i > children.length * 0.75 && i < active);
      }
    }
  }
}
