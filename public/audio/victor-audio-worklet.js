/**
 * Victor capture processor. Runs on the audio thread (AudioWorklet).
 *
 * Removes DC offset and rumble below 80 Hz, then sends fixed 100 ms frames
 * of mono audio to the window for voice activity detection, wake-word
 * streaming and speech recognition. Audio stays on this PC.
 */
class VictorAudioProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opt = (options && options.processorOptions) || {};
    this.frameSamples = Math.max(128, Number(opt.frameSamples) || 1600);
    this.buffer = new Float32Array(this.frameSamples);
    this.offset = 0;

    // Second-order Butterworth high-pass at 80 Hz.
    const sr = sampleRate || 16000;
    const w0 = (2 * Math.PI * 80) / sr;
    const cos = Math.cos(w0);
    const sin = Math.sin(w0);
    const alpha = sin / (2 * Math.SQRT1_2);
    const a0 = 1 + alpha;
    this.b0 = (1 + cos) / 2 / a0;
    this.b1 = -(1 + cos) / a0;
    this.b2 = (1 + cos) / 2 / a0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i++) {
      const x0 = channel[i];
      const y0 = this.b0 * x0 + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
      this.x2 = this.x1;
      this.x1 = x0;
      this.y2 = this.y1;
      this.y1 = y0;
      this.buffer[this.offset++] = y0;
      if (this.offset >= this.frameSamples) {
        const out = this.buffer;
        this.buffer = new Float32Array(this.frameSamples);
        this.offset = 0;
        this.port.postMessage({ samples: out.buffer }, [out.buffer]);
      }
    }
    return true;
  }
}

registerProcessor("victor-audio-processor", VictorAudioProcessor);
