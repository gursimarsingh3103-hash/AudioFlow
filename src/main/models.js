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

// Whisper speech-to-text models. Bigger = more accurate but slower.
const WHISPER_MODELS = {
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
  const w = path.join(modelsDir, `whisper-${size}`);
  return {
    whisperDir: w,
    encoder: path.join(w, `${size}-encoder.int8.onnx`),
    decoder: path.join(w, `${size}-decoder.int8.onnx`),
    tokens: path.join(w, `${size}-tokens.txt`),
    segmentation: path.join(modelsDir, 'segmentation', 'model.onnx'),
    embedding: path.join(modelsDir, 'speaker-embedding.onnx'),
  };
}

function modelsReady(modelsDir, size) {
  const p = modelPaths(modelsDir, size);
  return [p.encoder, p.decoder, p.tokens, p.segmentation, p.embedding].every((f) => fs.existsSync(f));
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
  const whisperFiles = [p.encoder, p.decoder, p.tokens];
  if (!whisperFiles.every((f) => fs.existsSync(f))) {
    const step = report(`Downloading speech-to-text model (${size})`);
    const wanted = new Set(whisperFiles.map((f) => path.basename(f)));
    await firstThatWorks('speech-to-text model', [
      () => downloadAndExtract(WHISPER_MODELS[size].archive, (name) => (wanted.has(name) ? path.join(p.whisperDir, name) : null), step),
      async () => {
        for (const f of whisperFiles) {
          if (!fs.existsSync(f)) await downloadFile(whisperMirror(size, path.basename(f)), f, step);
        }
      },
    ]);
  }
  if (!modelsReady(modelsDir, size)) throw new Error('Model download finished but some files are missing.');
  return p;
}

module.exports = { WHISPER_MODELS, modelPaths, modelsReady, ensureModels };
