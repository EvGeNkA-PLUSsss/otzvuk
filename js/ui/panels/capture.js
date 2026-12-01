/**
 * Панель «Захват»: живой сигнал, последнее нажатие, поток событий.
 */
import { $, el, clear } from '../dom.js';
import { activePreset, state } from '../state.js';
import { keyCap, keyLabel } from '../../core/layouts.js';
import { classifyDescriptor, universalClassify } from '../../core/classifier.js';
import { formatDb, formatHz, formatMs, formatPercent, nowClock } from '../util.js';

const FEED_LIMIT = 12;

const UNIVERSAL_GLYPH = {
  space: '␣',
  enter: '⏎',
  backspace: '⌫',
  modifier: '⇧',
  letter: '·',
};

export class CapturePanel {
  constructor(ctx) {
    this.ctx = ctx;
    this.feed = [];
    this._classifyCache = { presetId: null, at: 0 };
  }

  mount() {
    $('#scope-mic-btn').addEventListener('click', () => this.ctx.actions.ensureMic());
    $('#capture-demo-btn').addEventListener('click', () => this.ctx.actions.setTab('demo'));
    $('#capture-mic-toggle').addEventListener('click', () => {
      if (state.mic.status === 'running') this.ctx.actions.stopMic();
      else this.ctx.actions.ensureMic();
    });
    $('#capture-preset-btn').addEventListener('click', () => {
      if (state.presets.length) this.ctx.actions.setTab('presets');
      else this.ctx.actions.createPresetDialog();
    });
    $('#feed-clear').addEventListener('click', () => {
      this.feed = [];
      this.renderFeed();
    });
    const sens = $('#capture-sensitivity');
    sens.value = String(state.settings.sensitivity || 1);
    sens.addEventListener('input', () => {
      const value = Number(sens.value) || 1;
      state.settings.sensitivity = value;
      this.ctx.audio?.setSensitivity(value);
      this.ctx.actions.saveSettings();
      this.renderDiagnostics();
    });
    $('#capture-calibrate').addEventListener('click', () => {
      this.ctx.audio?.resetCalibration();
      state.mic.calibrated = false;
      state.mic.latencyMs = null;
      this.ctx.toast('Нажмите 2–3 клавиши с паузой около секунды — измеряю задержку захвата.', {
        type: 'info',
        timeout: 6000,
      });
      this.renderDiagnostics();
    });
    this.ctx.on('mic', () => this.renderMicState());
    this.ctx.on('activePreset', () => {
      this.renderMicState();
      this.renderEmptyHint();
    });
    this.ctx.on('presets', () => this.renderEmptyHint());
    this.ctx.on('layout', () => this.renderFeed());
    this.ctx.on('press-queued', () => this.renderDiagnostics());
    this.ctx.on('calibration', () => this.renderDiagnostics());
    this.ctx.on('settings', () => {
      sens.value = String(state.settings.sensitivity || 1);
    });
    this.renderMicState();
    this.renderFeed();
    this.renderEmptyHint();
  }

  activate() {
    this.renderMicState();
    this.renderEmptyHint();
    this.renderFeed();
  }

  renderMicState() {
    const running = state.mic.status === 'running';
    if (running && !this._runningSince) this._runningSince = performance.now();
    if (!running) this._runningSince = null;
    const overlay = $('#scope-overlay');
    if (overlay) {
      overlay.hidden = running;
      const title = overlay.querySelector('p');
      const btn = overlay.querySelector('button');
      if (state.mic.status === 'starting') {
        title.textContent = 'Включаю микрофон…';
        btn.hidden = true;
      } else if (state.mic.status === 'error') {
        title.textContent = state.mic.error || 'Не удалось получить доступ к микрофону';
        btn.hidden = false;
        btn.textContent = 'Попробовать снова';
      } else {
        title.textContent = 'Микрофон выключен';
        btn.hidden = false;
        btn.textContent = 'Включить микрофон';
      }
    }
    const chip = $('#capture-preset-btn');
    const preset = activePreset();
    chip.textContent = preset ? preset.name : 'Выбрать пресет';
    chip.classList.toggle('is-empty', !preset);
    $('#capture-mic-toggle').classList.toggle('is-active', running);
    $('#capture-mic-toggle').textContent = running ? 'Микрофон вкл.' : 'Микрофон';
    this.renderStatusLine();
    this.renderDiagnostics();
  }

