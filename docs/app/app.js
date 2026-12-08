// AudioFlow for phones: the screens and buttons.
// Recording -> encoder-worker.js, transcription -> transcribe-worker.js, storage -> db.js,
// Google Drive -> drive.js. Everything runs on the phone; no account or key is needed.
import * as db from './db.js';
import * as drive from './drive.js';
import { toText, toMarkdown, toSrt, clock, paragraphs } from './exporters.js';
import { toInt16 } from './audio-utils.js';

const VERSION = '0.1.0';
const $ = (id) => document.getElementById(id);

// ---------- Settings ----------
const DEFAULTS = {
  model: 'base',
  language: '',
  autoTranscribe: true,
  aiPlatform: 'chatgpt',
  aiCustomUrl: '',
  aiPrompt:
    'Here is the transcript of a lecture. Turn it into clear study notes: a short summary, the key ideas as headings with bullet points, important definitions, and 5 practice questions with answers.',
};
let settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('af-settings') || '{}') };
const saveSettings = () => localStorage.setItem('af-settings', JSON.stringify(settings));

// Same list as the desktop app. "prefill" = the website accepts the text in its address.
const AI_PLATFORMS = {
  chatgpt: { label: 'ChatGPT', url: 'https://chatgpt.com/', prefill: 'https://chatgpt.com/?q=' },
  claude: { label: 'Claude', url: 'https://claude.ai/new', prefill: 'https://claude.ai/new?q=' },
  gemini: { label: 'Gemini', url: 'https://gemini.google.com/app' },
  copilot: { label: 'Microsoft Copilot', url: 'https://copilot.microsoft.com/' },
  perplexity: { label: 'Perplexity', url: 'https://www.perplexity.ai/', prefill: 'https://www.perplexity.ai/search?q=' },
  notebooklm: { label: 'NotebookLM', url: 'https://notebooklm.google.com/' },
  custom: { label: 'Other (my own link)', url: '' },
};
const MAX_PREFILL_URL = 7000;

const LANGUAGES = [
  ['', 'Detect automatically'], ['en', 'English'], ['hi', 'Hindi'], ['pa', 'Punjabi'], ['ur', 'Urdu'], ['bn', 'Bengali'],
  ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['nl', 'Dutch'],
  ['ru', 'Russian'], ['uk', 'Ukrainian'], ['pl', 'Polish'], ['tr', 'Turkish'], ['ar', 'Arabic'], ['fa', 'Persian'],
  ['zh', 'Chinese'], ['ja', 'Japanese'], ['ko', 'Korean'], ['vi', 'Vietnamese'], ['id', 'Indonesian'], ['ta', 'Tamil'],
  ['te', 'Telugu'], ['mr', 'Marathi'], ['gu', 'Gujarati'], ['sv', 'Swedish'],
];

