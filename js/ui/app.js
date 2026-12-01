/**
 * Точка входа интерфейса: состояние, микрофон, вкладки, связывание панелей.
 */
import { $, $$, toast, openModal } from './dom.js';
import { debounce, clamp, nowClock, formatMs, formatDb } from './util.js';
import {
  state,
  bus,
  on,
  emit,
  setTab as setTabState,
  setLayout as setLayoutState,
  setMode as setModeState,
  setActivePreset as setActivePresetState,
  setMic,
  activePreset,
  bumpPresets,
  DEFAULT_SETTINGS,
} from './state.js';
import * as store from './store.js';
import { AudioEngine } from './audio.js';
import { Visualizer } from './visualizer.js';
import { DSP_PARAMS } from '../core/features.js';
import {
  createPreset,
  refreshPresetStats,
} from '../core/preset.js';
import { computeNorm, invalidatePreset } from '../core/classifier.js';
import { MODIFIER_CODES } from '../core/layouts.js';
import { CapturePanel } from './panels/capture.js';
import { TrainingPanel } from './panels/training.js';
import { DecodePanel } from './panels/decode.js';
import { PresetsPanel } from './panels/presets.js';
import { DemoPanel } from './panels/demo.js';

const TABS = ['capture', 'training', 'decode', 'presets', 'demo', 'help'];
const CAPTURE_TABS = new Set(['capture', 'training', 'decode']);
const TAB_LABELS = {
  capture: 'Захват',
  training: 'Обучение',
  decode: 'Расшифровка',
  presets: 'Пресеты',
  demo: 'Демо',
  help: 'Справка',
};

const audio = new AudioEngine();
const visualizer = new Visualizer();
const panels = {};

let booted = false;
let micStarting = false;
let persistPreset = null;
let saveSettingsDebounced = null;

/* ------------------------------- контекст ------------------------------- */

const ctx = {
  state,
  bus,
  on,
  emit,
  toast,
  audio,
  actions: {
    ensureMic,
    stopMic,
    setTab,
    setLayout,
    setMode,
    setActivePreset,
    createPresetDialog,
    presetChanged,
    replacePreset,
    addPreset,
    deletePreset,
    saveSettings,
    openSettings,
    requestRender: () => emit('presets', state.presets),
  },
};

/* -------------------------------- запуск -------------------------------- */

boot();

async function boot() {
  if (location.protocol === 'file:') {
    const blocker = $('#boot-blocker');
    if (blocker) {
      blocker.hidden = false;
      blocker.querySelector('.boot-blocker__text').textContent =
        'Страница открыта как файл, поэтому браузер запретит доступ к микрофону. Запустите start.bat (или python run.py) — откроется http://localhost, где всё работает.';
    }
  }

  wireTopbar();
  wireNav();
  createMiniMeter();
  buildSettings();

  const savedSettings = await store.loadKV('settings', null);
  if (savedSettings && typeof savedSettings === 'object') {
    state.settings = { ...DEFAULT_SETTINGS, ...savedSettings };
  }
  state.layout = state.settings.layout === 'en' ? 'en' : 'ru';
  state.settings.samplesTarget = clamp(Number(state.settings.samplesTarget) || 8, 2, 15);
  state.settings.sensitivity = clamp(Number(state.settings.sensitivity) || 1, 0.4, 3);

  const presets = await store.loadPresets();
  state.presets = (presets || []).map((preset) => {
    const keys = preset.keys || {};
    for (const key of Object.values(keys)) {
      if (!key.samples) continue;
      for (const sample of key.samples) {
        if (!(sample.v instanceof Float32Array)) sample.v = Float32Array.from(sample.v || []);
      }
    }
    return { ...preset, _runtime: null };
  });
  for (const preset of state.presets) refreshPresetStats(preset);

  const savedActive = state.settings.activePresetId;
  state.activePresetId = state.presets.some((p) => p.id === savedActive)
    ? savedActive
    : state.presets[0]?.id || null;
  state.settings.activePresetId = state.activePresetId;

  const dismissed = await store.loadKV('onboarding-dismissed', false);
  const banner = $('#onboarding');
  if (banner) banner.dataset.dismissed = dismissed ? 'true' : 'false';

  persistPreset = debounce((preset) => {
    store.savePreset(preset).then(() => {
      emit('preset-saved', preset);
      updateHeader();
    });
  }, 500);
  saveSettingsDebounced = debounce(() => {
    store.saveKV('settings', {
      ...state.settings,
      layout: state.layout,
      activePresetId: state.activePresetId,
      tab: state.tab,
    });
  }, 400);

  panels.capture = new CapturePanel(ctx);
  panels.training = new TrainingPanel(ctx);
  panels.decode = new DecodePanel(ctx);
  panels.presets = new PresetsPanel(ctx);
  panels.demo = new DemoPanel(ctx);
  for (const panel of Object.values(panels)) panel.mount();

  audio.setSensitivity(state.settings.sensitivity);
  visualizer.setEngine(audio);
  visualizer.start();
  wireAudio();
  wireKeyboard();
  setInterval(tick, 250);

  const initialTab = TABS.includes(state.settings.tab) ? state.settings.tab : 'capture';
  setTab(initialTab, { silent: true });
  updateHeader();
  updateOnboarding();
  if (savedSettings) {
    store.requestPersistence();
  }
  booted = true;
  document.body.dataset.ready = '1';
  // Небольшой отладочный доступ: используется UI-тестами и консолью разработчика.
  window.__OTZVUK__ = { state, panels, ctx, audio, emit };
}

