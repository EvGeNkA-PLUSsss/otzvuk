/**
 * Клавиатура-теплокарта: показывает, сколько сэмплов накоплено для каждой
 * клавиши, подсвечивает выбранную цель и реагирует на живые нажатия.
 */
import { ROWS, keyCap, keyLabel, MODIFIER_CODES } from '../core/layouts.js';
import { clamp } from './util.js';

export class KeyboardView {
  /**
   * @param {HTMLElement} host
   * @param {{onSelect?:(code:string)=>void}} [opts]
   */
  constructor(host, opts = {}) {
    this.host = host;
    this.onSelect = opts.onSelect || (() => {});
    this.layout = 'ru';
    this.cells = new Map();
    this._build();
  }

  _build() {
    this.host.innerHTML = '';
    this.cells.clear();
    for (const row of ROWS) {
      const rowEl = document.createElement('div');
      rowEl.className = 'kbd-row';
      for (const key of row) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'kbd-key';
        btn.style.gridColumn = 'span ' + Math.round(key.w * 4);
        btn.dataset.code = key.code;
        btn.disabled = !key.trainable;
        btn.title = key.trainable ? `${keyLabel(key.code, this.layout)} · нажмите, чтобы выбрать` : keyLabel(key.code, this.layout);
        const label = document.createElement('span');
        label.className = 'kbd-key__label' + (key.code === 'Space' ? ' kbd-key__label--space' : '');
        label.textContent = key.code === 'Space' ? 'пробел' : keyCap(key.code, this.layout);
        const count = document.createElement('span');
        count.className = 'kbd-key__count';
        count.textContent = '';
        btn.append(label, count);
        if (key.trainable) {
          btn.addEventListener('click', () => this.onSelect(key.code));
        }
        rowEl.append(btn);
        this.cells.set(key.code, { btn, label, count, def: key });
      }
      this.host.append(rowEl);
    }
  }

  setLayout(layout) {
    this.layout = layout === 'en' ? 'en' : 'ru';
    for (const [code, cell] of this.cells) {
      cell.label.textContent = code === 'Space' ? 'пробел' : keyCap(code, this.layout);
      cell.btn.title = cell.def.trainable
        ? `${keyLabel(code, this.layout)} · нажмите, чтобы выбрать`
        : keyLabel(code, this.layout);
    }
  }

  /**
   * @param {object|null} preset
   * @param {{targetCode?:string|null, samplesTarget?:number}} [opts]
   */
  update(preset, opts = {}) {
    const target = opts.targetCode || null;
    const targetCount = Math.max(1, opts.samplesTarget || 8);
    for (const [code, cell] of this.cells) {
      const key = preset && preset.keys ? preset.keys[code] : null;
      const count = key ? key.samples.length : 0;
      const heat = clamp(count / targetCount, 0, 1);
      cell.btn.style.setProperty('--heat', heat.toFixed(3));
      cell.btn.classList.toggle('is-trained', count > 0);
      cell.btn.classList.toggle('is-target', code === target);
      cell.btn.classList.toggle('is-full', count >= targetCount);
      cell.count.textContent = count > 0 ? String(count) : '';
      cell.btn.setAttribute(
        'aria-label',
        `${keyLabel(code, this.layout)}: ${count} из ${targetCount} сэмплов`,
      );
      if (count >= targetCount) cell.btn.classList.add('is-full');
      else cell.btn.classList.remove('is-full');
    }
  }

  pulse(code) {
    const cell = this.cells.get(code);
    if (!cell) return;
    cell.btn.classList.remove('is-hit');
    // принудительный reflow, чтобы анимация перезапускалась
    void cell.btn.offsetWidth;
    cell.btn.classList.add('is-hit');
    clearTimeout(cell._hitTimer);
    cell._hitTimer = setTimeout(() => cell.btn.classList.remove('is-hit'), 180);
  }

  focusKey(code) {
    const cell = this.cells.get(code);
    if (cell && cell.def.trainable) cell.btn.focus({ preventScroll: true });
  }

  static isModifier(code) {
    return MODIFIER_CODES.has(code);
  }
}