// ---------- Small helpers ----------
let toastTimer;
function toast(msg, ms = 3500) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}
function banner(msg) {
  $('banner').textContent = msg || '';
  $('banner').classList.toggle('hidden', !msg);
}
const mb = (bytes) => (bytes / 1e6).toFixed(bytes > 1e7 ? 0 : 1) + ' MB';
const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const safeName = (s) => (s || 'Lecture').replace(/[\\/:*?"<>|]+/g, '-').trim().slice(0, 80) || 'Lecture';
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// Keeps the screen on while recording or transcribing (phones stop web apps when the screen locks).
let wakeLock = null;
let wakeWanted = 0;
async function keepAwake(on) {
  wakeWanted = Math.max(0, wakeWanted + (on ? 1 : -1));
  try {
    if (wakeWanted && !wakeLock && 'wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => (wakeLock = null));
    } else if (!wakeWanted && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    /* not supported on this phone: the hint on screen tells people to keep it on */
  }
}

// ---------- Recording ----------
let rec = null; // the recording in progress

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
function defaultTitle(d = new Date()) {
  return 'Lecture ' + d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ', ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

async function startRecording() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1 },
    });
  } catch (err) {
    toast(isIOS
      ? 'AudioFlow needs the microphone. Open Settings › Safari › Microphone (or the AudioFlow app) and choose Allow.'
      : 'AudioFlow needs the microphone. Tap the lock icon next to the address, or your phone settings, and allow it.', 7000);
    return;
  }
  const id = newId();
  const now = new Date();
  await db.put('lectures', { id, title: defaultTitle(now), createdAt: now.getTime(), duration: 0, status: 'recording', bookmarks: [], transcript: null });

  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  await ctx.audioWorklet.addModule('recorder-worklet.js');
  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'audioflow-capture');
  const mute = ctx.createGain();
  mute.gain.value = 0;
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(node);
  source.connect(analyser);
  node.connect(mute).connect(ctx.destination);

  const worker = new Worker('encoder-worker.js', { type: 'module' });
  const channel = new MessageChannel();
  node.port.postMessage({ port: channel.port1 }, [channel.port1]);
  worker.postMessage({ type: 'start', id, sampleRate: ctx.sampleRate, port: channel.port2 }, [channel.port2]);
  worker.onmessage = (e) => {
    if (e.data.type === 'stopped') finishRecording(e.data);
    if (e.data.type === 'error') toast('Could not save: ' + e.data.message + ' (is the phone full?)', 8000);
  };
  if (ctx.state === 'suspended') await ctx.resume();
  ctx.onstatechange = () => {
    if (rec && !rec.paused && ctx.state !== 'running' && document.visibilityState === 'visible') ctx.resume().catch(() => {});
  };

  rec = { id, stream, ctx, node, worker, analyser, paused: false, elapsed: 0, since: performance.now(), hiddenAt: 0 };
  keepAwake(true);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  document.body.classList.add('recording');
  $('rec').classList.add('on');
  $('rec').setAttribute('aria-label', 'Stop recording');
  $('pause').classList.remove('hidden');
  $('mark').classList.remove('hidden');
  $('pause').textContent = 'Pause';
  $('rec-state').textContent = 'Recording…';
  tick();
  renderList();
}

function elapsed() {
  if (!rec) return 0;
  return rec.elapsed + (rec.paused ? 0 : (performance.now() - rec.since) / 1000);
}

function tick() {
  if (!rec) return;
  $('rec-time').textContent = clock(elapsed()).padStart(5, '0');
  drawLevel();
  requestAnimationFrame(tick);
}

function drawLevel() {
  const c = $('level');
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  if (!rec) return;
  const data = new Uint8Array(rec.analyser.fftSize);
  rec.analyser.getByteTimeDomainData(data);
  g.lineWidth = 3;
  const grad = g.createLinearGradient(0, 0, c.width, 0);
  grad.addColorStop(0, '#22d3ee');
  grad.addColorStop(0.5, '#818cf8');
  grad.addColorStop(1, '#f472b6');
  g.strokeStyle = rec.paused ? '#b8b8c0' : grad;
  g.beginPath();
  for (let i = 0; i < data.length; i++) {
    const x = (i / (data.length - 1)) * c.width;
    const y = c.height / 2 + ((data[i] - 128) / 128) * (c.height / 2) * 1.6;
    if (i) g.lineTo(x, y);
    else g.moveTo(x, y);
  }
  g.stroke();
}

function togglePause() {
  if (!rec) return;
  if (rec.paused) {
    rec.paused = false;
    rec.since = performance.now();
    rec.node.port.postMessage({ cmd: 'resume' });
    $('pause').textContent = 'Pause';
    $('rec-state').textContent = 'Recording…';
  } else {
    rec.elapsed = elapsed();
    rec.paused = true;
    rec.node.port.postMessage({ cmd: 'pause' });
    $('pause').textContent = 'Resume';
    $('rec-state').textContent = 'Paused';
  }
}