  renderStatusLine() {
    const running = state.mic.status === 'running';
    const noise = state.mic.noise || 0;
    $('#capture-noise').textContent = running && noise > 0 ? formatDb(20 * Math.log10(noise)) : '—';
    const peak = state.mic.peak || 0;
    $('#capture-peak').textContent = running && peak > 1e-4 ? formatDb(20 * Math.log10(peak)) : '—';
    $('#capture-latency').textContent = running ? formatMs(state.mic.latencyMs) : '—';
    const p = activePreset();
    $('#scope-info').textContent = `${(state.mic.sampleRate || 48000) / 1000} кГц · 80 мс${p ? ' · ' + p.name : ''}`;
    this.renderDiagnostics();
  }

  renderDiagnostics() {
    const host = $('#capture-diag');
    if (!host) return;
    const running = state.mic.status === 'running';
    const queued = state.mic.queued || 0;
    const captured = state.mic.presses || 0;
    const missed = state.mic.misses || 0;
    $('#diag-queued').textContent = String(queued);
    $('#diag-captured').textContent = String(captured);
    $('#diag-missed').textContent = String(missed);
    $('#diag-latency').textContent = running
      ? state.mic.latencyMs != null
        ? formatMs(state.mic.latencyMs)
        : 'калибровка…'
      : '—';
    $('#diag-device').textContent = running ? state.mic.deviceLabel || '—' : '—';

    const warning = $('#capture-warning');
    if (!warning) return;
    if (!running) {
      warning.hidden = true;
      this._lowLevelSince = null;
      return;
    }
    const peak = state.mic.peak || 0;
    const now = performance.now();
    if (peak < 0.004) {
      if (!this._lowLevelSince) this._lowLevelSince = now;
    } else {
      this._lowLevelSince = null;
    }
    const lowFor = this._lowLevelSince ? now - this._lowLevelSince : 0;
    const calibrated = Boolean(state.mic.calibrated) || state.mic.latencyMs != null;

    let message = '';
    let kind = 'is-info';
    if ((state.mic.samples || 0) === 0 && this._runningSince && now - this._runningSince > 1800) {
      message =
        'Браузер не получает аудиопоток от микрофона. Попробуйте выключить и включить микрофон, выбрать другое устройство в настройках или перезагрузить страницу.';
      kind = 'is-error';
    } else if (lowFor > 2500) {
      message =
        'Микрофон почти не слышит сигнал. Проверьте в настройках Windows устройство записи и уровень, поднесите микрофон ближе к клавиатуре или выберите другой микрофон в настройках приложения.';
      kind = 'is-error';
    } else if (queued >= 3 && captured === 0) {
      message =
        'Нажатия фиксируются, но щелчков не найдено. Нажмите «Калибровать задержку» и медленно нажмите 3 клавиши или увеличьте чувствительность.';
      kind = 'is-error';
    } else if (captured === 0 && queued > 0) {
      message =
        'Первое нажатие ищу в широком окне — нажмите ещё 2–3 клавиши с паузой около секунды, чтобы захват настроился на ваш микрофон.';
      kind = 'is-info';
    }
    if (!message) {
      warning.hidden = true;
      return;
    }
    warning.hidden = false;
    warning.className = 'capture-warning ' + kind;
    warning.textContent = message;
  }

  renderEmptyHint() {
    const host = $('#stamp-hint');
    if (!host) return;
    const preset = activePreset();
    if (state.mic.status !== 'running') {
      host.textContent = 'Включите микрофон, чтобы видеть распознавание в реальном времени.';
    } else if (!preset || preset.metrics.totalSamples === 0) {
      host.textContent = 'Пресет не обучен. Перейдите в «Обучение» или запустите демо.';
    } else {
      host.textContent = 'Нажимайте клавиши — здесь появится распознанная клавиша и уверенность.';
    }
  }

