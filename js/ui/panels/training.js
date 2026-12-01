/**
 * Обучение пресета: по клавишам и по фразе.
 * Любое нажатие подписывается фактическим event.code, поэтому ошибки в тексте
 * не портят разметку — фраза нужна только для удобного покрытия.
 */
import { $, $$, el, clear } from '../dom.js';
import { toast, openModal } from '../dom.js';
import { state, activePreset } from '../state.js';
import {
  TRAINABLE_CODES,
  TRAINABLE_KEYS,
  keyLabel,
  keyCap,
  textToCodes,
  trainingPhrases,
} from '../../core/layouts.js';
import { addSample, finalizePreset, missingKeys, presetSummary, removeLastSample } from '../../core/preset.js';
import { presetHealth } from '../../core/classifier.js';
import { formatRelative } from '../util.js';
import { KeyboardView } from '../keyboard.js';

const NEXT_DELAY_MS = 420;

export class TrainingPanel {
  constructor(ctx) {
    this.ctx = ctx;
    this.preset = null;
    this.keyboard = null;
    this.metricsStale = true;
    this.health = null;
    this._evaluating = false;
    this._nextTimer = null;
    this._lastFeedback = null;
    this.phrase = null;
    this._boundKeyHandler = (event) => this.keyboard?.pulse(event.detail.code);
  }

