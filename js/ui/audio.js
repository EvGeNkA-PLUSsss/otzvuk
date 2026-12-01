/**
 * Захват микрофона и превращение потока в события нажатий.
 *
 * Схема: AudioWorklet → кольцевой буфер → на keydown запоминаем время →
 * ждём, пока звук доедет, ищем атаку → считаем дескриптор → событие 'press'.
 *
 * Первые 3 пойманных нажатия используются для калибровки задержки: окно
 * поиска широкое (до 1.1 с), чтобы поймать даже Bluetooth-микрофон. После
 * калибровки окно сужается вокруг измеренной задержки.
 */
import { PressAnalyzer } from '../core/analyzer.js';
import { DSP_PARAMS } from '../core/features.js';
import { median } from './util.js';

const MAX_PENDING_AGE_MS = 4000;
const CALIBRATION_PRESSES = 3;
const MAX_LATENCY_SAMPLES = 80;
const WIDE_FROM_MS = -50;
const WIDE_TO_MS = 1100;

export class AudioEngine extends EventTarget {
  constructor() {
    super();
    this.ctx = null;
    this.stream = null;
    this.node = null;
    this.mute = null;
    this.highpass = null;
    this.analyzer = null;
    this.running = false;
    this.pending = [];
    this.latencies = [];
    this.lastPair = null;
    this._offset = null;
    this._watchdog = null;
    this._deviceLabel = '';
    this._sensitivityValue = 1;
    this._lastMiss = null;
    this.stats = { queued: 0, captured: 0, missed: 0, silent: 0, timeout: 0, expired: 0 };
  }

  get sampleRate() {
    return this.ctx ? this.ctx.sampleRate : 0;
  }

  get level() {
    return this.analyzer ? this.analyzer.level : { rms: 0, peak: 0, clipping: false };
  }

  get noiseRms() {
    return this.analyzer ? this.analyzer.noiseRms : 0;
  }

  get latencyMs() {
    return this.latencies.length ? median(this.latencies) : null;
  }

  get calibrated() {
    return this.latencies.length >= CALIBRATION_PRESSES;
  }

  get deviceLabel() {
    return this._deviceLabel;
  }

  get lastMiss() {
    return this._lastMiss;
  }

  /**
   * @param {string|null} deviceId
   */
  async start(deviceId = null) {
    if (this.running) return this.info();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Браузер не даёт доступ к микрофону (нужен https:// или localhost)');
    }

    this.ctx = new (window.AudioContext || window.webkitAudioContext)({
      sampleRate: DSP_PARAMS.sampleRate,
      latencyHint: 'interactive',
    });
    await this.ctx.audioWorklet.addModule(new URL('./worklet-processor.js', import.meta.url));

    const audioConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    };
    if (deviceId) audioConstraints.deviceId = { exact: deviceId };

    const gum = (audio) => navigator.mediaDevices.getUserMedia({ audio, video: false });
    try {
      this.stream = await gum(audioConstraints);
    } catch (err) {
      if (deviceId && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')) {
        // Выбранное устройство могло исчезнуть — падаем обратно на устройство по умолчанию.
        const fallback = { ...audioConstraints };
        delete fallback.deviceId;
        this.stream = await gum(fallback);
        this._deviceLabel = 'Микрофон по умолчанию';
      } else if (
        err.name === 'OverconstrainedError' ||
        err.name === 'NotSupportedError' ||
        err.name === 'TypeError'
      ) {
        // Некоторые устройства не принимают набор ограничений — пробуем минимальные.
        this.stream = await gum(true);
      } else {
        throw err;
      }
    }

