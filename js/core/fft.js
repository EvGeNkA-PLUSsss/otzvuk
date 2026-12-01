/**
 * Быстрое преобразование Фурье (radix-2, по месту).
 * Используется и в анализе нажатий, и в отрисовке спектрограммы.
 */
export class FFT {
  /** @param {number} size степень двойки */
  constructor(size) {
    if (!Number.isInteger(size) || size < 2 || (size & (size - 1)) !== 0) {
      throw new Error(`FFT: размер должен быть степенью двойки, получено ${size}`);
    }
    this.size = size;
    const bits = Math.log2(size);
    this.rev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    const half = size / 2;
    this.cos = new Float32Array(half);
    this.sin = new Float32Array(half);
    for (let i = 0; i < half; i++) {
      const a = (-2 * Math.PI * i) / size;
      this.cos[i] = Math.cos(a);
      this.sin[i] = Math.sin(a);
    }
  }

  /**
   * Прямое преобразование. Массивы изменяются на месте.
   * @param {Float32Array} re
   * @param {Float32Array} im
   */
  transform(re, im) {
    const n = this.size;
    const { rev, cos, sin } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let base = 0; base < n; base += len) {
        for (let j = 0; j < half; j++) {
          const k = j * step;
          const c = cos[k];
          const s = sin[k];
          const i0 = base + j;
          const i1 = i0 + half;
          const ar = re[i1] * c - im[i1] * s;
          const ai = re[i1] * s + im[i1] * c;
          re[i1] = re[i0] - ar;
          im[i1] = im[i0] - ai;
          re[i0] += ar;
          im[i0] += ai;
        }
      }
    }
  }
}

/** Оконная функция Ханна заданной длины (кэшируется вызывающей стороной). */
export function hannWindow(size) {
  const w = new Float32Array(size);
  for (let i = 0; i < size; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
  return w;
}

/** Амплитудный спектр мощности (первые size/2 бинов) для вещественного сигнала. */
export function powerSpectrum(fft, window, windowFn, out) {
  const n = fft.size;
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  for (let i = 0; i < n; i++) re[i] = (i < window.length ? window[i] : 0) * windowFn[i];
  fft.transform(re, im);
  const bins = n >> 1;
  const dst = out || new Float32Array(bins);
  for (let k = 0; k < bins; k++) dst[k] = re[k] * re[k] + im[k] * im[k];
  return dst;
}
