/** Глобальное состояние и шина событий. Никакого DOM — только данные. */

export const bus = new EventTarget();

export function on(type, handler) {
  bus.addEventListener(type, handler);
  return () => bus.removeEventListener(type, handler);
}

export function emit(type, detail) {
  bus.dispatchEvent(new CustomEvent(type, { detail }));
}

export const DEFAULT_SETTINGS = Object.freeze({
  layout: 'ru',
  samplesTarget: 8,
  autoLearn: false,
  sensitivity: 1,
  autoAdvance: true,
  activePresetId: null,
  tab: 'capture',
  micDeviceId: null,
});

export const state = {
  ready: false,
  bootError: null,
  tab: 'capture',
  layout: 'ru',
  mode: 'preset', // режим расшифровки: preset | universal
  presets: [],
  activePresetId: null,
  settings: { ...DEFAULT_SETTINGS },
  mic: {
    status: 'idle', // idle | starting | running | error
    error: null,
    deviceLabel: '',
    sampleRate: 0,
    level: 0,
    peak: 0,
    noise: 0,
    latencyMs: null,
    presses: 0,
    misses: 0,
  },
  training: {
    active: false,
    mode: 'keys',
    targetCode: 'KeyA',
    phraseId: 'letters',
    customPhrase: '',
    phrasePos: 0,
    phraseMarks: [],
    feedback: null,
    autoAdvance: true,
    sessionAdded: 0,
    evaluating: false,
  },
  decode: {
    paused: false,
    text: '',
    entries: [],
    presses: 0,
    unknown: 0,
    confidenceSum: 0,
    clusterer: null,
    lastError: null,
  },
  demo: {
    status: 'idle', // idle | training | running | done | error
    error: null,
    result: null,
    presetId: null,
    samplesPerKey: 8,
    phraseId: 'letters',
    profileSeed: 1,
    lastRunAt: null,
  },
  lastPress: null,
  presetsRevision: 0,
};

export function activePreset() {
  return state.presets.find((p) => p.id === state.activePresetId) || null;
}

export function setTab(tab) {
  state.tab = tab;
  emit('tab', tab);
}

export function setLayout(layout) {
  state.layout = layout === 'en' ? 'en' : 'ru';
  state.settings.layout = state.layout;
  emit('layout', state.layout);
}

export function setMode(mode) {
  state.mode = mode === 'universal' ? 'universal' : 'preset';
  emit('mode', state.mode);
}

export function setMic(patch) {
  Object.assign(state.mic, patch);
  emit('mic', state.mic);
}

export function setActivePreset(id) {
  state.activePresetId = id;
  emit('activePreset', id);
}

export function bumpPresets() {
  state.presetsRevision++;
  emit('presets', state.presets);
}