async function addBookmark() {
  if (!rec) return;
  const t = Math.round(elapsed());
  await db.updateLecture(rec.id, (r) => ({ ...r, bookmarks: [...(r.bookmarks || []), { t }] }));
  toast('Bookmark added at ' + clock(t));
}

function stopRecording() {
  if (!rec || rec.stopping) return;
  rec.stopping = true;
  $('rec-state').textContent = 'Saving…';
  rec.node.port.postMessage({ cmd: 'pause' });
  rec.node.port.postMessage({ cmd: 'flush' });
}

async function finishRecording({ id }) {
  const r = rec;
  rec = null;
  r.stream.getTracks().forEach((t) => t.stop());
  r.ctx.close().catch(() => {});
  r.worker.terminate();
  keepAwake(false);
  document.body.classList.remove('recording');
  $('rec').classList.remove('on');
  $('rec').setAttribute('aria-label', 'Start recording');
  $('pause').classList.add('hidden');
  $('mark').classList.add('hidden');
  $('rec-state').textContent = 'Saved';
  $('rec-time').textContent = '00:00';
  drawLevel();
  banner('');
  await renderList();
  await openDetail(id);
  if (settings.autoTranscribe) transcribe(id);
}

// Phones pause web apps in the background. Warn if that happened during a recording.
document.addEventListener('visibilitychange', () => {
  if (!rec) return;
  if (document.visibilityState === 'hidden') {
    rec.hiddenAt = Date.now();
  } else {
    keepAwake(true).then(() => keepAwake(false));
    if (rec.ctx.state !== 'running' && !rec.paused) rec.ctx.resume().catch(() => {});
    const away = rec.hiddenAt ? (Date.now() - rec.hiddenAt) / 1000 : 0;
    rec.hiddenAt = 0;
    if (away > 3) {
      banner(isIOS
        ? `AudioFlow was in the background for ${clock(away)}. iPhone pauses the microphone then, so the recording may have a gap. Keep AudioFlow open while recording.`
        : `AudioFlow was in the background for ${clock(away)}. Some phones pause the microphone then. Keep AudioFlow open while recording.`);
    }
  }
});
window.addEventListener('beforeunload', (e) => {
  if (rec || transcribing) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// ---------- Importing audio files ----------
// Turns any audio file into the 16 kHz sound the speech model needs, saved in pieces.
async function makePcm(id, blob) {
  const bytes = await blob.arrayBuffer();
  let audio;
  try {
    audio = await new OfflineAudioContext(1, 16000, 16000).decodeAudioData(bytes.slice(0));
  } catch {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    audio = await ctx.decodeAudioData(bytes);
    ctx.close();
  }
  const length = Math.ceil(audio.duration * 16000);
  const off = new OfflineAudioContext(1, length, 16000);
  const src = off.createBufferSource();
  src.buffer = audio;
  src.connect(off.destination);
  src.start();
  const mono = (await off.startRendering()).getChannelData(0);
  await db.deletePieces('pcm', id);
  const piece = 16000 * 30;
  for (let i = 0, seq = 0; i < mono.length; i += piece, seq++) {
    await db.put('pcm', { id, seq, start: i, data: toInt16(mono.subarray(i, i + piece)) });
  }
  return audio.duration;
}

async function importFile(file) {
  if (!file) return;
  const id = newId();
  const title = file.name.replace(/\.[^.]+$/, '') || defaultTitle();
  toast('Importing ' + file.name + '…', 10000);
  try {
    await db.put('files', { id, blob: file, name: file.name });
    await db.put('lectures', { id, title, createdAt: Date.now(), duration: 0, status: 'recorded', bookmarks: [], transcript: null, imported: true, mp3Size: file.size });
    const duration = await makePcm(id, file);
    await db.updateLecture(id, { duration });
    toast('Imported');
    await renderList();
    await openDetail(id);
    if (settings.autoTranscribe) transcribe(id);
  } catch (err) {
    await db.deleteLecture(id);
    toast("Couldn't read this file. Try an MP3, M4A or WAV file, under about an hour long.", 7000);
  }
}

// ---------- Transcription ----------
let tWorker = null;
let transcribing = null; // id
const queue = [];

function getWorker() {
  if (!tWorker) {
    tWorker = new Worker('transcribe-worker.js', { type: 'module' });
    tWorker.onmessage = onWorkerMessage;
    tWorker.onerror = (e) => {
      toast("Couldn't load the speech engine. The first time, it needs internet (then it works offline). Connect and try again.", 8000);
      tWorker = null;
      endTranscription();
    };
  }
  return tWorker;
}

async function transcribe(id) {
  if (transcribing === id || queue.includes(id)) return;
  if (transcribing) {
    queue.push(id);
    await db.updateLecture(id, { status: 'queued' });
    refreshDetail(id);
    return;
  }
  transcribing = id;
  keepAwake(true);
  const lec = await db.get('lectures', id);
  const pcm = await db.pieces('pcm', id).then((p) => p.length).catch(() => 0);
  if (!pcm) {
    // Already transcribed once (the speech copy was removed to save space): make it again from the audio.
    showProgress(id, 0, 'Preparing the audio…');
    try {
      await makePcm(id, await db.audioBlob(id));
    } catch {
      toast("Couldn't read this recording's audio.");
      return endTranscription();
    }
  }
  await db.updateLecture(id, { status: 'transcribing' });
  showProgress(id, 0, lec && lec.duration > 1800 ? 'Starting… long lectures take a while. Keep AudioFlow open.' : 'Starting…');
  getWorker().postMessage({ type: 'transcribe', id, model: settings.model, language: settings.language });
}

let downloadShown = false;
async function onWorkerMessage(e) {
  const m = e.data;
  if (m.type === 'download') {
    downloadShown = true;
    const text = `Downloading the speech model (first time only): ${mb(m.loaded)} of ${mb(m.total)}`;
    if (transcribing) showProgress(transcribing, m.loaded / m.total, text);
    $('model-status').textContent = text;
  } else if (m.type === 'loaded') {
    $('model-status').textContent = 'Ready. Transcription now works without internet.';
    localStorage.setItem('af-model-ready-' + settings.model, '1');
  } else if (m.type === 'progress') {
    if (downloadShown) {
      localStorage.setItem('af-model-ready-' + settings.model, '1');
      downloadShown = false;
    }
    showProgress(m.id, m.done, `Transcribing… ${Math.round(m.done * 100)}%`);
    if (current && current.id === m.id) renderTranscript({ ...current, transcript: { segments: m.segments } });
  } else if (m.type === 'done') {
    await db.updateLecture(m.id, (r) => ({ ...r, status: 'transcribed', transcript: { segments: m.segments, model: settings.model, language: settings.language, at: Date.now() } }));
    await db.deletePieces('pcm', m.id); // only needed for transcribing; saves space
    localStorage.setItem('af-model-ready-' + settings.model, '1');
    toast(m.segments.length ? 'Transcript ready' : 'No speech was found in this recording.');
    endTranscription();
  } else if (m.type === 'error') {
    const id = m.id || transcribing;
    if (id) await db.updateLecture(id, { status: 'recorded' });
    if (m.message !== 'Stopped.') {
      const offline = !navigator.onLine || /fetch|network|load/i.test(m.message);
      toast(offline ? 'The speech model has to be downloaded once with internet (about 40 to 80 MB). Connect and try again.' : 'Transcription failed: ' + m.message, 8000);
    }
    if (m.id || transcribing) endTranscription();
  }
}

async function endTranscription() {
  const id = transcribing;
  transcribing = null;
  keepAwake(false);
  hideProgress();
  if (id) {
    await renderList();
    refreshDetail(id);
  }
  const next = queue.shift();
  if (next) transcribe(next);
}

function showProgress(id, frac, text) {
  if (!current || current.id !== id) return;
  $('progress').classList.remove('hidden');
  $('progress').querySelector('.bar span').style.width = Math.round(frac * 100) + '%';
  $('progress-text').textContent = text;
  $('transcribe').disabled = true;
}
function hideProgress() {
  $('progress').classList.add('hidden');
  $('transcribe').disabled = false;
}

// ---------- Home list ----------
function statusLabel(l) {
  return {
    recording: 'Recording…',
    transcribing: 'Transcribing…',
    queued: 'Waiting to transcribe',
    transcribed: 'Transcript ready',
  }[l.status] || 'Not transcribed yet';
}

async function renderList() {
  const lectures = await db.allLectures();
  $('list').innerHTML = '';
  $('empty').classList.toggle('hidden', lectures.length > 0);
  for (const l of lectures) {
    const li = document.createElement('li');
    const when = new Date(l.createdAt).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
    li.innerHTML = `<b></b><span class="muted">${when} · ${clock(l.duration)} · ${statusLabel(l)}</span>${l.drive && l.drive.audio ? '<span class="badge">Drive</span>' : ''}`;
    li.querySelector('b').textContent = l.title;
    li.onclick = () => (l.status === 'recording' && rec && rec.id === l.id ? null : openDetail(l.id));
    $('list').append(li);
  }
}

// ---------- One lecture ----------
let current = null;
let audioUrl = null;

async function openDetail(id) {
  current = await db.get('lectures', id);
  if (!current) return;
  $('home').classList.add('hidden');
  $('detail').classList.remove('hidden');
  $('back').classList.remove('hidden');
  if (location.hash !== '#lecture') history.pushState({ lecture: id }, '', '#lecture');
  window.scrollTo(0, 0);
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  const blob = await db.audioBlob(id);
  audioUrl = blob ? URL.createObjectURL(blob) : null;
  $('player').src = audioUrl || '';
  $('search').value = '';
  refreshDetail(id);
}

async function refreshDetail(id) {
  if (!current || current.id !== id) return;
  current = await db.get('lectures', id);
  if (!current) return;
  $('title').value = current.title;
  const size = current.mp3Size ? ' · ' + mb(current.mp3Size) : '';
  $('meta').textContent = `${new Date(current.createdAt).toLocaleString()} · ${clock(current.duration)}${size}`;
  const has = Boolean(current.transcript && current.transcript.segments && current.transcript.segments.length);
  $('transcribe').textContent = has ? 'Transcribe again' : current.status === 'queued' ? 'Waiting…' : 'Transcribe';
  $('transcribe').disabled = transcribing === id || current.status === 'queued';
  if (transcribing !== id) hideProgress();
  if (transcribing === id) $('transcribe').disabled = true;
  $('ai').disabled = !has;
  $('search').classList.toggle('hidden', !has);
  $('drive').classList.toggle('hidden', !drive.isConfigured());
  const d = current.drive || {};
  $('drive-status').innerHTML = '';
  if (d.audio || d.doc) {
    $('drive-status').append('Saved to Google Drive: ');
    if (d.audio) $('drive-status').append(link(d.audio.webViewLink, 'recording'));
    if (d.audio && d.doc) $('drive-status').append(' · ');
    if (d.doc) $('drive-status').append(link(d.doc.webViewLink, 'transcript'));
  }
  renderBookmarks();
  renderTranscript(current);
}

function link(href, text) {
  const a = document.createElement('a');
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  a.textContent = text;
  return a;
}

function renderBookmarks() {
  const box = $('bookmarks');
  box.innerHTML = '';
  for (const b of current.bookmarks || []) {
    const btn = document.createElement('button');
    btn.textContent = '🔖 ' + clock(b.t);
    btn.onclick = () => seek(b.t);
    box.append(btn);
  }
}

function renderTranscript(lec) {
  const box = $('transcript');
  const q = $('search').value.trim().toLowerCase();
  const segs = (lec.transcript && lec.transcript.segments) || [];
  box.innerHTML = '';
  if (!segs.length) {
    box.innerHTML = lec.status === 'transcribing' ? '' : '<p class="muted">No transcript yet. Tap "Transcribe": it runs on this phone and works without internet after the first time.</p>';
    return;
  }
  const frag = document.createDocumentFragment();
  for (const p of paragraphs(lec)) {
    if (q && !p.text.toLowerCase().includes(q)) continue;
    const div = document.createElement('div');
    div.className = 'seg';
    div.dataset.start = p.start;
    div.dataset.end = p.end;
    let html = escapeHtml(p.text);
    if (q) html = html.replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (x) => `<mark>${x}</mark>`);
    div.innerHTML = `<span class="t">${clock(p.start)}</span><span>${html}</span>`;
    div.onclick = () => seek(p.start);
    frag.append(div);
  }
  box.append(frag);
}

function seek(t) {
  const p = $('player');
  p.currentTime = t;
  p.play().catch(() => {});
}

$('player').addEventListener('timeupdate', () => {
  const t = $('player').currentTime;
  for (const el of $('transcript').children) {
    el.classList?.toggle('now', t >= +el.dataset.start && t < +el.dataset.end + 1.5);
  }
});

function goHome() {
  current = null;
  $('player').pause();
  $('detail').classList.add('hidden');
  $('home').classList.remove('hidden');
  $('back').classList.add('hidden');
  renderList();
}

// ---------- Save, share, AI ----------
function fileFor(kind) {
  const name = safeName(current.title);
  if (kind === 'txt') return new File([toText(current)], name + '.txt', { type: 'text/plain' });
  if (kind === 'md') return new File([toMarkdown(current)], name + '.md', { type: 'text/markdown' });
  if (kind === 'srt') return new File([toSrt(current)], name + '.srt', { type: 'application/x-subrip' });
  return null;
}

async function saveOrShare(kind) {
  let file;
  if (kind === 'audio') {
    const blob = await db.audioBlob(current.id);
    const stored = await db.get('files', current.id);
    const ext = stored ? (stored.name.match(/\.[^.]+$/) || ['.m4a'])[0] : '.mp3';
    file = new File([blob], safeName(current.title) + ext, { type: blob.type || 'audio/mpeg' });
  } else if (kind === 'copy') {
    await navigator.clipboard.writeText(toText(current));
    return toast('Transcript copied');
  } else {
    if (!current.transcript) return toast('Transcribe this lecture first.');
    file = fileFor(kind);
  }
  // On phones, the share sheet lets people "Save to Files", AirDrop, WhatsApp...
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: current.title });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

