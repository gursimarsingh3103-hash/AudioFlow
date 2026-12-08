// Small sound helpers shared by the recorder and the importer.

// Changes the sample rate of a stream of sound. A small averaging filter first,
// so high sounds don't turn into noise when the rate goes down.
export class Resampler {
  constructor(inRate, outRate) {
    this.ratio = inRate / outRate;
    this.width = Math.max(1, Math.round(this.ratio));
    this.hist = new Float32Array(this.width);
    this.h = 0;
    this.sum = 0;
    this.pos = 0;
    this.last = 0;
  }
  process(input) {
    let src = input;
    if (this.width > 1) {
      src = new Float32Array(input.length);
      for (let i = 0; i < input.length; i++) {
        this.sum += input[i] - this.hist[this.h];
        this.hist[this.h] = input[i];
        this.h = (this.h + 1) % this.width;
        src[i] = this.sum / this.width;
      }
    }
    const out = [];
    let t = this.pos;
    const n = src.length;
    while (t <= n - 1) {
      const i = Math.floor(t);
      const f = t - i;
      const a = i < 0 ? this.last : src[i];
      const b = i + 1 < n ? src[i + 1] : a;
      out.push(a + (b - a) * f);
      t += this.ratio;
    }
    this.pos = t - n;
    if (n) this.last = src[n - 1];
    return Float32Array.from(out);
  }
}

export function toInt16(f32) {
  const out = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}
