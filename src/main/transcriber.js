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

// Builds the speech-to-text engine: Parakeet (English) or Whisper (any language).
function makeRecognizer(sherpa, models, language, numThreads) {
  const modelConfig =
    models.kind === 'parakeet'
      ? {
          transducer: { encoder: models.encoder, decoder: models.decoder, joiner: models.joiner },
          modelType: 'nemo_transducer',
          tokens: models.tokens,
          numThreads,
        }
      : {
          whisper: { encoder: models.encoder, decoder: models.decoder, language: language || '', task: 'transcribe' },
          tokens: models.tokens,
          numThreads,
        };
  return new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: models.kind === 'parakeet' ? 128 : 80 },
    modelConfig,
    decodingMethod: 'greedy_search',
  });
}

// Finds where people are actually talking, so silence and background noise are never sent to the
// speech model (that is where it "invents" words). Returns [[start, end], ...] in seconds.
function speechRegions(sherpa, vadModel, samples, maxGap = 0.8, threshold = 0.4) {
  const window = 512;
  const vad = new sherpa.Vad(
    {
      sileroVad: { model: vadModel, threshold, minSilenceDuration: 0.4, minSpeechDuration: 0.2, maxSpeechDuration: 60, windowSize: window },
      sampleRate: SAMPLE_RATE,
      numThreads: 1,
      debug: false,
    },
    120
  );
  const out = [];
  const take = () => {
    while (!vad.isEmpty()) {
      const seg = vad.front(false);
      const start = seg.start / SAMPLE_RATE;
      const end = start + seg.samples.length / SAMPLE_RATE;
      vad.pop();
      // Keep a little air around each piece so the first and last words are not cut.
      const a = Math.max(0, start - 0.25);
      const b = end + 0.25;
      const last = out[out.length - 1];
      if (last && a - last[1] <= maxGap) last[1] = Math.max(last[1], b);
      else out.push([a, b]);
    }
  };
  for (let i = 0; i + window <= samples.length; i += window) {
    vad.acceptWaveform(samples.subarray(i, i + window));
    take();
  }
  vad.flush();
  take();
  const total = samples.length / SAMPLE_RATE;
  return out.map(([a, b]) => [a, Math.min(b, total)]);
}

// Listens to up to 30 seconds of speech and returns a language code such as 'en' or 'hi' ('' if unsure).
function detectLanguage(sherpa, models, samples, regions, numThreads) {
  try {
    const slid = new sherpa.SpokenLanguageIdentification({ whisper: { encoder: models.encoder, decoder: models.decoder }, numThreads });
    const parts = [];
    let len = 0;
    for (const [a, b] of regions || [[0, samples.length / SAMPLE_RATE]]) {
      const piece = samples.subarray(Math.floor(a * SAMPLE_RATE), Math.floor(b * SAMPLE_RATE));
      parts.push(piece);
      len += piece.length;
      if (len >= 30 * SAMPLE_RATE) break;
    }
    const buf = new Float32Array(Math.min(len, 30 * SAMPLE_RATE));
    let o = 0;
    for (const p of parts) {
      const n = Math.min(p.length, buf.length - o);
      buf.set(p.subarray(0, n), o);
      o += n;
      if (o >= buf.length) break;
    }
    const stream = slid.createStream();
    stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: buf });
    const lang = slid.compute(stream);
    return typeof lang === 'string' ? lang : (lang && lang.lang) || '';
  } catch {
    return '';
  }
}

// Keeps only the parts of [start, end] where someone is talking.
function clipToSpeech(start, end, regions) {
  if (!regions) return [[start, end]];
  const out = [];
  for (const [a, b] of regions) {
    const s = Math.max(a, start);
    const e = Math.min(b, end);
    if (e - s > 0.3) out.push([s, e]);
  }
  return out;
}

// Whisper sometimes repeats itself on noise ("b-b-b-b..."). Collapse long repeats.
function cleanText(t) {
  return (t || '')
    // Whisper labels sounds instead of words: "(upbeat music)", "[speaking in foreign language]".
    .replace(/[([][^)\]]{0,60}[)\]]/g, ' ')
    .replace(/[♪*]+/g, ' ')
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

  // Whisper "invents" words in long silences. Speaker detection already skips silence; without it,
  // a voice detector finds the speech. Parakeet doesn't invent words, so it hears everything
  // (voice detectors can miss quiet or noisy speech).
  let regions = null;
  const needVad = opts.models.kind !== 'parakeet' && opts.diarize === false;
  if (needVad && opts.models.vad && require('fs').existsSync(opts.models.vad)) {
    progress({ step: 'Finding the speech', percent: null });
    regions = speechRegions(sherpa, opts.models.vad, samples, 0.8, 0.2);
  }

  // Whisper with "detect automatically": decide the language ONCE for the whole lecture.
  // Otherwise each 30-second piece guesses again and some come out in the wrong language.
  let language = opts.language || '';
  if (!language && opts.models.kind !== 'parakeet') {
    progress({ step: 'Detecting the language', percent: null });
    language = detectLanguage(sherpa, opts.models, samples, regions, threads);
  }
  const recognizer = makeRecognizer(sherpa, opts.models, language, threads);

  const pieces = [];
  for (const t of turns) {
    for (const [s, e] of clipToSpeech(t.start, t.end, regions)) {
      for (const [a, b] of splitRange(samples, s, e)) pieces.push({ start: a, end: b, speaker: t.speaker });
    }
  }

  const segments = [];
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    progress({ step: 'Writing the transcript', percent: Math.round((i / pieces.length) * 100) });
    const stream = recognizer.createStream();
    // Whisper only: allow fast talkers and languages with many tokens per second (e.g. Hindi, Chinese).
    if (opts.models.kind !== 'parakeet') stream.setOption('max_tokens_per_second', '15');
    const from = Math.floor(p.start * SAMPLE_RATE);
    const to = Math.min(samples.length, Math.ceil(p.end * SAMPLE_RATE));
    stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: samples.subarray(from, to) });
    recognizer.decode(stream);
    const text = cleanText(recognizer.getResult(stream).text);
    if (text) segments.push({ start: round(p.start), end: round(p.end), speaker: p.speaker, text });
  }
  progress({ step: 'Done', percent: 100 });
  return { duration: round(duration), speakerCount, segments, language: opts.models.kind === 'parakeet' ? 'en' : language };
}

function round(x) {
  return Math.round(x * 100) / 100;
}

module.exports = { transcribe, makeRecognizer, speechRegions, clipToSpeech, cleanText, decodeAudio, mergeTurns, renumberSpeakers, splitRange, SAMPLE_RATE };
