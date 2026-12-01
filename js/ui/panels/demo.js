/**
 * Панель «Демо»: проверка всего тракта на синтетической клавиатуре.
 * Здесь тот же конвейер, что и с микрофоном: кольцевой буфер, поиск атаки,
 * дескриптор, kNN. Нужен, чтобы можно было посмотреть систему без звукозаписи.
 */
import { $, el, clear, toast } from '../dom.js';
import { state } from '../state.js';
import { synthesizePreset, simulateSession, textToCodes } from '../../core/synth.js';
import { TRAINABLE_CODES, trainingPhrases, codeToChar, keyCap, keyLabel } from '../../core/layouts.js';
import { drawStaticWaveform, drawStaticSpectrogram } from '../visualizer.js';
import { formatMs, formatPercent } from '../util.js';

const SAMPLE_CHOICES = [4, 6, 8, 10, 12];

export class DemoPanel {
  constructor(ctx) {
    this.ctx = ctx;
    this.running = false;
    this._lastResult = null;
  }

  mount() {
    this.renderControls();
    $('#demo-run').addEventListener('click', () => this.run());
    $('#demo-samples').addEventListener('change', () => {
      state.demo.samplesPerKey = Number($('#demo-samples').value);
    });
    $('#demo-phrase').addEventListener('change', () => {
      state.demo.phraseId = $('#demo-phrase').value;
    });
    $('#demo-clear').addEventListener('click', () => {
      state.demo.result = null;
      state.demo.status = 'idle';
      this.renderResults();
      this.renderStatus();
    });
    this.ctx.on('layout', () => this.renderControls());
    this.renderStatus();
    this.renderResults();
  }

  activate() {
    this.renderControls();
    this.renderStatus();
    this.renderResults();
  }

  renderControls() {
    const samples = $('#demo-samples');
    if (samples && !samples.options.length) {
      for (const n of SAMPLE_CHOICES) samples.append(el('option', { value: n, text: `${n} на клавишу` }));
      samples.value = String(state.demo.samplesPerKey);
    }
    const phrase = $('#demo-phrase');
    const phrases = trainingPhrases(state.layout);
    const signature = phrases.map((p) => p.id + p.title).join('|');
    if (phrase.dataset.signature !== signature) {
      phrase.dataset.signature = signature;
      clear(phrase);
      for (const item of phrases) phrase.append(el('option', { value: item.id, text: item.title }));
      phrase.value = state.demo.phraseId;
    }
  }

  renderStatus() {
    const host = $('#demo-status');
    if (!host) return;
    host.className = 'demo-status';
    if (this.running) {
      host.classList.add('is-busy');
      host.textContent = state.demo.status === 'training' ? 'Собираю синтетический пресет…' : 'Прогоняю фразу через тракт…';
    } else if (state.demo.error) {
      host.classList.add('is-error');
      host.textContent = state.demo.error;
    } else if (state.demo.status === 'done') {
      host.classList.add('is-done');
      host.textContent = 'Тест завершён';
    } else {
      host.textContent = 'Готово к запуску';
    }
  }

  async run() {
    if (this.running) return;
    this.running = true;
    state.demo.error = null;
    state.demo.status = 'training';
    $('#demo-run').disabled = true;
    $('#demo-run').textContent = 'Считаю…';
    this.renderStatus();
    await new Promise((r) => requestAnimationFrame(() => r()));
    try {
      const layout = state.layout;
      const samplesPerKey = Number(state.demo.samplesPerKey) || 8;
      const phrase = trainingPhrases(layout).find((p) => p.id === state.demo.phraseId) || trainingPhrases(layout)[0];
      const preset = synthesizePreset({
        name: `Демо: синтетика · ${samplesPerKey} сэмплов`,
        layout,
        samplesPerKey,
        seed: 7,
        profileSeed: 1,
        codes: TRAINABLE_CODES,
        lowpassHz: 11000,
      });
      // сохраняем демо-пресет, чтобы он был виден в списке пресетов
      preset.device = { ...(preset.device || {}), label: 'Синтетический генератор', synthetic: true };
      const existing = state.presets.find((p) => p.device?.synthetic && p.name.startsWith('Демо:'));
      if (existing) {
        preset.id = existing.id;
        preset.createdAt = existing.createdAt;
        this.ctx.actions.replacePreset(preset);
      } else {
        this.ctx.actions.addPreset(preset, { silent: true });
      }
      state.demo.presetId = preset.id;
      await new Promise((r) => requestAnimationFrame(() => r()));
      state.demo.status = 'running';
      this.renderStatus();
      const { codes } = textToCodes(phrase.text, layout);
      const simulation = simulateSession(preset, codes, {
        seed: 23,
        inputLatencyMs: 52,
        gapMinMs: 115,
        gapMaxMs: 200,
        lowpassHz: 11000,
        noiseAmp: 0.0018,
        profileSeed: 1,
        layout,
      });
      const results = simulation.results;
      const predictedChar = (code) => (code === 'Backspace' ? '·' : codeToChar(code, layout, false) ?? '·');
      const decoded = results.map((r) => (r.predicted ? predictedChar(r.predicted) : '·')).join('');
      const expected = [...phrase.text];
      const marks = results.map((r, i) => (r.predicted ? expected[i] === predictedChar(r.predicted) : false));
      state.demo.result = {
        preset,
        simulation,
        phraseText: phrase.text,
        decoded,
        expected: phrase.text,
        marks,
        samplesPerKey,
        layout,
        at: Date.now(),
      };
      state.demo.status = 'done';
      this.ctx.actions.presetChanged(preset, { immediate: true });
      this.renderResults();
      toast(
        `Демо готово: точность ${formatPercent(simulation.accuracy)} на ${simulation.detected} нажатиях`,
        { type: simulation.accuracy > 0.7 ? 'ok' : 'warn' },
      );
    } catch (err) {
      console.error(err);
      state.demo.error = 'Ошибка демо: ' + err.message;
      state.demo.status = 'error';
      toast(state.demo.error, { type: 'error' });
    } finally {
      this.running = false;
      $('#demo-run').disabled = false;
      $('#demo-run').textContent = 'Запустить тест';
      this.renderStatus();
    }
  }