function fillAiDialog() {
  const sel = $('ai-platform');
  sel.innerHTML = '';
  for (const [k, v] of Object.entries(AI_PLATFORMS)) sel.append(new Option(v.label, k, false, k === settings.aiPlatform));
  $('ai-prompt').value = settings.aiPrompt;
  $('ai-custom').value = settings.aiCustomUrl;
  $('ai-custom-wrap').classList.toggle('hidden', settings.aiPlatform !== 'custom');
}

async function sendToAi() {
  settings.aiPlatform = $('ai-platform').value;
  settings.aiPrompt = $('ai-prompt').value.trim() || DEFAULTS.aiPrompt;
  settings.aiCustomUrl = $('ai-custom').value.trim();
  saveSettings();
  const platform = AI_PLATFORMS[settings.aiPlatform];
  const text = `${settings.aiPrompt}\n\n---\n\n${toText(current)}`;
  let url = settings.aiPlatform === 'custom' ? settings.aiCustomUrl : platform.url;
  let prefilled = false;
  if (platform.prefill && (platform.prefill + encodeURIComponent(text)).length <= MAX_PREFILL_URL) {
    url = platform.prefill + encodeURIComponent(text);
    prefilled = true;
  }
  if (!/^https:\/\//.test(url || '')) return toast('Type the web address of your AI (it starts with https://).');
  // Phones only allow copying and opening pages straight after a tap, so both start right away.
  const copying = navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject();
  window.open(url, '_blank', 'noopener');
  let copied = true;
  try {
    await copying;
  } catch {
    copied = false;
  }
  $('ai-dialog').close();
  const name = settings.aiPlatform === 'custom' ? 'your AI' : platform.label;
  toast(prefilled ? `Opened ${name} with the transcript typed in.` : copied ? `Copied. In ${name}, tap the message box and choose Paste.` : `Opened ${name}. Use "Copy transcript" under Save or share, then paste it there.`, 7000);
}

// ---------- Google Drive ----------
async function uploadToDrive(id) {
  const lec = await db.get('lectures', id);
  if (!lec) return;
  if (!navigator.onLine) return toast('Connect to the internet to save to Google Drive.');
  if (!drive.isSignedIn()) return drive.signIn({ upload: id });
  const showing = current && current.id === id;
  if (showing) $('drive-status').textContent = 'Saving to Google Drive…';
  try {
    const blob = await db.audioBlob(id);
    const stored = await db.get('files', id);
    const ext = stored ? (stored.name.match(/\.[^.]+$/) || ['.m4a'])[0] : '.mp3';
    const out = await drive.uploadLecture({
      title: lec.title,
      audio: blob,
      audioName: safeName(lec.title) + ext,
      transcript: lec.transcript && lec.transcript.segments.length ? toText(lec) : '',
    });
    await db.updateLecture(id, { drive: out });
    toast('Saved to your Google Drive, in the AudioFlow folder.');
  } catch (err) {
    if (err instanceof drive.NeedSignIn) return drive.signIn({ upload: id });
    toast(err.message, 8000);
  }
  refreshDetail(id);
  renderList();
}

function renderDriveSettings() {
  $('drive-settings').classList.toggle('hidden', !drive.isConfigured());
  const connected = drive.wasConnected();
  $('drive-account').textContent = connected
    ? 'Connected. AudioFlow can only see the files it saves there.'
    : 'Not connected. Use "Save to Google Drive" on a lecture to connect.';
  $('drive-connect').textContent = connected ? 'Disconnect Google Drive' : 'Connect Google Drive';
}

// ---------- Settings ----------
async function openSettings() {
  $('set-model').value = settings.model;
  const lang = $('set-lang');
  if (!lang.options.length) for (const [v, l] of LANGUAGES) lang.append(new Option(l, v));
  lang.value = settings.language;
  $('set-auto').checked = settings.autoTranscribe;
  $('model-status').textContent = localStorage.getItem('af-model-ready-' + settings.model) ? 'Downloaded. Transcription works without internet.' : 'Downloaded automatically the first time you transcribe.';
  renderDriveSettings();
  $('version').textContent = 'Version ' + VERSION;
  if (navigator.storage && navigator.storage.estimate) {
    const est = await navigator.storage.estimate();
    $('storage').textContent = `AudioFlow uses ${mb(est.usage || 0)} on this phone.`;
  }
  $('settings').showModal();
}

// ---------- Install tip ----------
function showInstallTip() {
  if (isStandalone || localStorage.getItem('af-hide-install')) return;
  const tip = $('install-tip');
  let deferred = null;
  const close = '<button class="btn ghost small" id="tip-close">Not now</button>';
  if (isIOS) {
    tip.innerHTML = '<b>Add AudioFlow to your Home Screen</b><br />Tap the Share button <b>⎋</b> in Safari, then <b>Add to Home Screen</b>. It then opens like an app and works offline.<br />' + close;
    tip.classList.remove('hidden');
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    tip.innerHTML = '<b>Install AudioFlow</b><br />Add it to your home screen. It works offline, like a normal app.<br /><button class="btn small" id="tip-install">Install</button> ' + close;
    tip.classList.remove('hidden');
    $('tip-install').onclick = async () => {
      deferred.prompt();
      await deferred.userChoice;
      tip.classList.add('hidden');
    };
    $('tip-close').onclick = hide;
  });
  const hide = () => {
    tip.classList.add('hidden');
    localStorage.setItem('af-hide-install', '1');
  };
  tip.addEventListener('click', (e) => e.target.id === 'tip-close' && hide());
}

