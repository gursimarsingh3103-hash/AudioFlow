// Runs on the audio thread: takes the microphone sound and passes it, in small batches,
// to the MP3 worker (encoder-worker.js). It never touches the network.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.out = null; // MessagePort to the encoder worker
    this.paused = false;
    this.buf = new Float32Array(sampleRate / 2); // half a second
    this.n = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.port) this.out = m.port;
      if (m.cmd === 'pause') this.paused = true;
      if (m.cmd === 'resume') this.paused = false;
      if (m.cmd === 'flush') this.flush(true);
    };
  }

  flush(final = false) {
    if (!this.out) return;
    if (this.n > 0) {
      const chunk = this.buf.slice(0, this.n);
      this.out.postMessage({ type: 'audio', samples: chunk }, [chunk.buffer]);
      this.n = 0;
    }
    if (final) this.out.postMessage({ type: 'flushed' });
  }

  process(inputs) {
    const input = inputs[0];
    if (!this.paused && input && input.length) {
      const chans = input.length;
      const len = input[0].length;
      for (let i = 0; i < len; i++) {
        let v = 0;
        for (let c = 0; c < chans; c++) v += input[c][i];
        this.buf[this.n++] = v / chans;
        if (this.n === this.buf.length) this.flush();
      }
    }
    return true;
  }
}

registerProcessor('audioflow-capture', CaptureProcessor);