    const source = this.ctx.createMediaStreamSource(this.stream);
    // Срезаем инфранизкие шумы (гул, ветер, обработка корпуса) — они мешают
    // порогу тишины, а щелчки клавиш лежат выше 70 Гц.
    this.highpass = this.ctx.createBiquadFilter();
    this.highpass.type = 'highpass';
    this.highpass.frequency.value = 70;
    this.highpass.Q.value = 0.7;
    this.node = new AudioWorkletNode(this.ctx, 'otzvuk-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    this.mute = this.ctx.createGain();
    this.mute.gain.value = 0;
    source.connect(this.highpass);
    this.highpass.connect(this.node);
    this.node.connect(this.mute);
    this.mute.connect(this.ctx.destination);

    this.analyzer = new PressAnalyzer(this.ctx.sampleRate);
    this.node.port.onmessage = (event) => this._onChunk(event.data);
    this.node.port.onmessageerror = () => this._pressMiss('port');

    await this.ctx.resume();
    const track = this.stream.getAudioTracks()[0];
    if (track) {
      this._deviceLabel = track.label || 'Микрофон';
      track.addEventListener('ended', () => this.stop());
    }
    this.running = true;
    this._watchdog = setInterval(() => this._processPending(), 140);
    this._emitState();
    return this.info();
  }

  stop() {
    if (!this.running && !this.ctx) return;
    this.running = false;
    clearInterval(this._watchdog);
    this._watchdog = null;
    this.pending = [];
    try {
      this.stream?.getTracks().forEach((t) => t.stop());
    } catch {
      /* ignore */
    }
    try {
      this.node?.port.close();
      this.node?.disconnect();
      this.mute?.disconnect();
      this.highpass?.disconnect();
    } catch {
      /* ignore */
    }
    try {
      this.ctx?.close();
    } catch {
      /* ignore */
    }
    this.ctx = null;
    this.stream = null;
    this.node = null;
    this.mute = null;
    this.highpass = null;
    this.analyzer = null;
    this._offset = null;
    this.lastPair = null;
    this._emitState();
  }

  info() {
    return {
      running: this.running,
      sampleRate: this.sampleRate,
      deviceLabel: this._deviceLabel,
      latencyMs: this.latencyMs,
      noise: this.noiseRms,
      presses: this.stats.captured,
      misses: this.stats.missed,
      queued: this.stats.queued,
      calibrated: this.calibrated,
      calibrationLeft: Math.max(0, CALIBRATION_PRESSES - this.latencies.length),
      samples: this.analyzer ? this.analyzer.available : 0,
      level: this.level.rms,
      peak: this.level.peak,
    };
  }

  setSensitivity(value) {
    const n = Number(value);
    this._sensitivityValue = Number.isFinite(n) && n > 0 ? Math.max(0.4, Math.min(4, n)) : 1;
  }

  get sensitivity() {
    return this._sensitivityValue;
  }

  /** Сбросить калибровку задержки и попросить пользователя нажать клавиши заново. */
  resetCalibration() {
    this.latencies = [];
    this.lastPair = null;
    this.dispatchEvent(new CustomEvent('calibration', { detail: { latencyMs: null, reset: true } }));
  }

  /** Поставить keydown в очередь на распознавание. */
  queueKey({ code, key, time = performance.now() }) {
    if (!this.running || !this.analyzer) return false;
    if (!this.analyzer.available) return false;
    this.stats.queued++;
    this.pending.push({
      code,
      key,
      tPerf: time,
      retriedWide: false,
      queuedAt: performance.now(),
    });
    this.dispatchEvent(new CustomEvent('queued', { detail: { code, at: time } }));
    return true;
  }

  _onChunk(message) {
    if (!message || message.type !== 'chunk' || !this.analyzer) return;
    const { data, endFrame } = message;
    this.analyzer.push(data);
    // Оценка соответствия времени performance.now() и аудио-времени.
    const recv = performance.now() / 1000;
    const endSec = endFrame / this.ctx.sampleRate;
    const instant = recv - endSec;
    if (!Number.isFinite(instant)) return;
    this._offset = this._offset == null ? instant : this._offset * 0.85 + instant * 0.15;
    this._processPending();
  }

  _eventSampleIndex(tPerf) {
    if (this._offset == null) return null;
    return (tPerf / 1000 - this._offset) * this.ctx.sampleRate;
  }