// ---------- Wiring ----------
$('rec').onclick = () => (rec ? stopRecording() : startRecording());
$('pause').onclick = togglePause;
$('mark').onclick = addBookmark;
$('import').onchange = (e) => {
  importFile(e.target.files[0]);
  e.target.value = '';
};
$('back').onclick = () => (location.hash === '#lecture' ? history.back() : goHome());
window.addEventListener('popstate', () => {
  if (!$('detail').classList.contains('hidden')) goHome();
});
$('title').onchange = async () => {
  const title = $('title').value.trim() || defaultTitle(new Date(current.createdAt));
  current = await db.updateLecture(current.id, { title });
};
$('search').oninput = () => renderTranscript(current);
$('transcribe').onclick = () => transcribe(current.id);
$('cancel').onclick = () => {
  if (tWorker) {
    // Stopping mid-way: the quickest way is to restart the helper.
    tWorker.terminate();
    tWorker = null;
    const id = transcribing;
    db.updateLecture(id, { status: 'recorded' }).then(() => endTranscription());
  }
};
$('save').onclick = () => $('save-dialog').showModal();
document.querySelectorAll('[data-save]').forEach((b) => (b.onclick = () => saveOrShare(b.dataset.save)));
$('ai').onclick = () => {
  fillAiDialog();
  $('ai-dialog').showModal();
};
$('ai-platform').onchange = () => $('ai-custom-wrap').classList.toggle('hidden', $('ai-platform').value !== 'custom');
$('ai-go').onclick = sendToAi;
$('drive').onclick = () => uploadToDrive(current.id);
$('delete').onclick = async () => {
  if (!confirm(`Delete "${current.title}" from this phone? Copies you saved elsewhere are kept.`)) return;
  await db.deleteLecture(current.id);
  history.back();
};
$('open-settings').onclick = openSettings;
$('set-model').onchange = () => {
  settings.model = $('set-model').value;
  saveSettings();
  openSettings();
};
$('set-lang').onchange = () => {
  settings.language = $('set-lang').value;
  saveSettings();
};
$('set-auto').onchange = () => {
  settings.autoTranscribe = $('set-auto').checked;
  saveSettings();
};
$('download-model').onclick = () => {
  if (!navigator.onLine) return ($('model-status').textContent = 'Connect to the internet to download it.');
  $('model-status').textContent = 'Starting download…';
  getWorker().postMessage({ type: 'load', model: settings.model });
};
$('drive-connect').onclick = () => {
  if (drive.wasConnected()) {
    drive.signOut();
    renderDriveSettings();
  } else {
    drive.signIn(null);
  }
};

// ---------- Start ----------
async function start() {
  if (!('indexedDB' in window) || !window.AudioWorkletNode || !navigator.mediaDevices) {
    banner('This browser is too old for AudioFlow. On iPhone use Safari (iOS 16 or newer); on Android use Chrome.');
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
    // A new version was installed: reload, unless we're busy.
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!reloaded && !rec && !transcribing && navigator.serviceWorker.controller) {
        reloaded = true;
        location.reload();
      }
    });
  }
  // A recording that was cut off (app closed, battery died): keep what was saved.
  for (const l of await db.allLectures()) {
    if (l.status === 'recording') await db.updateLecture(l.id, { status: 'recorded', recovered: true });
    if (l.status === 'transcribing' || l.status === 'queued') await db.updateLecture(l.id, { status: 'recorded' });
  }
  await renderList();
  showInstallTip();
  const back = drive.handleRedirect();
  if (back && back.error) toast(back.error, 7000);
  if (back && back.after && back.after.upload) {
    await openDetail(back.after.upload);
    uploadToDrive(back.after.upload);
  } else if (back && !back.redirecting && !back.error) {
    toast('Google Drive connected');
  }
}
start();