/* ------------------------------ верхняя панель --------------------------- */

function wireTopbar() {
  $('#mic-toggle').addEventListener('click', () => {
    if (state.mic.status === 'running') stopMic();
    else ensureMic();
  });
  $('#active-preset-chip').addEventListener('click', () => setTab('presets'));
  $('#settings-btn').addEventListener('click', () => openSettings());
  $('#onboarding-create').addEventListener('click', () => createPresetDialog());
  $('#onboarding-demo').addEventListener('click', () => setTab('demo'));
  $('#onboarding-close').addEventListener('click', () => {
    const banner = $('#onboarding');
    if (banner) {
      banner.hidden = true;
      banner.dataset.dismissed = 'true';
    }
    store.saveKV('onboarding-dismissed', true);
  });
}

function wireNav() {
  for (const btn of $$('.nav-item')) {
    btn.addEventListener('click', () => setTab(btn.dataset.tab));
  }
}

function createMiniMeter() {
  const host = $('#mini-meter');
  if (!host) return;
  host.innerHTML = '';
  for (let i = 0; i < 10; i++) host.append(document.createElement('i'));
}

function buildSettings() {
  /* модалка настроек строится при открытии */
}

/* -------------------------------- вкладки -------------------------------- */

function setTab(tab, { silent = false } = {}) {
  if (!TABS.includes(tab)) return;
  const prev = state.tab;
  if (prev === tab) {
    panels[tab]?.activate?.();
    return;
  }
  if (prev && panels[prev]) panels[prev].deactivate?.();
  setTabState(tab);
  state.settings.tab = tab;
  for (const btn of $$('.nav-item')) btn.classList.toggle('is-active', btn.dataset.tab === tab);
  for (const panel of $$('.panel')) panel.hidden = panel.dataset.panel !== tab;
  panels[tab]?.activate?.();
  if (!silent) saveSettingsDebounced();
  updateHeader();
  if (!silent && CAPTURE_TABS.has(tab) && state.mic.status !== 'running' && tab !== 'capture') {
    // жест пользователя: можно сразу попросить микрофон
    ensureMic();
  }
  if (tab === 'capture') captureTick();
}

/* -------------------------------- микрофон ------------------------------- */