  onPress(press) {
    const preset = activePreset();
    let result;
    let mode = 'preset';
    if (preset && preset.metrics.totalSamples > 0) {
      result = classifyDescriptor(press.descriptor, preset);
      mode = 'preset';
    } else {
      result = universalClassify(press.descriptor);
      mode = 'universal';
    }
    const code = result.best?.code || null;
    const conf = result.confidence || 0;
    const label = mode === 'preset' ? keyLabel(code, state.layout) : result.best?.label || '—';
    const glyph =
      mode === 'preset'
        ? code === 'Space'
          ? '␣'
          : keyCap(code, state.layout) || '·'
        : UNIVERSAL_GLYPH[code] || '?';

    const stamp = $('#stamp');
    stamp.classList.remove('is-pressed');
    void stamp.offsetWidth;
    stamp.classList.add('is-pressed');
    $('#stamp-char').textContent = glyph;
    $('#stamp-label').textContent = label;
    $('#stamp-latency').textContent = formatMs(Math.max(0, press.latencyMs));
    const confHost = $('#stamp-conf');
    confHost.textContent = formatPercent(conf);
    confHost.className = 'stamp__conf ' + (conf > 0.6 ? 'is-high' : conf > 0.35 ? 'is-mid' : 'is-low');
    $('#stamp-alt').textContent = result.top
      .slice(1, 3)
      .map((t) => (mode === 'preset' ? (t.code === 'Space' ? '␣' : keyCap(t.code, state.layout)) : t.label))
      .join(' · ') || '—';

    const stats = press.stats;
    $('#stamp-stats').innerHTML = '';
    const rows = [
      ['пик', formatDb(stats.peakDb)],
      ['затухание', formatMs(stats.decayMs)],
      ['центроид', formatHz(stats.centroidHz)],
      ['низ/верх', `${Math.round(stats.lowRatio * 100)} / ${Math.round(stats.highRatio * 100)}`],
    ];
    for (const [statLabel, value] of rows) {
      $('#stamp-stats').append(
        el('div', { class: 'stamp-stat' }, [
          el('span', { text: statLabel }),
          el('strong', { text: value }),
        ]),
      );
    }
    $('#stamp-hint').textContent =
      mode === 'universal'
        ? 'Режим без обучения: определён только тип клавиши. Для символов обучите пресет.'
        : result.unknown
          ? 'Нажатие не похоже ни на одну обученную клавишу — добавьте образцы в «Обучении».'
          : `Атака найдена через ${formatMs(press.latencyMs, 1)} после события keydown.`;

    this.feed.unshift({
      code,
      glyph,
      label,
      confidence: conf,
      unknown: Boolean(result.unknown),
      latency: press.latencyMs,
      time: press.at,
      mode,
    });
    if (this.feed.length > FEED_LIMIT) this.feed.length = FEED_LIMIT;
    this.renderFeed();
    this.renderStatusLine();
  }

  onMiss(detail) {
    if (detail.reason === 'silent') {
      const hint = $('#stamp-hint');
      if (state.mic.status === 'running') {
        hint.textContent =
          'Щелчок не найден: слишком тихо, мешает шум или неверно окно задержки. Увеличьте чувствительность или нажмите «Калибровать задержку».';
      }
    }
    const reasonLabel =
      detail.reason === 'silent'
        ? 'тихий щелчок'
        : detail.reason === 'timeout'
          ? 'не дождался звука'
          : detail.reason === 'expired'
            ? 'звук уже ушёл из буфера'
            : 'сбой захвата';
    this.feed.unshift({
      miss: true,
      reason: detail.reason,
      label: 'не поймано · ' + reasonLabel,
      time: Date.now(),
      latency: 0,
      confidence: 0,
    });
    if (this.feed.length > FEED_LIMIT) this.feed.length = FEED_LIMIT;
    this.renderFeed();
    this.renderDiagnostics();
  }

  renderFeed() {
    const host = $('#capture-feed');
    if (!host) return;
    clear(host);
    if (!this.feed.length) {
      host.append(el('li', { class: 'feed-empty', text: 'Пока пусто. Нажмите клавишу — событие появится здесь.' }));
      return;
    }
    for (const item of this.feed) {
      if (item.miss) {
        host.append(
          el('li', { class: 'feed-item feed-item--miss' }, [
            el('span', { class: 'feed-time', text: nowClock(new Date(item.time)) }),
            el('span', { class: 'keycap keycap--tiny' }, [el('b', { text: '!' })]),
            el('span', { class: 'feed-main' }, [el('strong', { text: item.label })]),
            el('span', { class: 'feed-meta', text: '—' }),
          ]),
        );
        continue;
      }
      const li = el('li', { class: 'feed-item' });
      li.append(
        el('span', { class: 'feed-time', text: nowClock(new Date(item.time)) }),
        el('span', { class: 'keycap keycap--tiny' }, [el('b', { text: item.glyph || '?' })]),
        el('span', { class: 'feed-main' }, [
          el('strong', { text: item.label, class: item.unknown ? 'is-unknown' : '' }),
          el('span', { class: 'confidence-bar' }, [el('i', { style: { width: `${Math.round(item.confidence * 100)}%` } })]),
        ]),
        el('span', { class: 'feed-meta', text: formatMs(Math.max(0, item.latency)) }),
      );
      host.append(li);
    }
  }
}
