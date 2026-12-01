/** Мелкие утилиты, независимые от DOM. */

export function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}

export function median(values) {
  if (!values || !values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function percentile(values, q) {
  if (!values || !values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return s[lo];
  return s[lo] * (1 - (pos - lo)) + s[hi] * (pos - lo);
}

export function debounce(fn, wait = 300) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
  wrapped.flush = (...args) => {
    clearTimeout(timer);
    fn(...args);
  };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}

export function formatMs(ms, digits = 0) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  return ms.toFixed(digits) + ' мс';
}

export function formatDb(v) {
  if (v == null || !Number.isFinite(v)) return '—';
  return v.toFixed(1) + ' дБ';
}

export function formatHz(hz) {
  if (!Number.isFinite(hz)) return '—';
  if (hz >= 1000) return (hz / 1000).toFixed(2) + ' кГц';
  return Math.round(hz) + ' Гц';
}

export function formatPercent(v, digits = 0) {
  if (v == null || !Number.isFinite(v)) return '—';
  return (v * 100).toFixed(digits) + '%';
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return bytes + ' Б';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' КБ';
  return (bytes / (1024 * 1024)).toFixed(1) + ' МБ';
}

export function formatRelative(iso) {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '—';
  const diff = Date.now() - t;
  if (diff < 60_000) return 'только что';
  if (diff < 3_600_000) return Math.round(diff / 60_000) + ' мин назад';
  if (diff < 86_400_000) return Math.round(diff / 3_600_000) + ' ч назад';
  const d = new Date(t);
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

export function nowClock(date = new Date()) {
  return date.toLocaleTimeString('ru-RU', { hour12: false });
}

export function uid() {
  return 'id_' + Math.random().toString(36).slice(2, 10);
}

export function safeNumber(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
