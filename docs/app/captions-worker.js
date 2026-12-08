// Live captions while recording, on the phone itself. Uses the small, fast Whisper "tiny" model
// (about 40 MB, downloaded once). It listens for pauses in speech and writes down each sentence.
// The full transcript after recording is still made with your chosen quality.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.numThreads = 1;

const RATE = 16000;
const FRAME = 480; // 30 ms
const MIN_SPEECH = 0.8 * RATE;
const MAX_SPEECH = 10 * RATE;
const END_SILENCE = 0.6 * RATE;

let asr = null;
let language = '';
let heard = 0; // samples received so far
let floor = 0.005; // background noise level, learned as we go
let seg = []; // frames of the sentence being spoken
let segLen = 0;
let segStart = 0;
let silence = 0;
let pending = new Float32Array(0);
const queue = [];
let busy = false;

function concat(parts, len) {
  const out = new Float32Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// Whisper "hears" these in silence or noise; they are not real speech.
function isNoise(text) {
  return /^[\s.,!?♪*()[\]-]*$/.test(text) || /^\(?\[?(music|silence|blank_audio|applause|inaudible|thank you\.?|thanks for watching!?)\]?\)?\.?$/i.test(text);
}

async function work() {
  if (busy || !asr) return;
  busy = true;
  while (queue.length) {
    // If the phone can't keep up, skip old sentences rather than fall further behind.
    if (queue.length > 3) {
      queue.splice(0, queue.length - 2);
      self.postMessage({ type: 'behind' });
    }
    const { audio, start } = queue.shift();
    try {
      const opts = { task: 'transcribe' };
      if (language) opts.language = language;
      const out = await asr(audio, opts);
      const text = (out.text || '').trim();
      if (text && !isNoise(text)) self.postMessage({ type: 'final', text, start: start / RATE });
    } catch (err) {
      self.postMessage({ type: 'error', message: String((err && err.message) || err) });
    }
  }
  busy = false;
}

function endSegment() {
  if (segLen >= MIN_SPEECH) queue.push({ audio: concat(seg, segLen), start: segStart });
  seg = [];
  segLen = 0;
  silence = 0;
  work();
}

function feed(samples) {
  const all = new Float32Array(pending.length + samples.length);
  all.set(pending);
  all.set(samples, pending.length);
  let i = 0;
  for (; i + FRAME <= all.length; i += FRAME) {
    const f = all.subarray(i, i + FRAME);
    let sum = 0;
    for (let k = 0; k < f.length; k++) sum += f[k] * f[k];
    const rms = Math.sqrt(sum / f.length);
    floor = rms < floor ? floor * 0.9 + rms * 0.1 : floor * 0.999 + rms * 0.001;
    const speech = rms > Math.max(0.008, floor * 2.5);
    if (speech || segLen) {
      if (!segLen) segStart = heard + i;
      seg.push(f.slice());
      segLen += FRAME;
      silence = speech ? 0 : silence + FRAME;
      if ((silence >= END_SILENCE && segLen > silence) || segLen >= MAX_SPEECH) endSegment();
      else if (silence >= END_SILENCE) {
        seg = [];
        segLen = 0;
        silence = 0;
      }
    }
  }
  heard += i;
  pending = all.slice(i);
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'start') {
    language = m.language || '';
    m.port.onmessage = (ev) => feed(ev.data.samples);
    try {
      const files = {};
      asr = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-tiny', {
        device: 'wasm',
        dtype: 'q8',
        progress_callback: (p) => {
          if (p.status === 'progress' && p.total) {
            files[p.file] = [p.loaded, p.total];
            const all = Object.values(files);
            self.postMessage({ type: 'download', loaded: all.reduce((n, f) => n + f[0], 0), total: all.reduce((n, f) => n + f[1], 0) });
          }
        },
      });
      self.postMessage({ type: 'ready' });
      work();
    } catch (err) {
      self.postMessage({ type: 'error', message: String((err && err.message) || err), fatal: true });
    }
  } else if (m.type === 'stop') {
    if (segLen) endSegment();
    const wait = () => (busy || queue.length ? setTimeout(wait, 200) : self.postMessage({ type: 'stopped' }));
    wait();
  }
};
