/**
 * Панель «Расшифровка»: превращает поток нажатий в текст.
 * Режим по пресету — настоящие символы; универсальный — только типы клавиш.
 */
import { $, el, clear, toast, copyText } from '../dom.js';
import { state, activePreset, setMode } from '../state.js';
import { codeToChar, keyCap, keyLabel } from '../../core/layouts.js';
import { addSample } from '../../core/preset.js';
import { classifyDescriptor, universalClassify, OnlineClusterer } from '../../core/classifier.js';
import { formatMs, formatPercent, nowClock } from '../util.js';

const MAX_FEED = 24;
const UNIVERSAL_SYMBOL = {
  space: '␣',
  enter: '⏎',
  backspace: '⌫',
  modifier: '⇧',
  letter: '·',
};
const UNIVERSAL_CAPTION = {
  space: 'Пробел',
  enter: 'Enter',
  backspace: 'Backspace',
  modifier: 'Модификатор',
  letter: 'Буква',
};

export class DecodePanel {
  constructor(ctx) {
    this.ctx = ctx;
    this.clusterer = new OnlineClusterer();
    this.autoAdded = new Map();
    this._entryId = 0;
    this._pendingSave = null;
  }

  mount() {
    $('#decode-mode').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-mode]');
      if (!btn) return;
      if (state.mode === btn.dataset.mode) return;
      setMode(btn.dataset.mode);
      this.resetSession(true);
      this.renderAll();
    });
    $('#decode-preset-select').addEventListener('change', (event) => {
      this.ctx.actions.setActivePreset(event.target.value || null);
    });
    $('#decode-pause').addEventListener('click', () => {
      state.decode.paused = !state.decode.paused;
      this.renderAll();
    });
    $('#decode-copy').addEventListener('click', async () => {
      if (!state.decode.text) {
        toast('Пока нечего копировать — нажмите несколько клавиш.', { type: 'warn' });
        return;
      }
      const ok = await copyText(state.decode.text);
      toast(ok ? 'Текст скопирован' : 'Не удалось скопировать', { type: ok ? 'ok' : 'error' });
    });
    $('#decode-clear').addEventListener('click', () => {
      this.resetSession(true);
      toast('Расшифровка очищена');
    });
    $('#decode-autolearn').addEventListener('change', (event) => {
      state.settings.autoLearn = event.target.checked;
      this.ctx.actions.saveSettings();
    });
    $('#decode-layout').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-layout]');
      if (!btn) return;
      this.ctx.actions.setLayout(btn.dataset.layout);
    });
    this.ctx.on('layout', () => this.renderAll());
    this.ctx.on('activePreset', () => {
      this.resetSession(true);
      this.renderAll();
    });
    this.ctx.on('presets', () => this.renderAll());
    this.ctx.on('mic', () => this.renderAll());
    this.ctx.on('tick', () => {
      if (state.tab === 'decode') this.renderStats();
    });
    this.renderAll();
  }

  activate() {
    this.renderAll();
  }

  resetSession(clearText = true) {
    state.decode.entries = [];
    state.decode.presses = 0;
    state.decode.unknown = 0;
    state.decode.confidenceSum = 0;
    if (clearText) {
      state.decode.text = '';
      state.decode.tape = [];
    }
    this.autoAdded.clear();
    this.clusterer = new OnlineClusterer();
  }

  get preset() {
    return activePreset();
  }

  /* ------------------------------- события ------------------------------ */

  onPress(press) {
    if (state.decode.paused) return;
    const preset = this.preset;
    const universal = state.mode === 'universal' || !preset || preset.metrics.totalSamples === 0;
    let entry;
    if (!universal) {
      const res = classifyDescriptor(press.descriptor, preset);
      if (!res.best) return;
      entry = {
        id: ++this._entryId,
        mode: 'preset',
        code: res.best.code,
        label: keyLabel(res.best.code, state.layout),
        glyph: keyCap(res.best.code, state.layout) || (res.best.code === 'Space' ? '␣' : '·'),
        confidence: res.confidence,
        top: res.top,
        unknown: res.unknown,
        latency: press.latencyMs,
        at: press.at,
        descriptor: press.descriptor,
        corrected: null,
      };
      state.decode.presses++;
      state.decode.confidenceSum += res.confidence;
      if (res.unknown) state.decode.unknown++;
      this.maybeAutoLearn(entry, preset);
    } else {
      const res = universalClassify(press.descriptor);
      const cluster = this.clusterer.add(press.descriptor.v);
      entry = {
        id: ++this._entryId,
        mode: 'universal',
        code: res.best.code,
        label: res.best.label,
        glyph: UNIVERSAL_SYMBOL[res.best.code] || '·',
        confidence: res.confidence,
        top: res.top,
        unknown: res.unknown,
        latency: press.latencyMs,
        at: press.at,
        cluster,
        corrected: null,
      };
      state.decode.presses++;
      state.decode.confidenceSum += res.confidence;
    }
    state.decode.entries.push(entry);
    if (state.decode.entries.length > 900) {
      // Держим сессию в разумных пределах; очень длинные расшифровки лучше копировать.
      state.decode.entries.splice(0, 200);
    }
    this.rebuildText();
    this.renderAll();
  }

  onMiss() {
    /* пропуски не добавляем в текст */
  }

  maybeAutoLearn(entry, preset) {
    if (!state.settings.autoLearn || entry.unknown || entry.confidence < 0.62) return;
    const count = this.autoAdded.get(entry.code) || 0;
    if (count >= 2) return;
    this.autoAdded.set(entry.code, count + 1);
    addSample(preset, entry.code, entry.descriptor);
    this.ctx.actions.presetChanged(preset);
  }

  correctEntry(entryId, code) {
    const entry = state.decode.entries.find((e) => e.id === entryId);
    if (!entry || entry.mode !== 'preset') return;
    entry.corrected = code;
    entry.code = code;
    entry.label = keyLabel(code, state.layout);
    entry.glyph = keyCap(code, state.layout) || (code === 'Space' ? '␣' : '·');
    if (state.settings.autoLearn && this.preset) {
      addSample(this.preset, code, entry.descriptor);
      this.ctx.actions.presetChanged(this.preset);
      toast('Исправление учтено как обучающий образец', { type: 'ok' });
    }
    this.rebuildText();
    this.renderAll();
  }

  rebuildText() {
    const layout = state.layout;
    const items = [];
    for (const entry of state.decode.entries) {
      if (entry.mode === 'universal') {
        if (entry.code === 'backspace') {
          if (items.length) items.pop();
          continue;
        }
        items.push({
          char: entry.glyph,
          confidence: entry.confidence,
          unknown: entry.unknown,
          entryId: entry.id,
          universal: true,
          title: `${entry.label} · ${formatPercent(entry.confidence)}${entry.cluster ? ' · кластер #' + entry.cluster.id : ''}`,
        });
        continue;
      }
      const code = entry.corrected || entry.code;
      if (code === 'Backspace') {
        if (items.length) items.pop();
        continue;
      }
      const char = codeToChar(code, layout, false);
      if (char == null) continue;
      items.push({
        char,
        confidence: entry.confidence,
        unknown: entry.unknown,
        entryId: entry.id,
        title: `${keyLabel(code, layout)} · ${formatPercent(entry.confidence)}`,
      });
    }
    state.decode.tape = items;
    state.decode.text = items.map((x) => x.char).join('');
  }

  /* ------------------------------- рендер ------------------------------- */

  renderAll() {
    this.renderMode();
    this.renderPresetSelect();
    this.renderStatus();
    this.renderTape();
    this.renderFeed();
    this.renderStats();
    this.renderTips();
    $('#decode-autolearn').checked = Boolean(state.settings.autoLearn);
    $('#decode-pause').textContent = state.decode.paused ? 'Продолжить' : 'Пауза';
    $('#decode-pause').classList.toggle('is-active', state.decode.paused);
  }

  renderMode() {
    for (const btn of document.querySelectorAll('#decode-mode [data-mode]')) {
      btn.classList.toggle('is-active', btn.dataset.mode === state.mode);
    }
    const universal = state.mode === 'universal';
    $('#decode-preset-select').disabled = universal;
    $('#decode-feed').classList.toggle('is-universal', universal);
    for (const btn of document.querySelectorAll('#decode-layout [data-layout]')) {
      btn.classList.toggle('is-active', btn.dataset.layout === state.layout);
    }
  }

  renderPresetSelect() {
    const select = $('#decode-preset-select');
    const options = state.presets.map((p) => ({ value: p.id, label: p.name }));
    const signature = options.map((o) => o.value + o.label).join('|') + '#' + (state.activePresetId || '');
    if (select.dataset.signature !== signature) {
      select.dataset.signature = signature;
      clear(select);
      if (!options.length) select.append(el('option', { value: '', text: 'Нет пресетов' }));
      for (const option of options) select.append(el('option', { value: option.value, text: option.label }));
    }
    select.value = state.activePresetId || '';
  }

  renderStatus() {
    const host = $('#decode-status');
    if (state.mode === 'universal') {
      host.textContent = state.decode.paused ? 'Пауза' : 'Универсальный режим · типы клавиш';
      host.className = 'mono-dim is-warn';
      return;
    }
    const preset = this.preset;
    if (!preset) {
      host.textContent = 'Нет пресета';
      host.className = 'mono-dim is-warn';
    } else if (preset.metrics.totalSamples === 0) {
      host.textContent = 'Пресет пуст · обучение';
      host.className = 'mono-dim is-warn';
    } else {
      host.textContent = state.decode.paused
        ? 'Пауза'
        : `Пресет «${preset.name}» · слушаю`;
      host.className = 'mono-dim' + (state.decode.paused ? ' is-warn' : ' is-live');
    }
  }

  renderTape() {
    const host = $('#decode-tape');
    clear(host);
    const tape = state.decode.tape || [];
    if (!tape.length) {
      host.append(
        el('span', {
          class: 'tape-empty',
          text:
            state.mode === 'universal'
              ? 'Нажимайте клавиши — здесь появится лента типов: ␣ пробел, ⏎ Enter, ⌫ Backspace, ⇧ модификатор, · обычная.'
              : 'Здесь появится текст. Нажимайте клавиши или исправляйте ошибки в списке справа.',
        }),
      );
      return;
    }
    for (const item of tape) {
      const span = el('span', {
        class:
          'tape-char' +
          (item.universal ? ' is-universal' : '') +
          (item.unknown ? ' is-unknown' : item.confidence > 0.6 ? ' is-high' : item.confidence > 0.35 ? ' is-mid' : ' is-low'),
        title: item.title,
        dataset: { entry: String(item.entryId) },
      });
      span.textContent = item.char;
      host.append(span);
    }
    const cursor = el('span', { class: 'tape-caret' });
    host.append(cursor);
    requestAnimationFrame(() => {
      const screen = host.parentElement;
      if (screen) screen.scrollTop = screen.scrollHeight;
    });
  }

  renderFeed() {
    const host = $('#decode-feed');
    clear(host);
    const entries = state.decode.entries.slice(-MAX_FEED).reverse();
    if (!entries.length) {
      host.append(el('li', { class: 'feed-empty', text: 'Нажатия появятся здесь. Клик по альтернативе исправляет ошибку.' }));
      return;
    }
    for (const entry of entries) {
      const li = el('li', { class: 'decode-item' + (entry.unknown ? ' is-unknown' : '') });
      const head = el('div', { class: 'decode-item__head' }, [
        el('span', { class: 'feed-time', text: nowClock(new Date(entry.at)) }),
        el('span', { class: 'keycap keycap--tiny' }, [el('b', { text: entry.glyph })]),
        el('span', { class: 'decode-item__label', text: entry.label }),
        entry.cluster ? el('span', { class: 'tag tag--cluster', text: `#${entry.cluster.id}` }) : null,
        el('span', { class: 'decode-item__conf', text: formatPercent(entry.confidence) }),
      ]);
      const bar = el('div', { class: 'confidence-bar confidence-bar--wide' }, [
        el('i', { style: { width: `${Math.round(entry.confidence * 100)}%` } }),
      ]);
      li.append(head, bar);
      if (entry.mode === 'preset' && entry.top.length > 1) {
        const alts = el('div', { class: 'decode-alts' });
        for (const alt of entry.top.slice(0, 3)) {
          const isCurrent = alt.code === entry.code;
          const chip = el('button', {
            class: 'chip chip--alt' + (isCurrent ? ' is-active' : ''),
            type: 'button',
            title: `Уверенность ${formatPercent(alt.confidence)} · клик — исправить`,
            onclick: () => {
              if (!isCurrent) this.correctEntry(entry.id, alt.code);
            },
          }, [el('b', { text: keyCap(alt.code, state.layout) || '·' }), el('span', { text: formatPercent(alt.confidence) })]);
          alts.append(chip);
        }
        li.append(alts);
      }
      li.append(el('span', { class: 'decode-item__meta', text: `задержка ${formatMs(Math.max(0, entry.latency))}` }));
      host.append(li);
    }
  }

  renderStats() {
    const host = $('#decode-stats');
    clear(host);
    const d = state.decode;
    const avg = d.presses ? d.confidenceSum / d.presses : null;
    const stats = [
      ['нажатий', String(d.presses)],
      ['средняя уверенность', avg == null ? '—' : formatPercent(avg)],
      ['неуверенных', String(d.unknown)],
      ['символов', String((d.tape || []).length)],
      ['пропущено', String(state.mic.misses || 0)],
    ];
    for (const [label, value] of stats) {
      host.append(el('div', { class: 'decode-stat' }, [el('span', { text: label }), el('strong', { text: value })]));
    }
  }

  renderTips() {
    const host = $('#decode-tips');
    clear(host);
    if (state.mode === 'universal') {
      host.append(
        el('strong', { text: 'Универсальный режим' }),
        el('span', {
          text: ' работает без обучения на любой клавиатуре, но различает только тип клавиши. Чтобы читать текст, обучите пресет: «Обучение» → быстрая калибровка по фразе.',
        }),
      );
      return;
    }
    const preset = this.preset;
    if (!preset) {
      host.append(el('span', { text: 'Выберите или создайте пресет, чтобы расшифровывать символы. Можно начать с демо-режима.' }));
    } else if (preset.metrics.totalSamples === 0) {
      host.append(el('span', { text: 'Пресет пока пуст — перейдите в «Обучение» и наберите образцы.' }));
    } else {
      host.append(
        el('strong', { text: 'Подсказка: ' }),
        el('span', {
          text: 'клик по альтернативе в списке исправляет символ. Если включено «автообучение», уверенные нажатия и исправления сразу добавляются в пресет.',
        }),
      );
    }
  }
}
