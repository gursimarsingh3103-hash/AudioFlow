// Speech-to-text, on the phone itself. Uses OpenAI's free Whisper model (open source),
// run by Transformers.js. The model is downloaded once (from huggingface.co, a free model library)
// and then kept on the phone, so transcribing works offline. No account or key is needed,
// and the recording never leaves the phone.
// Transformers.js comes from jsDelivr (a free public library server), at a fixed version.
// The app saves a copy on the phone the first time (sw.js), so it then works offline.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';
import { openDb } from './db.js';

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.numThreads = 1; // phones' browsers can't share memory between threads here

export const MODELS = {
  tiny: 'onnx-community/whisper-tiny',
  base: 'onnx-community/whisper-base',
};
const RATE = 16000;
const BLOCK_S = 120; // transcribe 2 minutes at a time, so long lectures don't use too much memory

let pipe = null;
let pipeName = '';
let cancelled = false;

async function load(size) {
  const name = MODELS[size] || MODELS.base;
  if (pipe && pipeName === name) return pipe;
  if (pipe) await pipe.dispose?.();
  pipe = null;
  const files = {};
  pipe = await pipeline('automatic-speech-recognition', name, {
    device: 'wasm',
    dtype: 'q8',
    progress_callback: (p) => {
      if (p.status === 'progress' && p.total) {
        files[p.file] = [p.loaded, p.total];
        const all = Object.values(files);
        const loaded = all.reduce((n, f) => n + f[0], 0);
        const total = all.reduce((n, f) => n + f[1], 0);
        self.postMessage({ type: 'download', loaded, total });
      }
    },
  });
  pipeName = name;
  return pipe;
}

// Where each saved piece of the recording is, without keeping the sound in memory.
async function pieceIndex(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const out = [];
    const req = db.transaction('pcm').objectStore('pcm').openCursor(IDBKeyRange.bound([id, 0], [id, Infinity]));
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return resolve(out);
      out.push({ key: c.primaryKey, start: c.value.start, len: c.value.data.length });
      c.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

async function readSamples(index, from, to) {
  const db = await openDb();
  const out = new Float32Array(Math.max(0, to - from));
  const store = db.transaction('pcm').objectStore('pcm');
  const wanted = index.filter((p) => p.start < to && p.start + p.len > from);
  const values = await Promise.all(wanted.map((p) => new Promise((resolve, reject) => {
    const r = store.get(p.key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  })));
  for (const v of values) {
    for (let i = 0; i < v.data.length; i++) {
      const at = v.start + i - from;
      if (at >= 0 && at < out.length) out[at] = v.data[i] / 32768;
    }
  }
  return out;
}

function loudness(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i += 4) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, samples.length / 4));
}

async function transcribe({ id, model, language }) {
  cancelled = false;
  const asr = await load(model);
  const index = await pieceIndex(id);
  const total = index.reduce((m, p) => Math.max(m, p.start + p.len), 0);
  if (!total) throw new Error('This recording has no sound saved to transcribe.');
  const segments = [];
  let from = 0;
  while (from < total) {
    if (cancelled) throw new Error('Stopped.');
    const to = Math.min(total, from + BLOCK_S * RATE);
    const last = to >= total;
    const audio = await readSamples(index, from, to);
    let next = to;
    if (loudness(audio) > 0.002) {
      const opts = { chunk_length_s: 30, stride_length_s: 5, return_timestamps: true, task: 'transcribe' };
      if (language) opts.language = language;
      const result = await asr(audio, opts);
      const offset = from / RATE;
      let chunks = (result.chunks || []).filter((c) => c.text && c.text.trim());
      // The last sentence of a block may be cut in half: drop it and start the next block there.
      if (!last && chunks.length > 1) {
        const cut = chunks[chunks.length - 1];
        const cutStart = cut.timestamp[0];
        if (cutStart != null && cutStart > 20) {
          chunks = chunks.slice(0, -1);
          next = from + Math.floor(cutStart * RATE);
        }
      }
      for (const c of chunks) {
        const [s, e] = c.timestamp;
        segments.push({
          start: +(offset + (s ?? 0)).toFixed(2),
          end: +(offset + (e ?? s ?? 0) ).toFixed(2),
          text: c.text.trim(),
        });
      }
    }
    from = next;
    self.postMessage({ type: 'progress', id, done: from / total, segments });
  }
  for (const s of segments) if (s.end < s.start) s.end = s.start;
  return segments;
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      await load(m.model);
      self.postMessage({ type: 'loaded' });
    } else if (m.type === 'transcribe') {
      const segments = await transcribe(m);
      self.postMessage({ type: 'done', id: m.id, segments });
    } else if (m.type === 'cancel') {
      cancelled = true;
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, message: String((err && err.message) || err) });
  }
};
