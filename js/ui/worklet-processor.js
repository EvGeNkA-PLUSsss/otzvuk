/**
 * AudioWorklet-процессор: отдаёт в основной поток блоки по 1024 сэмпла
 * и указывает абсолютный номер последнего сэмпла — по нему мы привязываем
 * события клавиатуры к звуку.
 */
const CHUNK = 1024;

class OtzvukCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(CHUNK);
    this._fill = 0;
  }

  process(inputs) {
    const input = inputs[0];
    const channel = input && input[0];
    if (channel && channel.length) {
      let i = 0;
      while (i < channel.length) {
        const n = Math.min(channel.length - i, CHUNK - this._fill);
        this._buf.set(channel.subarray(i, i + n), this._fill);
        this._fill += n;
        i += n;
        if (this._fill === CHUNK) {
          this.port.postMessage({ type: 'chunk', data: this._buf.slice(0), endFrame: currentFrame + i });
          this._fill = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('otzvuk-capture', OtzvukCapture);