  _processPending() {
    if (!this.analyzer || !this.ctx) return;
    const now = performance.now();
    const sensitivity = this._sensitivityValue;
    const sr = this.ctx.sampleRate;
    const learned = this.calibrated ? median(this.latencies) : null;
    const keep = [];

    for (const press of this.pending) {
      const age = now - press.queuedAt;
      if (age > MAX_PENDING_AGE_MS) {
        this._pressMiss('timeout', press.code);
        continue;
      }
      const eventIndex = this._eventSampleIndex(press.tPerf);
      if (eventIndex == null) {
        keep.push(press);
        continue;
      }

      // Главный приём: если уже есть пара «событие → атака», предсказываем
      // позицию следующей атаки по разнице времён keydown. Это работает при
      // любой абсолютной задержке (Bluetooth, USB) и не требует её знания.
      let predictedMs = null;
      if (this.lastPair) {
        const predictedOnset =
          this.lastPair.onsetIndex + ((press.tPerf - this.lastPair.tPerf) * sr) / 1000;
        predictedMs = ((predictedOnset - eventIndex) / sr) * 1000;
      }

      let search;
      if (predictedMs != null && Number.isFinite(predictedMs)) {
        search = { searchFromMs: predictedMs - 60, searchToMs: predictedMs + 95 };
      } else {
        search = { searchFromMs: WIDE_FROM_MS, searchToMs: WIDE_TO_MS };
      }

      let capture = this.analyzer.capture(eventIndex, { ...search, sensitivity });
      if (!capture.ok && capture.reason === 'pending') {
        keep.push(press);
        continue;
      }
      if (!capture.ok && predictedMs != null && !press.retriedWide && capture.reason !== 'expired') {
        // Точечный прогноз не сработал — расширяем окно вокруг него, но НЕ
        // уходим на широкий поиск: иначе можно поймать звук прошлой клавиши.
        press.retriedWide = true;
        capture = this.analyzer.capture(eventIndex, {
          searchFromMs: predictedMs - 170,
          searchToMs: predictedMs + 220,
          sensitivity,
        });
        if (!capture.ok && capture.reason === 'pending') {
          keep.push(press);
          continue;
        }
      }
      if (!capture.ok) {
        this._pressMiss(capture.reason || 'silent', press.code, capture);
        continue;
      }

      const latency = capture.latencyMs;
      const onsetIndex = eventIndex + (latency * sr) / 1000;
      this.lastPair = { tPerf: press.tPerf, onsetIndex };
      if (latency > -60 && latency < 1150) {
        if (learned != null && Math.abs(latency - learned) > 150 && press.retriedWide) {
          this.latencies = [latency];
        } else {
          this.latencies.push(latency);
          if (this.latencies.length > MAX_LATENCY_SAMPLES) this.latencies.shift();
        }
      }
      if (this.latencies.length === CALIBRATION_PRESSES) {
        this.dispatchEvent(new CustomEvent('calibration', {
          detail: { latencyMs: median(this.latencies), reset: false },
        }));
      }
      this.stats.captured++;
      this.dispatchEvent(new CustomEvent('press', {
        detail: {
          code: press.code,
          key: press.key,
          latencyMs: latency,
          peak: capture.peak,
          noise: capture.noise,
          descriptor: capture.descriptor,
          stats: capture.descriptor.stats,
          at: Date.now(),
        },
      }));
    }
    this.pending = keep;
  }

  _pressMiss(reason, code = null, capture = null) {
    this.stats.missed++;
    if (reason === 'silent') this.stats.silent++;
    else if (reason === 'timeout') this.stats.timeout++;
    else if (reason === 'expired') this.stats.expired++;
    this._lastMiss = {
      reason,
      code,
      at: Date.now(),
      peak: capture?.peak ?? null,
      threshold: capture?.threshold ?? null,
    };
    this.dispatchEvent(new CustomEvent('miss', {
      detail: { reason, code, at: Date.now(), peak: capture?.peak ?? null, threshold: capture?.threshold ?? null },
    }));
  }

  diagnostics() {
    return {
      ...this.info(),
      latencies: [...this.latencies],
      offsetSec: this._offset,
      noiseRms: this.noiseRms,
      lastMiss: this._lastMiss,
      stats: { ...this.stats },
    };
  }

  _emitState() {
    this.dispatchEvent(new CustomEvent('state', { detail: this.info() }));
  }
}