  mount() {
    this.keyboard = new KeyboardView($('#train-keyboard'), {
      onSelect: (code) => this.selectKey(code),
    });
    this.keyboard.setLayout(state.layout);

    $('#train-mode').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-mode]');
      if (!btn) return;
      this.setMode(btn.dataset.mode);
    });

    $('#train-new-preset').addEventListener('click', () => this.ctx.actions.createPresetDialog());
    $('#train-quick').addEventListener('click', () => {
      if (!this.preset) {
        toast('Сначала создайте пресет — нажмите «Новый пресет».', { type: 'warn' });
        return;
      }
      this.setMode('phrase');
      if (state.mic.status !== 'running') this.ctx.actions.ensureMic();
      toast('Печатайте фразу — образцы добавляются автоматически', { type: 'ok' });
      this.keyboard.focusKey(state.training.targetCode);
    });
    $('#train-evaluate').addEventListener('click', () => this.evaluate());
    $('#train-next-key').addEventListener('click', () => this.stepKey(1));
    $('#train-prev-key').addEventListener('click', () => this.stepKey(-1));
    $('#train-clear-key').addEventListener('click', () => this.clearCurrentKey());
    $('#train-undo').addEventListener('click', () => this.undoCurrentKey());
    $('#train-samples-target').addEventListener('input', (event) => {
      state.settings.samplesTarget = Number(event.target.value);
      $('#train-samples-target-value').textContent = event.target.value;
      this.renderAll();
      this.ctx.actions.saveSettings();
    });
    $('#train-phrase-chips').addEventListener('click', (event) => {
      const chip = event.target.closest('[data-phrase]');
      if (!chip) return;
      state.training.phraseId = chip.dataset.phrase;
      this.resetPhrase();
      this.renderPhraseMode();
    });
    $('#train-phrase-reset').addEventListener('click', () => {
      this.resetPhrase();
      this.renderPhraseMode();
    });
    $('#train-phrase-custom').addEventListener('input', (event) => {
      state.training.customPhrase = event.target.value;
      state.training.phraseId = 'custom';
      this.resetPhrase();
      this.renderPhraseMode();
      this.ctx.actions.saveSettings();
    });
    $('#train-preset-select').addEventListener('change', (event) => {
      this.ctx.actions.setActivePreset(event.target.value || null);
    });
    $('#train-enable-mic').addEventListener('click', () => this.ctx.actions.ensureMic());
    $('#train-preset-select').addEventListener('click', () => this.renderPresetSelect());

    this.ctx.on('mic', () => this.renderMicBanner());
    this.ctx.on('activePreset', () => {
      this.syncPreset();
      this.renderAll();
    });
    this.ctx.on('presets', () => {
      this.syncPreset();
      this.renderAll();
    });
    this.ctx.on('layout', () => {
      this.keyboard.setLayout(state.layout);
      this.renderAll();
    });
    this.ctx.on('settings', () => this.renderAll());
    this.ctx.bus.addEventListener('key-down', this._boundKeyHandler);
    this.ctx.on('tick', () => {
      if (state.tab === 'training') this.renderCaptureHint();
    });

    this.syncPreset();
    this.resetPhrase();
    this.renderAll();
  }

  activate() {
    this.syncPreset();
    this.renderAll();
    if (this.preset) {
      // Автовыбор цели, если текущая не подходит.
      const key = this.preset.keys[state.training.targetCode];
      const count = key ? key.samples.length : 0;
      if (count >= this.target) this.stepKey(1);
    }
  }

  deactivate() {
    clearTimeout(this._nextTimer);
  }

  get target() {
    return Math.max(1, Number(state.settings.samplesTarget) || 8);
  }

  syncPreset() {
    const preset = activePreset();
    if (this.preset !== preset) {
      this.preset = preset;
      this.health = null;
      this.metricsStale = true;
    }
  }

  /* ------------------------------- рендер ------------------------------- */

  renderAll() {
    this.syncPreset();
    this.renderPresetSelect();
    this.renderSummary();
    this.renderMicBanner();
    this.renderKeyboard();
    this.renderCoverage();
    this.renderKeysMode();
    this.renderPhraseMode();
    this.renderQuality();
    if (this.preset) {
      this.keyboard.update(this.preset, {
        targetCode: state.training.targetCode,
        samplesTarget: this.target,
      });
    }
  }

  renderPresetSelect() {
    const select = $('#train-preset-select');
    if (!select) return;
    const current = state.activePresetId || '';
    const options = state.presets.map((p) => {
      const s = presetSummary(p);
      return { value: p.id, label: `${p.name} · ${s.trained} кл.` };
    });
    const signature = options.map((o) => o.value + o.label).join('|') + '#' + current;
    if (select.dataset.signature !== signature) {
      select.dataset.signature = signature;
      clear(select);
      if (!options.length) select.append(el('option', { value: '', text: 'Нет пресетов' }));
      for (const option of options) {
        select.append(el('option', { value: option.value, text: option.label }));
      }
    }
    select.value = current;
  }

  renderSummary() {
    const host = $('#train-summary');
    clear(host);
    if (!this.preset) {
      host.append(el('span', { class: 'pill pill--ghost', text: 'Пресет не выбран' }));
      return;
    }
    const summary = presetSummary(this.preset);
    host.append(
      el('span', { class: 'pill', text: `${summary.trained} клавиш` }),
      el('span', { class: 'pill', text: `${summary.total} сэмплов` }),
      el('span', { class: summary.loo == null ? 'pill pill--ghost' : 'pill pill--accent', text: summary.loo == null ? 'LOO: —' : `LOO: ${summary.loo}%` }),
      el('span', { class: 'pill pill--ghost', text: `обновлён ${formatRelative(this.preset.updatedAt)}` }),
    );
  }

  renderMicBanner() {
    const banner = $('#train-mic-banner');
    if (!banner) return;
    const running = state.mic.status === 'running';
    banner.hidden = running;
    this.renderCaptureHint();
  }

  renderCaptureHint() {
    const host = $('#train-capture-hint');
    if (!host) return;
    if (state.mic.status !== 'running') {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    const queued = state.mic.queued || 0;
    const captured = state.mic.presses || 0;
    const missed = state.mic.misses || 0;
    const latency = state.mic.latencyMs;
    if (queued === 0 && captured === 0) {
      host.hidden = true;
      return;
    }
    if (captured === 0 && queued >= 3) {
      host.className = 'capture-hint-line is-warn';
      host.textContent =
        `Нажатия есть (${queued}), но ни один щелчок не пойман. Проверьте микрофон и чувствительность, затем нажмите «Калибровать задержку» на вкладке «Захват».`;
      return;
    }
    host.className = 'capture-hint-line';
    if (captured === 0 && queued > 0) {
      host.textContent = `Поймано ${captured} из ${queued}. Нажмите ещё пару клавиш с паузой около секунды — захват настроится на задержку микрофона.`;
    } else if (latency == null) {
      host.textContent = `Захват: поймано ${captured} из ${queued} · задержка ещё калибруется`;
    } else {
      host.textContent = `Захват: поймано ${captured} из ${queued} · пропущено ${missed} · задержка ${Math.round(latency)} мс`;
    }
  }

  renderKeyboard() {
    this.keyboard.setLayout(state.layout);
    if (this.preset) {
      this.keyboard.update(this.preset, {
        targetCode: state.training.targetCode,
        samplesTarget: this.target,
      });
    } else {
      this.keyboard.update(null, { targetCode: null, samplesTarget: this.target });
    }
  }

  renderCoverage() {
    if (!this.preset) {
      $('#train-coverage-label').textContent = '0%';
      $('#train-coverage-bar').style.width = '0%';
      $('#train-coverage-hint').textContent = 'Создайте пресет, чтобы начать обучение.';
      return;
    }
    const missing = missingKeys(this.preset, this.target);
    const total = TRAINABLE_CODES.length;
    let collected = 0;
    for (const code of TRAINABLE_CODES) {
      const count = this.preset.keys[code]?.samples.length || 0;
      collected += Math.min(count, this.target);
    }
    const goal = total * this.target;
    const percent = Math.round((collected / goal) * 100);
    $('#train-coverage-label').textContent = `${percent}%`;
    $('#train-coverage-bar').style.width = `${percent}%`;
    if (!missing.length) {
      $('#train-coverage-hint').textContent = `Набрано ${collected} из ${goal} сэмплов — все клавиши готовы. Можно оценить точность и переходить к расшифровке.`;
    } else {
      const needs = missing.reduce((acc, key) => acc + key.need, 0);
      $('#train-coverage-hint').textContent = `Набрано ${collected} из ${goal} сэмплов. Осталось ${missing.length} клавиш и ${needs} нажатий до цели «${this.target} на клавишу».`;
    }
  }

  renderKeysMode() {
    const mode = state.training.mode === 'keys';
    $('#train-keys-mode').hidden = !mode;
    $('#train-phrase-mode').hidden = mode;
    $$('#train-mode [data-mode]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.mode === state.training.mode);
    });
    if (!mode) return;

    const code = state.training.targetCode;
    const key = this.preset?.keys?.[code] || null;
    const count = key ? key.samples.length : 0;
    $('#train-target-char').textContent = code === 'Space' ? '␣' : keyCap(code, state.layout);
    $('#train-target-name').textContent = keyLabel(code, state.layout);
    $('#train-target-count').textContent = `${count} / ${this.target}`;
    $('#train-target-bar').style.width = `${Math.min(100, (count / this.target) * 100)}%`;
    $('#train-samples-target-value').textContent = String(this.target);
    const range = $('#train-samples-target');
    if (Number(range.value) !== this.target) range.value = String(Math.min(15, Math.max(2, this.target)));

    if (!this.preset) {
      $('#train-target-hint').textContent = 'Сначала создайте или выберите пресет.';
    } else if (count >= this.target) {
      $('#train-target-hint').textContent = 'Норма для этой клавиши набрана. Можно перейти к следующей.';
    } else {
      $('#train-target-hint').textContent = `Нажмите клавишу «${keyLabel(code, state.layout)}» ${this.target - count} раз(а). Каждое нажатие добавляет образец.`;
    }
    this.renderFeedback();
  }

  renderPhraseMode() {
    if (state.training.mode !== 'phrase') return;
    const chips = $('#train-phrase-chips');
    const phrases = trainingPhrases(state.layout);
    clear(chips);
    for (const phrase of phrases) {
      chips.append(
        el('button', {
          class: 'chip' + (state.training.phraseId === phrase.id ? ' is-active' : ''),
          type: 'button',
          dataset: { phrase: phrase.id },
          text: phrase.title,
        }),
      );
    }
    chips.append(
      el('button', {
        class: 'chip' + (state.training.phraseId === 'custom' ? ' is-active' : ''),
        type: 'button',
        dataset: { phrase: 'custom' },
        text: 'Своя фраза',
      }),
    );
    $('#train-phrase-custom-wrap').hidden = state.training.phraseId !== 'custom';
    const custom = $('#train-phrase-custom');
    if (custom && custom.value !== (state.training.customPhrase || '')) {
      custom.value = state.training.customPhrase || '';
    }
    this.renderPhrase();
    this.renderPhraseStatus();
  }

  getPhraseText() {
    if (state.training.phraseId === 'custom') return state.training.customPhrase || '';
    const phrases = trainingPhrases(state.layout);
    return phrases.find((p) => p.id === state.training.phraseId)?.text || phrases[0].text;
  }

  renderPhrase() {
    const text = this.getPhraseText();
    const codes = this.phrase?.text === text ? this.phrase.codes : textToCodes(text, state.layout).codes;
    if (!this.phrase || this.phrase.text !== text) this.resetPhrase();
    const host = $('#train-phrase-text');
    clear(host);
    if (!text) {
      host.append(el('span', { class: 'muted', text: 'Введите фразу для тренировки.' }));
      return;
    }
    const marks = state.training.phraseMarks;
    const pos = state.training.phrasePos;
    for (let i = 0; i < text.length; i++) {
      const span = el('span', { class: 'phrase-char' });
      span.textContent = text[i] === ' ' ? '\u00a0' : text[i];
      if (text[i] === '\n') span.textContent = '⏎';
      if (i < pos) span.classList.add(marks[i] === true ? 'is-ok' : marks[i] === false ? 'is-bad' : 'is-done');
      else if (i === pos) span.classList.add('is-current');
      host.append(span);
    }
  }

  renderPhraseStatus() {
    const text = this.getPhraseText();
    const codes = textToCodes(text, state.layout).codes;
    const pos = state.training.phrasePos;
    const host = $('#train-phrase-status');
    if (!text) {
      host.textContent = 'Фраза пустая.';
      return;
    }
    if (pos >= codes.length) {
      host.innerHTML = 'Фраза пройдена. <strong>Сбросьте прогресс</strong> или печатайте дальше — сэмплы продолжают копиться.';
    } else {
      host.textContent = `${pos} / ${codes.length} · следующая клавиша: ${keyLabel(codes[pos], state.layout)}`;
    }
  }

  renderFeedback() {
    const host = $('#train-keys-feedback');
    clear(host);
    const fb = this._lastFeedback;
    if (!fb) {
      host.append(el('span', { class: 'muted', text: 'Здесь появится отклик на нажатие.' }));
      return;
    }
    const children = [
      el('span', { class: 'dot ' + (fb.suspicious ? 'dot--warn' : 'dot--ok') }),
      el('span', { text: `добавлен образец «${keyLabel(fb.code, state.layout)}» · ${fb.count} / ${this.target}` }),
    ];
    if (fb.suspicious) children.push(el('span', { class: 'tag tag--warn', text: 'звук не похож на остальные' }));
    host.append(...children);
  }

  renderQuality() {
    const host = $('#train-quality');
    clear(host);
    if (!this.preset) {
      host.append(el('p', { class: 'muted', text: 'Нет активного пресета.' }));
      return;
    }
    const summary = presetSummary(this.preset);
    const health = this.health;
    const grid = el('div', { class: 'quality-grid' });
    const tile = (label, value, hint) =>
      el('div', { class: 'quality-tile' }, [
        el('span', { class: 'quality-tile__label', text: label }),
        el('strong', { class: 'quality-tile__value', text: value }),
        hint ? el('span', { class: 'quality-tile__hint', text: hint }) : null,
      ]);
    grid.append(
      tile(
        'LOO-точность',
        health?.loo ? `${Math.round(health.loo.accuracy * 100)}%` : summary.loo != null ? `${summary.loo}%` : '—',
        this.metricsStale && summary.loo != null ? 'оценка устарела — пересчитайте' : 'проверка по одному образцу',
      ),
      tile('Клавиш', String(summary.trained), `из ${TRAINABLE_KEYS.length}`),
      tile('Сэмплов', String(summary.total), `в среднем ${summary.trained ? (summary.total / summary.trained).toFixed(1) : '0'} на клавишу`),
      tile('Покрытие', `${summary.coverage}%`, 'клавиш имеют образцы'),
    );
    host.append(grid);
    if (health?.loo?.perKey) {
      const worst = health.worstKeys;
      if (worst.length) {
        const list = el('div', { class: 'worst-keys' }, [
          el('span', { class: 'worst-keys__title', text: 'Слабые клавиши' }),
          ...worst.map((k) =>
            el('span', { class: 'tag' }, [
              el('b', { text: keyLabel(k.code, state.layout) }),
              document.createTextNode(` ${Math.round(k.accuracy * 100)}%`),
            ]),
          ),
        ]);
        host.append(list);
      }
    } else if (this.metricsStale && summary.total > 0) {
      host.append(el('p', { class: 'muted small', text: 'Оценка точности устарела — нажмите «Оценить точность».' }));
    }
  }

  /* ------------------------------- действия ------------------------------ */

  setMode(mode) {
    state.training.mode = mode === 'phrase' ? 'phrase' : 'keys';
    this.resetPhrase();
    this.renderAll();
    if (state.training.mode === 'phrase' && state.mic.status !== 'running') {
      this.ctx.actions.ensureMic();
    }
  }

  selectKey(code) {
    const def = TRAINABLE_KEYS.find((k) => k.code === code);
    if (!def) return;
    state.training.targetCode = code;
    state.training.mode = 'keys';
    this.renderAll();
    this.keyboard.focusKey(code);
  }

  stepKey(direction) {
    if (!this.preset) {
      $('#train-target-hint').textContent = 'Сначала создайте пресет.';
      return;
    }
    const codes = TRAINABLE_CODES;
    const current = codes.indexOf(state.training.targetCode);
    for (let offset = 1; offset <= codes.length; offset++) {
      const idx = (current + direction * offset + codes.length * 2) % codes.length;
      const code = codes[idx];
      const count = this.preset.keys[code]?.samples.length || 0;
      if (count < this.target) {
        state.training.targetCode = code;
        this.renderAll();
        return;
      }
    }
    toast('Все клавиши набраны до цели — можно оценивать точность.', { type: 'ok' });
    this.stepToFirstMissing();
  }

  stepToFirstMissing() {
    if (!this.preset) return;
    const code = TRAINABLE_CODES.find((c) => (this.preset.keys[c]?.samples.length || 0) < this.target);
    if (code && code !== state.training.targetCode) {
      state.training.targetCode = code;
      this.renderAll();
    }
  }

  async clearCurrentKey() {
    if (!this.preset) return;
    const code = state.training.targetCode;
    const key = this.preset.keys[code];
    if (!key) {
      toast('Для этой клавиши ещё нет сэмплов.');
      return;
    }
    const res = await openModal({
      title: 'Очистить клавишу?',
      message: `Будут удалены все ${key.samples.length} сэмплов клавиши «${keyLabel(code, state.layout)}».`,
      confirmText: 'Удалить',
      danger: true,
    });
    if (!res.confirmed) return;
    delete this.preset.keys[code];
    this.preset.updatedAt = new Date().toISOString();
    this.metricsStale = true;
    this.health = null;
    this.ctx.actions.presetChanged(this.preset);
    this.renderAll();
  }

  undoCurrentKey() {
    if (!this.preset) return;
    const code = state.training.targetCode;
    if (removeLastSample(this.preset, code)) {
      this.metricsStale = true;
      this.health = null;
      this.ctx.actions.presetChanged(this.preset);
      this.renderAll();
      toast('Последний сэмпл удалён.');
    }
  }

  resetPhrase() {
    state.training.phrasePos = 0;
    state.training.phraseMarks = [];
    const text = this.getPhraseText();
    const codes = textToCodes(text, state.layout);
    this.phrase = { text, codes: codes.codes };
  }

  /* ----------------------------- события -------------------------------- */

  onPress(press) {
    if (!this.preset) {
      if (!this._warnedNoPreset) {
        this._warnedNoPreset = true;
        toast('Сначала создайте пресет — нажмите «Новый пресет».', { type: 'warn' });
      }
      return;
    }
    const code = press.code;
    if (!TRAINABLE_CODES.includes(code)) return;
    try {
      const result = addSample(this.preset, code, {
        v: press.descriptor.v,
        stats: press.descriptor.stats,
      });
      this.metricsStale = true;
      this.health = null;
      this._lastFeedback = { code, count: result.count, suspicious: result.suspicious };
      state.training.sessionAdded++;
      this.ctx.actions.presetChanged(this.preset);
      this.renderAll();

      if (state.training.mode === 'phrase') {
        this.advancePhrase(code);
      }

      const targetCount = this.preset.keys[state.training.targetCode]?.samples.length || 0;
      if (state.settings.autoAdvance && state.training.mode === 'keys' && targetCount >= this.target) {
        clearTimeout(this._nextTimer);
        this._nextTimer = setTimeout(() => this.stepKey(1), NEXT_DELAY_MS);
      }
    } catch (err) {
      toast('Не удалось добавить образец: ' + err.message, { type: 'error' });
    }
  }

  advancePhrase(code) {
    const codes = this.phrase?.codes || [];
    if (!codes.length) return;
    if (state.training.phrasePos < codes.length) {
      const expected = codes[state.training.phrasePos];
      state.training.phraseMarks[state.training.phrasePos] = expected === code;
      state.training.phrasePos++;
      this.renderPhrase();
      this.renderPhraseStatus();
    }
  }

  async evaluate() {
    if (!this.preset || this._evaluating) return;
    if (this.preset.metrics.totalSamples < 6) {
      toast('Слишком мало образцов для оценки — наберите хотя бы по 2 на клавишу.', { type: 'warn' });
      return;
    }
    this._evaluating = true;
    const btn = $('#train-evaluate');
    btn.disabled = true;
    btn.textContent = 'Считаю…';
    await new Promise((r) => setTimeout(r, 30));
    try {
      finalizePreset(this.preset, { loo: true });
      this.health = presetHealth(this.preset);
      this.metricsStale = false;
      this.ctx.actions.presetChanged(this.preset, { immediate: true });
      this.renderSummary();
      this.renderQuality();
      const loo = this.health.loo ? Math.round(this.health.loo.accuracy * 100) : null;
      toast(loo == null ? 'Оценка готова, но данных пока мало.' : `Оценка готова: LOO-точность ${loo}%`, {
        type: loo != null && loo >= 60 ? 'ok' : 'warn',
      });
    } catch (err) {
      toast('Ошибка оценки: ' + err.message, { type: 'error' });
    } finally {
      this._evaluating = false;
      btn.disabled = false;
      btn.textContent = 'Оценить точность';
    }
  }
}
