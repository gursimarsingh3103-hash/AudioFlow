// Downloads the free, open-source AI models the app needs, the first time they are used.
// They come from the public sherpa-onnx GitHub releases, so no account or API key is needed.
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');

// Every model has two download sources. If the first one ever disappears or is down,
// the app quietly tries the second. Once downloaded, models stay on the computer for good:
// they can never be "retired" the way online AI APIs can.
const BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
const HF = 'https://huggingface.co/csukuangfj';

// Speech-to-text models. Parakeet (NVIDIA, free CC-BY-4.0 licence) is by far the most accurate
// for English and still fast. Whisper models cover every other language. Bigger = more accurate but slower.
const PARAKEET = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8';
const WHISPER_MODELS = {
  parakeet: {
    label: 'English: most accurate (recommended, ~480 MB download)',
    archive: `${BASE}/asr-models/${PARAKEET}.tar.bz2`,
    englishOnly: true,
  },
  tiny: { label: 'Tiny (fastest, ~115 MB download)', archive: `${BASE}/asr-models/sherpa-onnx-whisper-tiny.tar.bz2` },
  base: { label: 'Base (good balance, ~210 MB download)', archive: `${BASE}/asr-models/sherpa-onnx-whisper-base.tar.bz2` },
  small: { label: 'Small (more accurate, slower, ~640 MB download)', archive: `${BASE}/asr-models/sherpa-onnx-whisper-small.tar.bz2` },
  turbo: { label: 'Turbo (most accurate, slowest, ~560 MB download)', archive: `${BASE}/asr-models/sherpa-onnx-whisper-turbo.tar.bz2` },
};

const SEGMENTATION_ARCHIVE = `${BASE}/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2`;
const SEGMENTATION_MIRROR = `${HF}/sherpa-onnx-pyannote-segmentation-3-0/resolve/main/model.onnx`;
const EMBEDDING_URLS = [
  `${BASE}/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx`,
  `${HF}/speaker-embedding-models/resolve/main/wespeaker_en_voxceleb_resnet34_LM.onnx`,
];
const whisperMirror = (size, file) => `${HF}/sherpa-onnx-whisper-${size}/resolve/main/${file}`;

function modelPaths(modelsDir, size) {
  const common = {
    segmentation: path.join(modelsDir, 'segmentation', 'model.onnx'),
    embedding: path.join(modelsDir, 'speaker-embedding.onnx'),
    vad: path.join(modelsDir, 'silero_vad.onnx'),
    tenVad: path.join(modelsDir, 'ten-vad.onnx'),
  };
  if (size === 'parakeet') {
    const d = path.join(modelsDir, 'parakeet-v2');
    return {
      kind: 'parakeet',
      whisperDir: d,
      encoder: path.join(d, 'encoder.int8.onnx'),
      decoder: path.join(d, 'decoder.int8.onnx'),
      joiner: path.join(d, 'joiner.int8.onnx'),
      tokens: path.join(d, 'tokens.txt'),
      ...common,
    };
  }
  const w = path.join(modelsDir, `whisper-${size}`);
  return {
    kind: 'whisper',
    whisperDir: w,
    encoder: path.join(w, `${size}-encoder.int8.onnx`),
    decoder: path.join(w, `${size}-decoder.int8.onnx`),
    tokens: path.join(w, `${size}-tokens.txt`),
    ...common,
  };
}
const asrFiles = (p) => [p.encoder, p.decoder, p.tokens, ...(p.joiner ? [p.joiner] : [])];
const mirrorUrl = (size, file) => (size === 'parakeet' ? `${HF}/${PARAKEET}/resolve/main/${file}` : whisperMirror(size, file));

function modelsReady(modelsDir, size) {
  const p = modelPaths(modelsDir, size);
  return [...asrFiles(p), p.segmentation, p.embedding, p.vad].every((f) => fs.existsSync(f));
}

async function fetchStream(url, onBytes) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  let done = 0;
  const reader = Readable.fromWeb(res.body);
  reader.on('data', (chunk) => {
    done += chunk.length;
    onBytes(done, total);
  });
  return reader;
}

async function downloadFile(url, dest, onBytes) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + '.part';
  const stream = await fetchStream(url, onBytes);
  await pipeline(stream, fs.createWriteStream(tmp));
  fs.renameSync(tmp, dest);
}