async function ensureMic() {
  if (state.mic.status === 'running' || micStarting) return true;
  micStarting = true;
  setMic({ status: 'starting', error: null });
  let retryDefault = false;
  try {
    const info = await audio.start(state.settings.micDeviceId || null);
    audio.setSensitivity(state.settings.sensitivity);
    setMic({
      status: 'running',
      error: null,
      deviceLabel: info.deviceLabel,
      sampleRate: info.sampleRate,
      latencyMs: info.latencyMs,
      noise: info.noise,
      calibrated: audio.calibrated,
      calibrationLeft: info.calibrationLeft,
      samples: 0,
      queued: 0,
      misses: 0,
      level: 0,
      peak: 0,
    });
    visualizer.resetSpectrogram();
    if (info.sampleRate !== DSP_PARAMS.sampleRate) {
      toast(
        `Микрофон открылся на ${info.sampleRate} Гц вместо ${DSP_PARAMS.sampleRate} Гц — пресеты могут быть несовместимы.`,
        { type: 'warn', timeout: 7000 },
      );
    } else {
      toast(`Микрофон включён: ${info.deviceLabel || 'устройство по умолчанию'}`, { type: 'ok' });
    }
    updateHeader();
    return true;
  } catch (err) {
    console.error(err);
    if (state.settings.micDeviceId && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')) {
      // Выбранное устройство исчезло — возвращаемся к микрофону по умолчанию.
      state.settings.micDeviceId = null;
      saveSettings();
      audio.stop();
      retryDefault = true;
    } else {
      const message = micErrorMessage(err);
      setMic({ status: 'error', error: message });
      toast(message, { type: 'error', timeout: 7000 });
      updateHeader();
      audio.stop();
      return false;
    }
  } finally {
    micStarting = false;
  }
  if (retryDefault) {
    toast('Выбранный микрофон недоступен — включаю устройство по умолчанию.', { type: 'warn' });
    return ensureMic();
  }
  return false;
}

/** Список доступных микрофонов (подписи появляются после разрешения доступа). */
async function listAudioInputs() {
  try {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((device) => device.kind === 'audioinput')
      .map((device, index) => ({
        value: device.deviceId,
        label: device.label || `Микрофон ${index + 1}`,
      }));
  } catch {
    return [];
  }
}

function micErrorMessage(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Доступ к микрофону запрещён. Разрешите его в настройках браузера для localhost и попробуйте снова.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'Микрофон не найден. Подключите микрофон или проверьте устройство записи в системе.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Микрофон занят другим приложением. Закройте программы записи и попробуйте снова.';
  }
  if (name === 'OverconstrainedError') {
    return 'Микрофон не поддерживает нужный формат записи.';
  }
  return 'Не удалось включить микрофон: ' + (err?.message || 'неизвестная ошибка');
}

function stopMic() {
  audio.stop();
  setMic({ status: 'idle', error: null, level: 0, peak: 0 });
  visualizer.resetSpectrogram();
  updateHeader();
  toast('Микрофон выключен');
}

/* ------------------------------- обработчики ----------------------------- */

function wireAudio() {
  audio.addEventListener('press', (event) => {
    const press = event.detail;
    state.lastPress = press;
    const info = audio.info();
    state.mic.presses = info.presses;
    state.mic.queued = info.queued;
    state.mic.misses = info.misses;
    state.mic.calibrated = info.calibrated;
    state.mic.latencyMs = info.latencyMs;
    const panel = panels[state.tab];
    if (panel && typeof panel.onPress === 'function') panel.onPress(press);
    updateHeader();
  });
  audio.addEventListener('miss', (event) => {
    const info = audio.info();
    state.mic.misses = info.misses;
    state.mic.queued = info.queued;
    const panel = panels[state.tab];
    if (panel && typeof panel.onMiss === 'function') panel.onMiss(event.detail);
  });
  audio.addEventListener('queued', () => {
    state.mic.queued = audio.info().queued;
    emit('press-queued');
  });
  audio.addEventListener('calibration', (event) => {
    const latency = event.detail?.latencyMs;
    state.mic.calibrated = audio.calibrated;
    state.mic.latencyMs = latency;
    state.mic.calibrationLeft = Math.max(0, 3 - audio.latencies.length);
    if (Number.isFinite(latency) && latency != null) {
      toast(`Задержка захвата измерена: ${Math.round(latency)} мс`, { type: 'ok' });
    }
    emit('calibration', event.detail);
  });
  audio.addEventListener('state', () => updateHeader());
}

