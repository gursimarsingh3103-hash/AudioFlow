// Background helper that turns the microphone sound into an MP3 while you record.
// Every few seconds it saves what it has on the phone, so a recording survives
// if the app is closed or the phone runs out of battery.
import { Mp3Encoder } from './vendor/lamejs.js';
import { put, updateLecture } from './db.js';
import { Resampler, toInt16 } from './audio-utils.js';

const MP3_RATE = 24000; // clear for speech, small files (about 30 MB per hour)
const MP3_KBPS = 64;
const PCM_RATE = 16000; // what the speech-to-text model needs
const SAVE_EVERY_S = 5;

let job = null;

function concat(parts, Type) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Type(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function save(final = false) {
  const j = job;
  if (!j) return Promise.resolve();
  const mp3 = concat(j.mp3Parts, Uint8Array);
  const pcm = concat(j.pcmParts, Int16Array);
  j.mp3Parts = [];
  j.pcmParts = [];
  const seq = j.seq++;
  const pcmStart = j.pcmWritten;
  j.pcmWritten += pcm.length;
  const duration = j.pcmWritten / PCM_RATE;
  // Saves happen one after the other, in order.
  j.chain = j.chain.then(async () => {
    if (mp3.length) await put('mp3', { id: j.id, seq, data: mp3 });
    if (pcm.length) await put('pcm', { id: j.id, seq, start: pcmStart, data: pcm });
    await updateLecture(j.id, (r) => ({ ...r, duration, mp3Size: (r.mp3Size || 0) + mp3.length, status: final ? 'recorded' : r.status }));
  }).catch((err) => self.postMessage({ type: 'error', message: String(err && err.message || err) }));
  return j.chain;
}

function onAudio(samples) {
  const j = job;
  if (!j) return;
  const a = toInt16(j.toMp3.process(samples));
  j.mp3Pending = j.mp3Pending ? concat([j.mp3Pending, a], Int16Array) : a;
  const block = 1152;
  const whole = j.mp3Pending.length - (j.mp3Pending.length % block);
  for (let i = 0; i < whole; i += block) {
    const out = j.encoder.encodeBuffer(j.mp3Pending.subarray(i, i + block));
    if (out.length) j.mp3Parts.push(new Uint8Array(out));
  }
  j.mp3Pending = j.mp3Pending.slice(whole);
  const speech = j.toPcm.process(samples);
  j.pcmParts.push(toInt16(speech));
  if (j.captions) j.captions.postMessage({ samples: speech }, [speech.buffer]); // live captions
  j.sinceSave += samples.length / j.inRate;
  if (j.sinceSave >= SAVE_EVERY_S) {
    j.sinceSave = 0;
    save();
    self.postMessage({ type: 'saved', seconds: (j.pcmWritten) / PCM_RATE });
  }
}

async function finish() {
  const j = job;
  if (!j) return;
  if (j.mp3Pending && j.mp3Pending.length) {
    const out = j.encoder.encodeBuffer(j.mp3Pending);
    if (out.length) j.mp3Parts.push(new Uint8Array(out));
  }
  const end = j.encoder.flush();
  if (end.length) j.mp3Parts.push(new Uint8Array(end));
  await save(true);
  const duration = j.pcmWritten / PCM_RATE;
  job = null;
  self.postMessage({ type: 'stopped', id: j.id, duration });
}

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'start') {
    job = {
      id: m.id,
      inRate: m.sampleRate,
      toMp3: new Resampler(m.sampleRate, MP3_RATE),
      toPcm: new Resampler(m.sampleRate, PCM_RATE),
      encoder: new Mp3Encoder(1, MP3_RATE, MP3_KBPS),
      mp3Pending: null,
      mp3Parts: [],
      pcmParts: [],
      seq: 0,
      pcmWritten: 0,
      sinceSave: 0,
      chain: Promise.resolve(),
      captions: m.captionsPort || null,
    };
    m.port.onmessage = (ev) => {
      if (ev.data.type === 'audio') onAudio(ev.data.samples);
      if (ev.data.type === 'flushed') finish();
    };
    self.postMessage({ type: 'started' });
  }
};
