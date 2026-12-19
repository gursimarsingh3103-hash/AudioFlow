// The transcription engine. Everything runs on the user's own computer:
//  1. ffmpeg turns the MP3 into raw 16 kHz audio
//  2. a speaker-diarization model finds "who spoke when"
//  3. Whisper turns each speaker turn into text
const { spawn } = require('child_process');

const SAMPLE_RATE = 16000;
const MAX_CHUNK = 28; // Whisper works on at most 30 seconds at a time
const MIN_CHUNK = 18;

// Makes quiet speech louder and evens out the volume (a lecturer walking away from the mic, or a big
// room). It also cuts the low rumble of air conditioning and traffic. Used only for transcribing:
// the saved MP3 is never changed.
const CLEAN_UP_FILTER = 'highpass=f=80,dynaudnorm=f=250:g=15:p=0.9:m=20:s=12';

function decodeAudio(ffmpegPath, file, filter) {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-loglevel', 'error', '-i', file, ...(filter ? ['-af', filter] : []), '-f', 'f32le', '-ac', '1', '-ar', String(SAMPLE_RATE), 'pipe:1'];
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
// `kind` 'ten' = TEN VAD (better at telling speech from noise), 'silero' = Silero VAD.
function speechRegions(sherpa, vadModel, samples, opts = {}) {
  const { kind = 'silero', threshold = 0.4, maxGap = 0.8, pad = 0.3 } = typeof opts === 'number' ? { maxGap: opts } : opts;
  const window = kind === 'ten' ? 256 : 512;
  const model = { model: vadModel, threshold, minSilenceDuration: 0.4, minSpeechDuration: 0.25, maxSpeechDuration: 60, windowSize: window };
  const vad = new sherpa.Vad(
    { ...(kind === 'ten' ? { tenVad: model } : { sileroVad: model }), sampleRate: SAMPLE_RATE, numThreads: 1, debug: false },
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
      const a = Math.max(0, start - pad);
      const b = end + pad;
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

// How loud a stretch of the ORIGINAL recording is, in decibels. Uses the louder half of it, so the
// short pauses between words don't drag the number down.
function loudness(samples, start, end) {
  const frame = Math.floor(0.05 * SAMPLE_RATE);
  const from = Math.floor(start * SAMPLE_RATE);
  const to = Math.min(samples.length, Math.floor(end * SAMPLE_RATE));
  const energies = [];
  for (let i = from; i + frame <= to; i += frame) {
    let e = 0;
    for (let j = i; j < i + frame; j++) e += samples[j] * samples[j];
    energies.push(e / frame);
  }
  if (!energies.length) return -120;
  energies.sort((x, y) => y - x);
  const top = energies.slice(0, Math.max(1, Math.ceil(energies.length / 2)));
  return 10 * Math.log10(top.reduce((x, y) => x + y, 0) / top.length + 1e-12);
}

// Students chatting at the back are speech too, but much quieter than the lecturer. Drops any piece
// that is far quieter (dropDb decibels) than the typical loudness of the recording's speech.
function dropFaintRegions(samples, regions, dropDb = 15) {
  if (!regions || regions.length < 3) return regions;
  const measured = regions.map(([a, b]) => ({ a, b, db: loudness(samples, a, b), len: b - a }));
  // Typical level = the loudness that half of all speech time is above (a duration-weighted median).
  const sorted = [...measured].sort((x, y) => y.db - x.db);
  const total = sorted.reduce((t, r) => t + r.len, 0);
  let acc = 0;
  let typical = sorted[0].db;
  for (const r of sorted) {
    acc += r.len;
    typical = r.db;
    if (acc >= total / 2) break;
  }
  return measured.filter((r) => r.db >= typical - dropDb).map((r) => [r.a, r.b]);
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

// Parakeet tells us how sure it is about every piece of every word. When it can't really hear
// (mumbling, a voice far away, noise) it still guesses, and those guesses are the "random words".
// Splits the result into sentences and drops the ones it was clearly guessing.
// Returns the text that is left. Falls back to the plain text if the model gives no scores.
function dropUnsureSentences(result, minScore = -0.3) {
  const tokens = result && result.tokens;
  const probs = result && result.ys_log_probs;
  const times = (result && result.timestamps) || [];
  if (!tokens || !probs || tokens.length !== probs.length || !tokens.length) return (result && result.text) || '';
  const sentences = [];
  let cur = null;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const pause = i > 0 && times[i] - times[i - 1] > 1.0;
    if (!cur || (pause && /^\s/.test(t))) sentences.push((cur = { text: '', scores: [] }));
    cur.text += t;
    if (/[\p{L}\p{N}]/u.test(t)) cur.scores.push(probs[i]);
    if (/[.?!]\s*$/.test(t)) cur = null;
  }
  return sentences
    .filter((s) => {
      if (!s.scores.length) return false;
      const avg = s.scores.reduce((a, b) => a + b, 0) / s.scores.length;
      return avg >= minScore;
    })
    .map((s) => s.text.trim())
    .join(' ')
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
  // Two copies: the original, and a boosted copy where a quiet lecturer is as loud as a loud one.
  // The speech detector listens to the boosted copy, so faint speech isn't mistaken for silence.
  const raw = await decodeAudio(opts.ffmpegPath, opts.file);
  let boosted = raw;
  if (opts.cleanUp !== false) {
    try {
      boosted = await decodeAudio(opts.ffmpegPath, opts.file, CLEAN_UP_FILTER);
      if (Math.abs(boosted.length - raw.length) > SAMPLE_RATE) boosted = raw; // should never happen, but stay safe
    } catch {
      boosted = raw;
    }
  }
  // Parakeet evens out the volume by itself (tests showed the boosted copy doesn't help it), so it
  // gets the original. Whisper invents words in quiet audio, so it gets the boosted copy.
  const samples = opts.models.kind === 'parakeet' ? raw : boosted;
  const duration = samples.length / SAMPLE_RATE;

  // Find the parts where someone is actually talking. Long silences and room noise are skipped, and
  // so is quiet chatter far from the mic: that is where the AI used to "invent" random words.
  const fs = require('fs');
  let regions = null;
  const vadModel = opts.models.tenVad && fs.existsSync(opts.models.tenVad) ? opts.models.tenVad : opts.models.vad;
  if (opts.skipSilence !== false && vadModel && fs.existsSync(vadModel) && duration > 1) {
    progress({ step: 'Finding the speech', percent: null });
    try {
      const kind = vadModel === opts.models.tenVad ? 'ten' : 'silero';
      // Settings chosen to only skip parts that are clearly empty: on noisy lecture audio, a stricter
      // detector starts throwing away real speech.
      const found = speechRegions(sherpa, vadModel, boosted, { kind, threshold: kind === 'ten' ? 0.3 : 0.1, maxGap: 2, pad: 0.6 });
      const kept = opts.dropFaint === false ? found : dropFaintRegions(raw, found);
      const speechTime = kept.reduce((t, [a, b]) => t + (b - a), 0);
      // Safety net: a lecture is mostly talking. If the detector found speech in less than a quarter
      // of it, it probably failed on this recording, so listen to everything rather than lose words.
      if (speechTime >= duration * 0.25) regions = kept;
    } catch {
      regions = null;
    }
  }
  boosted = null; // a long lecture takes a lot of memory: let the spare copy go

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
    const result = recognizer.getResult(stream);
    const text = cleanText(opts.dropUnsure === false ? result.text : dropUnsureSentences(result));
    if (text) segments.push({ start: round(p.start), end: round(p.end), speaker: p.speaker, text });
  }
  progress({ step: 'Done', percent: 100 });
  return { duration: round(duration), speakerCount, segments, language: opts.models.kind === 'parakeet' ? 'en' : language };
}

function round(x) {
  return Math.round(x * 100) / 100;
}

module.exports = { transcribe, makeRecognizer, speechRegions, clipToSpeech, cleanText, dropFaintRegions, dropUnsureSentences, loudness, CLEAN_UP_FILTER, decodeAudio, mergeTurns, renumberSpeakers, splitRange, SAMPLE_RATE };