function wireKeyboard() {
  window.addEventListener('keydown', (event) => {
    if (event.repeat) return;
    if (document.querySelector('dialog[open]')) return;
    const target = event.target;
    if (target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    emit('key-down', { code: event.code });
    if (state.mic.status !== 'running') return;
    if (!CAPTURE_TABS.has(state.tab)) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (MODIFIER_CODES.has(event.code)) return;
    if (event.code === 'Tab') return;
    if (event.code === 'Space') event.preventDefault();
    audio.queueKey({ code: event.code, key: event.key, time: performance.now() });
  });
}

/* --------------------------------- тик ----------------------------------- */

function tick() {
  if (!booted) return;
  if (state.mic.status === 'running' && audio.running) {
    const level = audio.level;
    const info = audio.info();
    state.mic.level = level.rms;
    state.mic.peak = level.peak;
    state.mic.noise = audio.noiseRms;
    state.mic.latencyMs = audio.latencyMs;
    state.mic.sampleRate = audio.sampleRate;
    state.mic.presses = info.presses;
    state.mic.queued = info.queued;
    state.mic.misses = info.misses;
    state.mic.calibrated = info.calibrated;
    state.mic.calibrationLeft = info.calibrationLeft;
    state.mic.samples = info.samples;
    updateMiniMeter();
    updateStatusRail();
    emit('tick');
    if (state.tab === 'capture') captureTick();
  } else if (state.mic.status !== 'running') {
    updateMiniMeter();
  }
}

function captureTick() {
  const panel = panels.capture;
  if (panel && typeof panel.renderStatusLine === 'function') panel.renderStatusLine();
}

/* -------------------------------- header --------------------------------- */

function updateHeader() {
  const preset = activePreset();
  const name = $('#active-preset-name');
  if (name) name.textContent = preset ? preset.name : 'Нет пресета';
  const chip = $('#active-preset-chip');
  if (chip) chip.classList.toggle('is-empty', !preset);

  const btn = $('#mic-toggle');
  if (btn) {
    const running = state.mic.status === 'running';
    const starting = state.mic.status === 'starting';
    btn.classList.toggle('is-on', running);
    btn.classList.toggle('is-busy', starting);
    const label = btn.querySelector('.mic-label');
    if (label) {
      label.textContent = running ? 'Микрофон включён' : starting ? 'Включаю…' : 'Включить микрофон';
    }
    btn.title = running ? 'Выключить микрофон' : 'Включить микрофон';
  }
  const statusText = $('#status-mic-text');
  if (statusText) {
    statusText.textContent =
      state.mic.status === 'running' ? 'микрофон включён' : state.mic.status === 'error' ? 'нет доступа' : 'выключен';
  }
  updateStatusRail();
  updateOnboarding();
}

function updateMiniMeter() {
  const host = $('#mini-meter');
  if (!host) return;
  const running = state.mic.status === 'running';
  const value = running ? clamp(state.mic.level * 7 + state.mic.peak * 0.4, 0, 1) : 0;
  const active = Math.round(value * host.children.length);
  for (let i = 0; i < host.children.length; i++) {
    host.children[i].classList.toggle('is-on', i < active);
    host.children[i].classList.toggle('is-hot', i > host.children.length * 0.72 && i < active);
  }
}

function updateStatusRail() {
  const latency = $('#status-latency');
  if (latency) latency.textContent = state.mic.status === 'running' ? formatMs(state.mic.latencyMs) : '—';
  const noise = $('#status-noise');
  if (noise) {
    noise.textContent =
      state.mic.status === 'running' && state.mic.noise > 0
        ? formatDb(20 * Math.log10(state.mic.noise)) 
        : '—';
  }
  const rate = $('#status-rate');
  if (rate) rate.textContent = state.mic.sampleRate ? `${state.mic.sampleRate / 1000} кГц` : '—';
  const keys = $('#status-keys');
  if (keys) {
    const preset = activePreset();
    keys.textContent = preset ? `${preset.metrics.trainedKeys || Object.keys(preset.keys).length} кл.` : '—';
  }
  const dot = $('#status-dot');
  if (dot) {
    dot.className =
      'status-dot ' +
      (state.mic.status === 'running' ? 'is-on' : state.mic.status === 'starting' ? 'is-busy' : state.mic.status === 'error' ? 'is-error' : '');
  }
}

function updateOnboarding() {
  const banner = $('#onboarding');
  if (!banner) return;
  const dismissed = banner.dataset.dismissed === 'true';
  banner.hidden = dismissed || state.presets.length > 0 || Boolean(state.settings.activePresetId);
}

/* ------------------------------- настройки ------------------------------- */

async function openSettings() {
  const inputs = await listAudioInputs();
  const micOptions = [{ value: '', label: 'По умолчанию (система)' }, ...inputs];
  const res = await openModal({
    title: 'Настройки',
    fields: [
      {
        name: 'micDevice',
        label: 'Микрофон',
        type: 'select',
        options: micOptions,
        value: state.settings.micDeviceId || '',
        hint: 'Если клавиатура не слышна — проверьте, что выбран нужный микрофон и его уровень в системе.',
      },
      {
        name: 'layout',
        label: 'Раскладка подписей и вывода',
        type: 'select',
        options: [
          { value: 'ru', label: 'Русская (ЙЦУКЕН)' },
          { value: 'en', label: 'Английская (QWERTY)' },
        ],
        value: state.layout,
      },
      {
        name: 'samplesTarget',
        label: 'Цель сэмплов на клавишу',
        type: 'number',
        value: String(state.settings.samplesTarget),
        hint: 'Больше сэмплов — выше точность, но дольше обучение. Оптимум 8–10.',
      },
      {
        name: 'autoAdvance',
        label: 'Авто-переход к следующей клавише при обучении',
        type: 'checkbox',
        value: state.settings.autoAdvance,
      },
      {
        name: 'autoLearn',
        label: 'Автообучение при расшифровке',
        type: 'checkbox',
        value: state.settings.autoLearn,
        hint: 'Уверенные нажатия и исправления добавляются в пресет на лету.',
      },
      {
        name: 'sensitivity',
        label: 'Чувствительность захвата (0.5–3)',
        type: 'number',
        value: String(state.settings.sensitivity),
        hint: 'Выше — ловит более тихие щелчки, но может реагировать на шум. То же самое есть на вкладке «Захват».',
      },
    ],
    confirmText: 'Применить',
  });
  if (!res.confirmed) return;
  const values = res.values;
  const newDevice = String(values.micDevice || '');
  const deviceChanged = newDevice !== (state.settings.micDeviceId || '');
  state.settings.micDeviceId = newDevice || null;
  state.settings.samplesTarget = clamp(Number(values.samplesTarget) || 8, 2, 15);
  state.settings.sensitivity = clamp(Number(values.sensitivity) || 1, 0.4, 3);
  state.settings.autoAdvance = Boolean(values.autoAdvance);
  state.settings.autoLearn = Boolean(values.autoLearn);
  audio.setSensitivity(state.settings.sensitivity);
  if (values.layout !== state.layout) setLayout(values.layout);
  saveSettings();
  emit('settings', state.settings);
  for (const panel of Object.values(panels)) panel.activate?.();
  if (deviceChanged && state.mic.status === 'running') {
    stopMic();
    setTimeout(() => ensureMic(), 200);
  }
  toast('Настройки сохранены', { type: 'ok' });
}

/* ------------------------------- действия -------------------------------- */

function presetChanged(preset, { immediate = false } = {}) {
  try {
    preset.norm = computeNorm(preset);
    invalidatePreset(preset);
    refreshPresetStats(preset);
  } catch (err) {
    console.warn('Не удалось пересчитать пресет', err);
  }
  if (immediate) {
    persistPreset.cancel();
    store.savePreset(preset).then(() => {
      emit('preset-saved', preset);
      updateHeader();
    });
  } else if (persistPreset) {
    persistPreset(preset);
  }
  emit('preset-changed', preset);
  updateHeader();
}

function addPreset(preset, { silent = false } = {}) {
  if (!preset || state.presets.some((p) => p.id === preset.id)) return;
  state.presets.unshift(preset);
  store.savePreset(preset);
  if (!state.activePresetId && !silent) setActivePreset(preset.id, { silent: true });
  bumpPresets();
  updateHeader();
  updateOnboarding();
}

function replacePreset(preset) {
  const idx = state.presets.findIndex((p) => p.id === preset.id);
  if (idx >= 0) state.presets[idx] = preset;
  else state.presets.unshift(preset);
  store.savePreset(preset);
  bumpPresets();
  updateHeader();
}

function deletePreset(id) {
  const preset = state.presets.find((p) => p.id === id);
  if (!preset) return;
  state.presets = state.presets.filter((p) => p.id !== id);
  store.removePreset(id);
  if (state.activePresetId === id) {
    const next = state.presets[0]?.id || null;
    state.activePresetId = next;
    emit('activePreset', next);
  }
  bumpPresets();
  updateHeader();
  updateOnboarding();
  saveSettings();
}

function setActivePreset(id, { silent = false } = {}) {
  const next = state.presets.some((p) => p.id === id) ? id : null;
  if (state.activePresetId === next) return;
  setActivePresetState(next);
  state.settings.activePresetId = next;
  saveSettings();
  updateHeader();
  updateOnboarding();
  if (!silent) {
    const preset = activePreset();
    if (preset) {
      if (preset.device?.synthetic) {
        toast(
          'Это демо-пресет с синтетической клавиатуры. Для реального микрофона обучите свой пресет.',
          { type: 'warn', timeout: 6000 },
        );
      } else {
        toast(`Активный пресет: ${preset.name}`);
      }
    }
  }
}

function setLayout(layout) {
  setLayoutState(layout);
  state.settings.layout = state.layout;
  saveSettings();
  emit('settings', state.settings);
}

function setMode(mode) {
  setModeState(mode);
}

function saveSettings() {
  if (saveSettingsDebounced) saveSettingsDebounced();
}

async function createPresetDialog() {
  const count = state.presets.length + 1;
  const res = await openModal({
    title: 'Новый пресет',
    message: 'Пресет хранит акустические образцы нажатий вашей клавиатуры. Имя поможет отличить его от других.',
    fields: [
      { name: 'name', label: 'Название', value: `Моя клавиатура ${count}`, placeholder: 'Например: Logitech MX Keys' },
      {
        name: 'layout',
        label: 'Раскладка подписей',
        type: 'select',
        options: [
          { value: 'ru', label: 'Русская (ЙЦУКЕН)' },
          { value: 'en', label: 'Английская (QWERTY)' },
        ],
        value: state.layout,
      },
    ],
    confirmText: 'Создать и обучать',
  });
  if (!res.confirmed) return;
  const name = String(res.values.name || '').trim() || `Моя клавиатура ${count}`;
  const preset = createPreset({ name: name.slice(0, 80), layout: res.values.layout || state.layout });
  preset.device = { label: state.mic.deviceLabel || 'Микрофон браузера' };
  addPreset(preset, { silent: true });
  setActivePreset(preset.id, { silent: true });
  setTab('training');
  toast('Пресет создан — обучите клавиши', { type: 'ok' });
  if (state.mic.status !== 'running') ensureMic();
  panels.training?.activate?.();
}

/* ------------------------------ прочее ----------------------------------- */

window.addEventListener('error', (event) => {
  console.error(event.error || event.message);
  if (booted) toast('Внутренняя ошибка: ' + (event.message || 'см. консоль'), { type: 'error' });
});
window.addEventListener('unhandledrejection', (event) => {
  console.error(event.reason);
  if (booted) toast('Ошибка: ' + (event.reason?.message || 'см. консоль'), { type: 'error' });
});

window.addEventListener('resize', () => {
  emit('resize');
});

// Небольшая задержка обновления приветствия, чтобы панели успели отрисоваться.
setTimeout(() => {
  updateHeader();
}, 600);

export { audio, panels, ctx };
