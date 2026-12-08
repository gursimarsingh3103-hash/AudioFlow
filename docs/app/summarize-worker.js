// Free summaries and key points, made on the phone itself by a small open AI model
// (Qwen2.5 0.5B Instruct, Apache-2.0 license), run by Transformers.js.
// It is downloaded once (about 500 MB) and then works offline. No account, no key, nothing is sent anywhere.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';
import { SYSTEM_PROMPT, summarize } from './summarizer.js';

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.numThreads = 1;

export const MODEL = 'onnx-community/Qwen2.5-0.5B-Instruct';
let generator = null;

// Phones with a fast graphics chip (WebGPU with half-precision) use it; others use the normal processor.
async function pickDevice() {
  try {
    const adapter = navigator.gpu && (await navigator.gpu.requestAdapter());
    if (adapter && adapter.features.has('shader-f16')) return { device: 'webgpu', dtype: 'q4f16' };
  } catch {
    /* no WebGPU */
  }
  return { device: 'wasm', dtype: 'q8' };
}

async function load() {
  if (generator) return generator;
  const choice = await pickDevice();
  const files = {};
  generator = await pipeline('text-generation', MODEL, {
    ...choice,
    progress_callback: (p) => {
      if (p.status === 'progress' && p.total) {
        files[p.file] = [p.loaded, p.total];
        const all = Object.values(files);
        self.postMessage({ type: 'download', loaded: all.reduce((n, f) => n + f[0], 0), total: all.reduce((n, f) => n + f[1], 0) });
      }
    },
  });
  return generator;
}

async function ask(prompt) {
  const out = await generator(
    [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: prompt },
    ],
    { max_new_tokens: 450, do_sample: false, repetition_penalty: 1.1 },
  );
  const msgs = out[0].generated_text;
  return Array.isArray(msgs) ? msgs[msgs.length - 1].content : String(msgs);
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    await load();
    if (m.type === 'load') return self.postMessage({ type: 'loaded' });
    const result = await summarize({
      text: m.text,
      title: m.title,
      ask,
      // Rough count (about 3.5 letters per token) keeps each step small enough for a phone.
      count: (t) => Math.ceil(String(t).length / 3.5),
      maxInputTokens: 1400,
      onProgress: (step, percent) => self.postMessage({ type: 'progress', id: m.id, step, percent }),
    });
    self.postMessage({ type: 'done', id: m.id, summary: { ...result, model: MODEL, at: Date.now() } });
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, message: String((err && err.message) || err) });
  }
};