// Extracts only the files we want from a .tar.bz2 archive.
// `pick(name)` returns the destination path for a wanted file, or null to skip it.
async function downloadAndExtract(url, pick, onBytes) {
  const bz2 = require('unbzip2-stream');
  const tar = require('tar-stream');
  const extract = tar.extract();
  const written = [];
  extract.on('entry', (header, stream, next) => {
    const dest = header.type === 'file' ? pick(path.basename(header.name)) : null;
    if (!dest) {
      stream.on('end', next);
      stream.resume();
      return;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + '.part';
    pipeline(stream, fs.createWriteStream(tmp))
      .then(() => {
        written.push([tmp, dest]);
        next();
      })
      .catch(next);
  });
  const stream = await fetchStream(url, onBytes);
  await pipeline(stream, bz2(), extract);
  for (const [tmp, dest] of written) fs.renameSync(tmp, dest);
}

// Tries each download source in turn until one works.
async function firstThatWorks(what, attempts) {
  const errors = [];
  for (const attempt of attempts) {
    try {
      return await attempt();
    } catch (e) {
      errors.push(e.message);
    }
  }
  throw new Error(
    `Could not download the ${what}. Check your internet connection and try again. (${errors.join(' | ')})`
  );
}

// Makes sure every model is on disk. `onProgress({ step, percent })` is called while downloading.
async function ensureModels(modelsDir, size, onProgress = () => {}) {
  if (!WHISPER_MODELS[size]) throw new Error(`Unknown model size: ${size}`);
  const p = modelPaths(modelsDir, size);
  const report = (step) => (done, total) =>
    onProgress({ step, percent: total ? Math.round((done / total) * 100) : null });

  if (!fs.existsSync(p.segmentation)) {
    const step = report('Downloading speaker detection model');
    await firstThatWorks('speaker detection model', [
      () => downloadAndExtract(SEGMENTATION_ARCHIVE, (name) => (name === 'model.onnx' ? p.segmentation : null), step),
      () => downloadFile(SEGMENTATION_MIRROR, p.segmentation, step),
    ]);
  }
  if (!fs.existsSync(p.embedding)) {
    const step = report('Downloading voice fingerprint model');
    await firstThatWorks('voice fingerprint model', EMBEDDING_URLS.map((u) => () => downloadFile(u, p.embedding, step)));
  }
  await ensureWhisper(modelsDir, size, onProgress);
  await ensureVad(modelsDir, onProgress);
  await ensureTenVad(modelsDir, onProgress);
  if (!modelsReady(modelsDir, size)) throw new Error('Model download finished but some files are missing.');
  return p;
}

// Only the speech-to-text part (used for live captions, which don't need speaker detection).
async function ensureWhisper(modelsDir, size, onProgress = () => {}) {
  const p = modelPaths(modelsDir, size);
  if (!WHISPER_MODELS[size]) throw new Error(`Unknown model size: ${size}`);
  const whisperFiles = asrFiles(p);
  if (!whisperFiles.every((f) => fs.existsSync(f))) {
    const step = (done, total) => onProgress({ step: `Downloading speech-to-text model (${size})`, percent: total ? Math.round((done / total) * 100) : null });
    const wanted = new Set(whisperFiles.map((f) => path.basename(f)));
    await firstThatWorks('speech-to-text model', [
      () => downloadAndExtract(WHISPER_MODELS[size].archive, (name) => (wanted.has(name) ? path.join(p.whisperDir, name) : null), step),
      async () => {
        for (const f of whisperFiles) {
          if (!fs.existsSync(f)) await downloadFile(mirrorUrl(size, path.basename(f)), f, step);
        }
      },
    ]);
  }
  return p;
}

// Voice activity detection: tells live captions when someone starts and stops talking (about 2 MB).
const VAD_URL = `${BASE}/asr-models/silero_vad.onnx`;
async function ensureVad(modelsDir, onProgress = () => {}) {
  const dest = path.join(modelsDir, 'silero_vad.onnx');
  if (!fs.existsSync(dest)) {
    await firstThatWorks('voice detection model', [
      () => downloadFile(VAD_URL, dest, (d, t) => onProgress({ step: 'Downloading voice detection model', percent: t ? Math.round((d / t) * 100) : null })),
    ]);
  }
  return dest;
}

// TEN VAD: a second voice detector (about 330 KB) that is better at telling speech from room noise.
// Used to skip empty stretches before transcribing. Optional: if it can't be downloaded, Silero is used.
const TEN_VAD_URL = `${BASE}/asr-models/ten-vad.onnx`;
async function ensureTenVad(modelsDir, onProgress = () => {}) {
  const dest = path.join(modelsDir, 'ten-vad.onnx');
  if (!fs.existsSync(dest)) {
    try {
      await downloadFile(TEN_VAD_URL, dest, (d, t) => onProgress({ step: 'Downloading voice detection model', percent: t ? Math.round((d / t) * 100) : null }));
    } catch {
      // Not essential: transcription still works with the Silero detector.
    }
  }
  return dest;
}

// The free summary model: Qwen2.5 1.5B Instruct (Apache 2.0 licence), about 1.1 GB, downloaded once.
// It runs fully on this computer. Two download sources, like the speech models.
const SUMMARY_MODEL = {
  file: 'qwen2.5-1.5b-instruct-q4_k_m.gguf',
  label: 'Qwen2.5 1.5B (about 1.1 GB, downloaded once)',
  urls: [
    'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf',
    'https://www.modelscope.cn/models/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/master/qwen2.5-1.5b-instruct-q4_k_m.gguf',
  ],
  minBytes: 900 * 1024 * 1024,
};
const summaryModelPath = (modelsDir) => path.join(modelsDir, 'summary', SUMMARY_MODEL.file);
const summaryModelReady = (modelsDir) => fs.existsSync(summaryModelPath(modelsDir));

async function ensureSummaryModel(modelsDir, onProgress = () => {}) {
  const dest = summaryModelPath(modelsDir);
  if (fs.existsSync(dest)) return dest;
  const step = (d, t) => onProgress({ step: 'Downloading the free summary model (one time, about 1.1 GB)', percent: t ? Math.round((d / t) * 100) : null });
  await firstThatWorks('summary model', SUMMARY_MODEL.urls.map((u) => async () => {
    await downloadFile(u, dest, step);
    if (fs.statSync(dest).size < SUMMARY_MODEL.minBytes) {
      fs.rmSync(dest, { force: true });
      throw new Error('the downloaded file was incomplete');
    }
  }));
  return dest;
}

module.exports = {
  WHISPER_MODELS, modelPaths, modelsReady, ensureModels, ensureWhisper, ensureVad, ensureTenVad,
  SUMMARY_MODEL, summaryModelPath, summaryModelReady, ensureSummaryModel,
};
