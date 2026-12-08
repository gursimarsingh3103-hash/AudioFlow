// Live captions while recording. Runs in its own background process.
// The window sends small pieces of 16 kHz audio. A voice detector finds where each sentence
// starts and stops, and Whisper writes it down. Everything stays on this computer.
const { cleanText, SAMPLE_RATE } = require('./transcriber');

const post = (m) => process.parentPort.postMessage(m);
const WINDOW = 512; // the voice detector looks at 32 ms at a time
const PARTIAL_EVERY = 1.5; // seconds between "still talking" updates

let vad;
let recognizer;
let leftover = new Float32Array(0);
let current = []; // audio of the sentence being spoken right now (for the grey "typing" line)
let currentLen = 0;
let lastPartialAt = 0;
let heard = 0; // seconds of audio received

function recognize(samples) {
  if (samples.length < SAMPLE_RATE * 0.3) return '';
  const stream = recognizer.createStream();
  stream.setOption('max_tokens_per_second', '15');
  stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
  recognizer.decode(stream);
  const text = cleanText(recognizer.getResult(stream).text);
  // Whisper "hears" these in silence or noise; they are not real speech.
  if (/^[\s.,!?♪*()[\]-]*$/.test(text) || /^\(?\[?(music|silence|blank_audio|applause|inaudible)\]?\)?\.?$/i.test(text)) return '';
  return text;
}

function concat(parts, len) {
  const out = new Float32Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function start({ models, vadModel, language }) {
  const sherpa = require('sherpa-onnx-node');
  vad = new sherpa.Vad(
    {
      sileroVad: { model: vadModel, threshold: 0.5, minSilenceDuration: 0.5, minSpeechDuration: 0.25, maxSpeechDuration: 12, windowSize: WINDOW },
      sampleRate: SAMPLE_RATE,
      numThreads: 1,
      debug: false,
    },
    60
  );
  recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      whisper: { encoder: models.encoder, decoder: models.decoder, language: language || '', task: 'transcribe' },
      tokens: models.tokens,
      numThreads: 2,
    },
  });
  post({ type: 'ready' });
}

function feed(samples) {
  const all = new Float32Array(leftover.length + samples.length);
  all.set(leftover);
  all.set(samples, leftover.length);
  let i = 0;
  for (; i + WINDOW <= all.length; i += WINDOW) {
    const win = all.subarray(i, i + WINDOW);
    vad.acceptWaveform(win);
    if (vad.isDetected()) {
      current.push(win.slice());
      currentLen += WINDOW;
    }
  }
  leftover = all.slice(i);
  heard += samples.length / SAMPLE_RATE;

  // Finished sentences.
  let finished = false;
  while (!vad.isEmpty()) {
    // `false`: copy the audio, because Electron does not allow shared ("external") buffers.
    const seg = vad.front(false);
    vad.pop();
    const text = recognize(seg.samples);
    if (text) post({ type: 'final', text, start: seg.start / SAMPLE_RATE });
    finished = true;
  }
  if (finished) {
    current = [];
    currentLen = 0;
    post({ type: 'partial', text: '' });
  } else if (currentLen > SAMPLE_RATE && heard - lastPartialAt >= PARTIAL_EVERY) {
    lastPartialAt = heard;
    post({ type: 'partial', text: recognize(concat(current, currentLen)) });
  }
}

process.parentPort.on('message', (e) => {
  const m = e.data;
  try {
    if (m.type === 'start') start(m);
    else if (m.type === 'pcm' && vad) feed(new Float32Array(m.samples));
  } catch (err) {
    post({ type: 'error', message: err && err.message ? err.message : String(err) });
  }
});
