// The transcription engine. Everything runs on the user's own computer:
//  1. ffmpeg turns the MP3 into raw 16 kHz audio
//  2. a speaker-diarization model finds "who spoke when"
//  3. Whisper turns each speaker turn into text
const { spawn } = require('child_process');

const SAMPLE_RATE = 16000;
const MAX_CHUNK = 28; // Whisper works on at most 30 seconds at a time
const MIN_CHUNK = 18;

function decodeAudio(ffmpegPath, file) {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-loglevel', 'error', '-i', file, '-f', 'f32le', '-ac', '1', '-ar', String(SAMPLE_RATE), 'pipe:1'];
    const proc = spawn(ffmpegPath, args, { windowsHide: true });
    const chunks = [];
    let err = '';
    proc.stdout.on('data', (c) => chunks.push(c));
    proc.stderr.on('data', (c) => (err += c));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) return reject(new Error(`Could not read audio: ${err.trim() || 'ffmpeg exit ' + code}`));
      const buf = Buffer.concat(chunks);
      // Copy into an aligned buffer before viewing it as floats.
      const aligned = new ArrayBuffer(buf.length - (buf.length % 4));
      new Uint8Array(aligned).set(buf.subarray(0, aligned.byteLength));
      resolve(new Float32Array(aligned));
    });
  });
}

// Joins neighbouring pieces from the same speaker so sentences are not cut up.
function mergeTurns(segments, maxGap = 0.6) {
  const out = [];
  for (const s of [...segments].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && last.speaker === s.speaker && s.start - last.end <= maxGap) {
      last.end = Math.max(last.end, s.end);
    } else {
      out.push({ ...s });
    }
  }
  return out;
}

// Renames speaker ids so they are numbered in the order people first talk: 1, 2, 3...
function renumberSpeakers(turns) {
  const map = new Map();
  for (const t of turns) {
    if (!map.has(t.speaker)) map.set(t.speaker, map.size + 1);
    t.speaker = map.get(t.speaker);
  }
  return map.size;
}

// Splits a long turn into chunks of at most MAX_CHUNK seconds, cutting at the quietest moment.
function splitRange(samples, start, end) {
  const pieces = [];
  let s = start;
  while (end - s > MAX_CHUNK) {
    const lo = Math.floor((s + MIN_CHUNK) * SAMPLE_RATE);
    const hi = Math.floor((s + MAX_CHUNK) * SAMPLE_RATE);
    const frame = Math.floor(0.1 * SAMPLE_RATE);
    let best = hi;
    let bestEnergy = Infinity;
    for (let i = lo; i + frame <= hi; i += frame) {
      let e = 0;
      for (let j = i; j < i + frame; j++) e += samples[j] * samples[j];
      if (e < bestEnergy) {
        bestEnergy = e;
        best = i + Math.floor(frame / 2);
      }
    }
    const cut = best / SAMPLE_RATE;
    pieces.push([s, cut]);
    s = cut;
  }
  if (end - s > 0.2) pieces.push([s, end]);
  return pieces;
}

// Whisper sometimes repeats itself on noise ("b-b-b-b..."). Collapse long repeats.
function cleanText(t) {
  return (t || '')
    .replace(/\s+/g, ' ')
    .replace(/(.{1,30}?)(?:[\s,.-]*\1){4,}/gu, '$1')
    .trim();
}

/**
 * @param {object} opts
 * @param {string} opts.file          path to the MP3
 * @param {string} opts.ffmpegPath
 * @param {object} opts.models        output of modelPaths()
 * @param {string} [opts.language]    '' = auto-detect, or a code like 'en', 'hi'
 * @param {number} [opts.numSpeakers] 0 = detect automatically
 * @param {boolean} [opts.diarize]    false = do not label speakers
 * @param {(p:{step:string, percent:number|null})=>void} [opts.onProgress]
 */
async function transcribe(opts) {
  const sherpa = require('sherpa-onnx-node');
  const progress = opts.onProgress || (() => {});
  const threads = Math.max(1, Math.min(4, require('os').cpus().length - 1));

  progress({ step: 'Reading audio', percent: null });
  const samples = await decodeAudio(opts.ffmpegPath, opts.file);
  const duration = samples.length / SAMPLE_RATE;

  let turns;
  if (opts.diarize !== false && duration > 1) {
    progress({ step: 'Finding who is speaking', percent: null });
    const sd = new sherpa.OfflineSpeakerDiarization({
      segmentation: { pyannote: { model: opts.models.segmentation }, numThreads: threads },
      embedding: { model: opts.models.embedding, numThreads: threads },
      clustering: opts.numSpeakers > 0 ? { numClusters: opts.numSpeakers } : { numClusters: -1, threshold: 0.6 },
      minDurationOn: 0.3,
      minDurationOff: 0.5,
    });
    turns = mergeTurns(sd.process(samples));
  }
  if (!turns || turns.length === 0) {
    turns = [{ start: 0, end: duration, speaker: 0 }];
  }
  const speakerCount = opts.diarize === false ? 0 : renumberSpeakers(turns);

  const recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      whisper: {
        encoder: opts.models.encoder,
        decoder: opts.models.decoder,
        language: opts.language || '',
        task: 'transcribe',
      },
      tokens: opts.models.tokens,
      numThreads: threads,
    },
  });

  const pieces = [];
  for (const t of turns) {
    for (const [a, b] of splitRange(samples, t.start, t.end)) pieces.push({ start: a, end: b, speaker: t.speaker });
  }

  const segments = [];
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    progress({ step: 'Writing the transcript', percent: Math.round((i / pieces.length) * 100) });
    const stream = recognizer.createStream();
    // Allow fast talkers and languages with many tokens per second (e.g. Hindi, Chinese).
    stream.setOption('max_tokens_per_second', '15');
    const from = Math.floor(p.start * SAMPLE_RATE);
    const to = Math.min(samples.length, Math.ceil(p.end * SAMPLE_RATE));
    stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: samples.subarray(from, to) });
    recognizer.decode(stream);
    const text = cleanText(recognizer.getResult(stream).text);
    if (text) segments.push({ start: round(p.start), end: round(p.end), speaker: p.speaker, text });
  }
  progress({ step: 'Done', percent: 100 });
  return { duration: round(duration), speakerCount, segments };
}

function round(x) {
  return Math.round(x * 100) / 100;
}

module.exports = { transcribe, cleanText, decodeAudio, mergeTurns, renumberSpeakers, splitRange, SAMPLE_RATE };