  renderResults() {
    const result = state.demo.result;
    this.renderMetrics(result);
    this.renderTranscript(result);
    this.renderTable(result);
    this.renderConfusions(result);
    if (result) {
      const audio = result.simulation.stream.audio;
      drawStaticWaveform($('#demo-scope'), audio, 48000, result.simulation.stream.presses);
      drawStaticSpectrogram($('#demo-spectro'), audio, 48000);
    } else {
      for (const id of ['#demo-scope', '#demo-spectro']) {
        const canvas = $(id);
        if (!canvas) continue;
        const ctx2d = canvas.getContext('2d');
        ctx2d.clearRect(0, 0, canvas.width, canvas.height);
      }
    }
  }

  renderMetrics(result) {
    const host = $('#demo-metrics');
    if (!host) return;
    clear(host);
    if (!result) {
      host.append(el('p', { class: 'muted', text: 'Запустите тест — здесь появятся цифры.' }));
      return;
    }
    const sim = result.simulation;
    const loo = result.preset.metrics.loo;
    const tiles = [
      ['Точность распознавания', formatPercent(sim.accuracy), `${sim.detected} из ${sim.total} нажатий`],
      ['LOO пресета', loo == null ? '—' : formatPercent(loo), 'перекрёстная проверка'],
      ['Выученная задержка', sim.learnedLatencyMs == null ? '—' : formatMs(sim.learnedLatencyMs), 'выравнивание по атаке'],
      ['Время расчёта', Math.round(sim.elapsedMs) + ' мс', `${sim.durationMs.toFixed(1)} с синтетики`],
    ];
    for (const [label, value, hint] of tiles) {
      host.append(
        el('div', { class: 'demo-metric' }, [
          el('span', { class: 'demo-metric__label', text: label }),
          el('strong', { class: 'demo-metric__value', text: value }),
          el('span', { class: 'demo-metric__hint', text: hint }),
        ]),
      );
    }
  }

  renderTranscript(result) {
    const host = $('#demo-transcript');
    if (!host) return;
    clear(host);
    if (!result) return;
    const expectedLine = el('div', { class: 'transcript-line' }, [el('span', { class: 'transcript-label', text: 'фраза' })]);
    const decodedLine = el('div', { class: 'transcript-line' }, [el('span', { class: 'transcript-label', text: 'распознано' })]);
    const expectedChars = [...result.expected];
    const decodedChars = [...result.decoded];
    for (let i = 0; i < expectedChars.length; i++) {
      expectedLine.append(el('span', { class: 'transcript-char', text: expectedChars[i] === ' ' ? '\u00a0' : expectedChars[i] }));
      const ok = result.marks[i];
      decodedLine.append(
        el('span', {
          class: 'transcript-char ' + (ok ? 'is-ok' : 'is-bad'),
          title: ok ? 'верно' : `ожидалось «${expectedChars[i]}»`,
          text: decodedChars[i] === ' ' ? '\u00a0' : decodedChars[i] ?? '·',
        }),
      );
    }
    host.append(expectedLine, decodedLine);
  }

  renderTable(result) {
    const host = $('#demo-table');
    if (!host) return;
    clear(host);
    if (!result) return;
    const rows = result.simulation.results.slice(0, 18);
    const table = el('table', { class: 'data-table' });
    const head = el('tr');
    for (const title of ['клавиша', 'распознано', 'уверенность', 'задержка']) head.append(el('th', { text: title }));
    table.append(el('thead', {}, [head]));
    const body = el('tbody');
    for (const row of rows) {
      const ok = row.predicted === row.code;
      const tr = el('tr', { class: ok ? 'is-ok' : 'is-bad' });
      tr.append(
        el('td', {}, [el('span', { class: 'keycap keycap--tiny' }, [el('b', { text: keyCap(row.code, result.layout) || '␣' })])]),
        el('td', {}, [el('span', { class: 'keycap keycap--tiny' }, [el('b', { text: row.predicted ? keyCap(row.predicted, result.layout) || '␣' : '?' })])]),
        el('td', { text: row.predicted ? formatPercent(row.confidence) : '—' }),
        el('td', { text: row.latencyMs == null ? '—' : formatMs(row.latencyMs) }),
      );
      body.append(tr);
    }
    table.append(body);
    host.append(table);
  }

  renderConfusions(result) {
    const host = $('#demo-confusion');
    if (!host) return;
    clear(host);
    if (!result) return;
    const list = [...result.simulation.confusion.entries()]
      .filter(([key]) => {
        const [a, b] = key.split('→');
        return a !== b;
      })
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);
    if (!list.length) {
      host.append(el('span', { class: 'muted', text: 'Ошибок нет — все нажатия распознаны верно.' }));
      return;
    }
    host.append(el('span', { class: 'muted small', text: 'Частые путаницы: ' }));
    for (const [pair, count] of list) {
      const [a, b] = pair.split('→');
      host.append(el('span', { class: 'tag tag--warn', text: `${keyLabel(a, result.layout)} → ${keyLabel(b, result.layout)} ×${count}` }));
    }
  }
}
