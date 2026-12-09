// Everything you see in the window. It talks to the main process only through window.api (see preload.js).
// window.api comes from preload.js (so `api` below is that bridge).
const $ = (s, root = document) => root.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const LANGUAGES = [
  ['', 'Detect automatically'], ['en', 'English'], ['hi', 'Hindi'], ['pa', 'Punjabi'], ['ur', 'Urdu'], ['bn', 'Bengali'],
  ['ta', 'Tamil'], ['te', 'Telugu'], ['mr', 'Marathi'], ['gu', 'Gujarati'], ['es', 'Spanish'], ['fr', 'French'],
  ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['nl', 'Dutch'], ['ru', 'Russian'], ['ar', 'Arabic'],
  ['tr', 'Turkish'], ['zh', 'Chinese'], ['ja', 'Japanese'], ['ko', 'Korean'], ['vi', 'Vietnamese'], ['id', 'Indonesian'],
];

let settings = {};
const jobs = {}; // recording id -> latest status from the main process

function toast(msg, ms = 3500) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), ms);
}

function clock(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

async function guard(fn) {
  try {
    return await fn();
  } catch (e) {
    toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 6000);
  }
}

// ---------------- Navigation ----------------
function show(view) {
  document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('hidden', v.id !== `view-${view}`));
  if (view === 'library') renderList();
  if (view === 'settings') renderSettings();
}
document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));

// ---------------- Recording ----------------
const rec = { id: null, media: null, stream: null, ctx: null, analyser: null, startedAt: 0, elapsedBefore: 0, paused: false, bookmarks: [], raf: 0, tick: 0 };

function elapsed() {
  return rec.elapsedBefore + (rec.paused || !rec.startedAt ? 0 : (performance.now() - rec.startedAt) / 1000);
}

async function loadMics() {
  try {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
    const sel = $('#micSelect');
    sel.innerHTML = devices.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || `Microphone ${i + 1}`)}</option>`).join('');
    if (settings.inputDeviceId && devices.some((d) => d.deviceId === settings.inputDeviceId)) sel.value = settings.inputDeviceId;
  } catch {
    /* ignore */
  }
}
$('#micSelect').addEventListener('change', (e) => api.setSettings({ inputDeviceId: e.target.value }).then((s) => (settings = s)));

function drawMeter() {
  const c = $('#meter');
  const g = c.getContext('2d');
  const data = new Uint8Array(rec.analyser.fftSize);
  const bars = 56;
  const history = new Array(bars).fill(0);
  const frame = () => {
    rec.analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += ((v - 128) / 128) ** 2;
    const level = rec.paused ? 0 : Math.min(1, Math.sqrt(sum / data.length) * 4);
    history.push(level);
    history.shift();
    g.clearRect(0, 0, c.width, c.height);
    const w = c.width / bars;
    history.forEach((l, i) => {
      const h = Math.max(3, l * c.height);
      g.fillStyle = rec.paused ? '#c9c6bf' : '#e5483d';
      g.fillRect(i * w + 2, (c.height - h) / 2, w - 4, h);
    });
    rec.raf = requestAnimationFrame(frame);
  };
  frame();
}

function renderLiveBookmarks() {
  $('#liveBookmarks').innerHTML = rec.bookmarks.map((b) => `<li>${clock(b.t)} — ${esc(b.label)}</li>`).join('');
}

// ---------------- Screen recording (only when switched on) ----------------
function showModal(id, on) {
  $(id).classList.toggle('hidden', !on);
}
$('#btnHelpClose').addEventListener('click', () => showModal('#screenHelp', false));
$('#btnOpenScreenSettings').addEventListener('click', () => api.openScreenSettings());

// Shows AudioFlow's picker and resolves with the chosen source id, or null if cancelled.
async function pickScreen() {
  if (api.platform === 'darwin' && ['denied', 'restricted'].includes(await api.screenAccess())) {
    showModal('#screenHelp', true);
    return null;
  }
  const { status, sources } = await api.screenSources(); // on a Mac the first time, this shows Apple's permission question
  if (api.platform === 'darwin' && status !== 'granted') {
    showModal('#screenHelp', true);
    return null;
  }
  if (!sources.length) throw new Error('No screen or window was found to record.');
  return new Promise((resolve) => {
    const grid = $('#sourceGrid');
    const sorted = [...sources].sort((a, b) => b.screen - a.screen);
    grid.innerHTML = sorted.map((src, i) => `<button class="source" data-i="${i}"><img src="${src.thumb}" alt="" /><span>${src.screen ? '🖥️ ' : ''}${esc(src.screen && sorted.filter((x) => x.screen).length === 1 ? 'Whole screen' : src.name)}</span></button>`).join('');
    const done = (v) => {
      showModal('#screenPicker', false);
      resolve(v);
    };
    grid.querySelectorAll('.source').forEach((b) => b.addEventListener('click', () => done(sorted[b.dataset.i].id)));
    $('#btnPickerCancel').onclick = () => done(null);
    showModal('#screenPicker', true);
  });
}

async function getScreenStream() {
  const id = await pickScreen();
  if (!id) return null;
  await api.chooseScreen(id);
  const video = { frameRate: { ideal: 15, max: 30 } };
  try {
    return await navigator.mediaDevices.getDisplayMedia({ video, audio: true });
  } catch {
    // Some computers can't record their own sound: record the screen and the microphone only.
    return navigator.mediaDevices.getDisplayMedia({ video, audio: false });
  }
}

function pickVideoMime() {
  const options = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,opus', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return options.find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

async function startRecording() {
  const allowed = await api.micAccess();
  if (!allowed) return toast('Microphone access is off. Turn it on in System Settings > Privacy & Security > Microphone.', 8000);
  const withScreen = $('#screenToggle').checked;
  rec.display = null;
  if (withScreen) {
    rec.display = await getScreenStream();
    if (!rec.display) return; // cancelled, or permission needed
  }
  const deviceId = $('#micSelect').value;
  rec.mic = await navigator.mediaDevices.getUserMedia({
    audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: true },
  });
  loadMics(); // labels become visible after permission is granted

  // Mix the microphone with the computer's sound (when recording the screen) into one track.
  rec.ctx = new AudioContext();
  const mix = rec.ctx.createMediaStreamDestination();
  rec.analyser = rec.ctx.createAnalyser();
  rec.analyser.fftSize = 1024;
  const micSrc = rec.ctx.createMediaStreamSource(rec.mic);
  micSrc.connect(mix);
  micSrc.connect(rec.analyser);
  const sysTrack = rec.display && rec.display.getAudioTracks().find((t) => t.readyState === 'live');
  if (sysTrack) {
    const sysSrc = rec.ctx.createMediaStreamSource(new MediaStream([sysTrack]));
    sysSrc.connect(mix);
    sysSrc.connect(rec.analyser);
  } else if (rec.display) {
    toast("Recording your screen and microphone. (This computer's own sound can't be recorded.)", 7000);
  }
  rec.stream = withScreen ? mix.stream : rec.mic; // used for live captions

  let mimeType = 'audio/webm;codecs=opus';
  let recordStream = rec.mic;
  if (rec.display) {
    mimeType = pickVideoMime();
    recordStream = new MediaStream([rec.display.getVideoTracks()[0], mix.stream.getAudioTracks()[0]]);
    rec.display.getVideoTracks()[0].addEventListener('ended', () => {
      if (rec.id) toast('Screen sharing stopped. AudioFlow keeps recording the sound until you press Stop.', 7000);
    });
  }
  rec.videoMime = rec.display ? mimeType : '';

  rec.starting = true;
  resetCaptions();
  const course = ['__new', ''].includes($('#courseSelect').value) ? '' : $('#courseSelect').value;
  const r = await api.startRecording($('#recTitle').value.trim() || 'Lecture', course, { screen: !!rec.display });
  rec.id = r.id;
  rec.starting = false;
  rec.bookmarks = [];
  rec.elapsedBefore = 0;
  rec.paused = false;
  rec.startedAt = performance.now();
  rec.media = new MediaRecorder(recordStream, rec.display ? { mimeType, videoBitsPerSecond: 1500000, audioBitsPerSecond: 128000 } : { mimeType, audioBitsPerSecond: 128000 });
  // Each recording sends its audio to its own file (never to whichever recording is "current").
  const myId = rec.id;
  rec.media.ondataavailable = async (e) => {
    if (e.data && e.data.size) api.sendChunk(myId, await e.data.arrayBuffer());
  };
  rec.media.start(1000);
  drawMeter();
  if (settings.liveCaptions) startCaptionAudio();
  rec.tick = setInterval(() => ($('#timer').textContent = clock(elapsed()).padStart(7, '0:')), 250);
  $('#btnRecord').classList.add('recording');
  $('#btnRecord').setAttribute('aria-label', 'Stop recording');
  $('#btnPause').disabled = false;
  $('#btnBookmark').disabled = false;
  $('#recTitle').disabled = true;
  $('#micSelect').disabled = true;
  $('#courseSelect').disabled = true;
  $('#screenToggle').disabled = true;
  $('#recHint').textContent = 'Recording. Press the button again to stop and save.';
  renderLiveBookmarks();
}

async function stopRecording() {
  const id = rec.id;
  const stopped = new Promise((r) => (rec.media.onstop = r));
  rec.media.stop();
  await stopped;
  await new Promise((r) => setTimeout(r, 300)); // let the last audio piece arrive
  rec.mic.getTracks().forEach((t) => t.stop());
  if (rec.display) rec.display.getTracks().forEach((t) => t.stop());
  cancelAnimationFrame(rec.raf);
  clearInterval(rec.tick);
  rec.ctx.close();
  stopCaptionAudio();
  $('#btnRecord').classList.remove('recording');
  $('#btnRecord').setAttribute('aria-label', 'Start recording');
  $('#btnPause').disabled = true;
  $('#btnPause').textContent = 'Pause';
  $('#btnBookmark').disabled = true;
  $('#recTitle').disabled = false;
  $('#micSelect').disabled = false;
  $('#courseSelect').disabled = false;
  $('#screenToggle').disabled = false;
  $('#recHint').textContent = rec.display ? 'Saving your MP3 and screen recording...' : 'Saving your MP3...';
  const bookmarks = rec.bookmarks;
  rec.id = null;
  await guard(async () => {
    await api.stopRecording(id, { bookmarks, videoMime: rec.videoMime });
    $('#recHint').innerHTML = 'Saved! Find it in your <b>Library</b>.';
    $('#recTitle').value = '';
    $('#timer').textContent = '0:00:00';
    $('#liveBookmarks').innerHTML = '';
    $('#captions').classList.add('hidden');
    selectedId = id;
    show('library');
  });
}

// ---------------- Live captions ----------------
const cap = { lines: [], partial: '' };

function resetCaptions() {
  cap.lines = [];
  cap.partial = '';
  $('#captionsStatus').textContent = '';
  $('#captionsText').innerHTML = '';
  $('#captions').classList.toggle('hidden', !settings.liveCaptions);
  if (settings.liveCaptions) $('#captionsStatus').textContent = 'Live captions appear here a few seconds after someone speaks.';
}

function renderCaptions() {
  const box = $('#captions');
  $('#captionsText').innerHTML = cap.lines.slice(-8).map((l) => `<span>${esc(l)}</span> `).join('') + (cap.partial ? `<span class="partial">${esc(cap.partial)}</span>` : '');
  box.scrollTop = box.scrollHeight;
}

api.onCaptions((d) => {
  if (!(rec.starting || d.id === rec.id)) return;
  if (d.type === 'status') {
    $('#captionsStatus').textContent = d.text;
  } else if (d.type === 'final') {
    $('#captionsStatus').textContent = '';
    cap.lines.push(d.text);
    cap.partial = '';
    renderCaptions();
  } else if (d.type === 'partial') {
    if (d.text) $('#captionsStatus').textContent = '';
    cap.partial = d.text;
    renderCaptions();
  }
});

// A second, 16 kHz copy of the microphone sound goes to the caption helper in small pieces.
async function startCaptionAudio() {
  try {
    rec.capCtx = new AudioContext({ sampleRate: 16000 });
    await rec.capCtx.audioWorklet.addModule('pcm-worklet.js');
    const node = new AudioWorkletNode(rec.capCtx, 'pcm-capture');
    const buf = new Float32Array(4000); // a quarter of a second
    let n = 0;
    node.port.onmessage = (e) => {
      if (!rec.id || rec.paused) return;
      const d = e.data;
      let i = 0;
      while (i < d.length) {
        const take = Math.min(d.length - i, buf.length - n);
        buf.set(d.subarray(i, i + take), n);
        n += take;
        i += take;
        if (n === buf.length) {
          api.sendPcm(rec.id, buf.slice().buffer);
          n = 0;
        }
      }
    };
    const mute = rec.capCtx.createGain();
    mute.gain.value = 0; // keeps the audio flowing without playing it through the speakers
    rec.capCtx.createMediaStreamSource(rec.stream).connect(node);
    node.connect(mute).connect(rec.capCtx.destination);
  } catch (e) {
    $('#captionsStatus').textContent = 'Live captions are not available on this computer. Your recording is not affected.';
  }
}

function stopCaptionAudio() {
  if (rec.capCtx) rec.capCtx.close().catch(() => {});
  rec.capCtx = null;
}

// ---------------- Courses ----------------
let courses = [];
let courseFilter = '__all'; // '__all', '__none' or a course name

async function refreshCourses() {
  courses = await api.courses();
  const keep = $('#courseSelect').value || settings.lastCourse || '';
  $('#courseSelect').innerHTML = `<option value="">No course</option>${courses.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}<option value="__new">+ New course…</option>`;
  $('#courseSelect').value = courses.includes(keep) ? keep : '';
  if (courseFilter !== '__all' && courseFilter !== '__none' && !courses.includes(courseFilter)) courseFilter = '__all';
  const count = (c) => all.filter((r) => (c === '__none' ? !r.course : r.course === c)).length;
  $('#courseFilter').innerHTML = `<option value="__all">All lectures (${all.length})</option>${courses.map((c) => `<option value="${esc(c)}">${esc(c)} (${count(c)})</option>`).join('')}${count('__none') && courses.length ? `<option value="__none">No course (${count('__none')})</option>` : ''}`;
  $('#courseFilter').value = courseFilter;
  const isCourse = courseFilter !== '__all' && courseFilter !== '__none';
  $('#btnCourseEdit').classList.toggle('hidden', !isCourse);
  if (!isCourse) $('#courseEdit').classList.add('hidden');
  $('#search').placeholder = isCourse ? `Search in ${courseFilter}` : 'Search titles, summaries and transcripts';
}

$('#courseSelect').addEventListener('change', (e) => {
  const v = e.target.value;
  $('#newCourseRow').classList.toggle('hidden', v !== '__new');
  if (v === '__new') return $('#newCourseName').focus();
  setSetting({ lastCourse: v });
});
async function addCourseFromRecord() {
  const name = await api.addCourse($('#newCourseName').value);
  $('#newCourseName').value = '';
  $('#newCourseRow').classList.add('hidden');
  settings = await api.setSettings({ lastCourse: name });
  await refreshCourses();
  $('#courseSelect').value = name;
  toast(`Course "${name}" added. New recordings go into it.`);
}
$('#btnAddCourse').addEventListener('click', () => guard(addCourseFromRecord));
$('#newCourseName').addEventListener('keydown', (e) => e.key === 'Enter' && guard(addCourseFromRecord));

$('#courseFilter').addEventListener('change', (e) => {
  courseFilter = e.target.value;
  renderList();
});
$('#btnCourseEdit').addEventListener('click', () => {
  $('#courseEdit').classList.toggle('hidden');
  $('#courseRename').value = courseFilter;
});
$('#btnCourseRename').addEventListener('click', () => guard(async () => {
  const to = $('#courseRename').value.trim();
  await api.renameCourse(courseFilter, to);
  courseFilter = to;
  $('#courseEdit').classList.add('hidden');
  renderList();
}));
$('#btnCourseRemove').addEventListener('click', () => guard(async () => {
  if (!confirm(`Remove the course "${courseFilter}"? Its lectures are kept; they just won't be in a course any more.`)) return;
  await api.removeCourse(courseFilter);
  courseFilter = '__all';
  renderList();
}));

// Ignore extra clicks while a recording is starting or stopping, so one click = one recording.
let recBusy = false;
$('#btnRecord').addEventListener('click', async () => {
  if (recBusy) return;
  recBusy = true;
  $('#btnRecord').disabled = true;
  try {
    await guard(() => (rec.id ? stopRecording() : startRecording()));
  } finally {
    recBusy = false;
    $('#btnRecord').disabled = false;
  }
});
$('#btnPause').addEventListener('click', () => {
  if (!rec.media) return;
  if (rec.paused) {
    rec.media.resume();
    rec.paused = false;
    rec.startedAt = performance.now();
    $('#btnPause').textContent = 'Pause';
  } else {
    rec.media.pause();
    rec.elapsedBefore = elapsed();
    rec.paused = true;
    $('#btnPause').textContent = 'Resume';
  }
});
function addBookmark() {
  if (!rec.id) return;
  rec.bookmarks.push({ t: Math.round(elapsed() * 10) / 10, label: `Bookmark ${rec.bookmarks.length + 1}` });
  renderLiveBookmarks();
}
$('#btnBookmark').addEventListener('click', addBookmark);
document.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() === 'b' && rec.id && !/input|textarea|select/i.test(document.activeElement.tagName)) addBookmark();
});
$('#btnImport').addEventListener('click', () => guard(async () => {
  const r = await api.importAudio();
  if (r) {
    selectedId = r.id;
    show('library');
  }
}));

// ---------------- Library ----------------
let all = [];
let selectedId = null;

function statusChip(r) {
  const j = jobs[r.id];
  if (j && (j.state === 'working' || j.state === 'queued')) return `<span class="chip work">${esc(j.step)}${j.percent != null ? ` ${j.percent}%` : ''}</span>`;
  if (j && j.state === 'error') return '<span class="chip err">Problem</span>';
  const chips = [];
  if (r.transcript) chips.push('<span class="chip ok">Transcript</span>');
  if (r.summary) chips.push('<span class="chip ok">Summary</span>');
  if (r.hasLocalVideo) chips.push('<span class="chip">Video</span>');
  if (r.drive && r.drive.audioId) chips.push('<span class="chip ok">On Drive</span>');
  if (!r.hasLocalAudio && r.drive && r.drive.audioId) chips.push('<span class="chip">Drive only</span>');
  return chips.join('');
}

function transcriptText(r) {
  return ((r.transcript && r.transcript.segments) || []).map((s) => s.text).join(' ');
}

function highlight(text, q) {
  if (!q) return esc(text);
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return esc(text);
  return esc(text.slice(0, i)) + '<mark>' + esc(text.slice(i, i + q.length)) + '</mark>' + esc(text.slice(i + q.length));
}

function summaryText(r) {
  return r.summary ? [r.summary.text || '', ...(r.summary.points || [])].join(' ') : '';
}

async function renderList() {
  all = await api.list();
  await refreshCourses();
  const q = $('#search').value.trim();
  const ql = q.toLowerCase();
  const inCourse = (r) => courseFilter === '__all' || (courseFilter === '__none' ? !r.course : r.course === courseFilter);
  const matches = (r) => !q || [r.title, transcriptText(r), r.notes || '', r.aiNotes || '', summaryText(r)].some((t) => t.toLowerCase().includes(ql));
  const items = all.filter((r) => inCourse(r) && matches(r));
  $('#libEmpty').classList.toggle('hidden', all.length > 0);
  $('#recList').innerHTML = items.map((r) => {
    let snip = '';
    if (q) {
      const t = transcriptText(r);
      const i = t.toLowerCase().indexOf(q.toLowerCase());
      if (i >= 0) snip = `<div class="snip">…${highlight(t.slice(Math.max(0, i - 40), i + q.length + 60), q)}…</div>`;
    }
    const courseChip = r.course && courseFilter === '__all' ? `<span class="chip course">${esc(r.course)}</span>` : '';
    return `<li class="rec-item ${r.id === selectedId ? 'selected' : ''}" data-id="${r.id}">
      <div class="t">${highlight(r.title, q)}</div>
      <div class="m">${new Date(r.createdAt).toLocaleDateString()} · ${clock(r.duration)} ${courseChip}${statusChip(r)}</div>${snip}</li>`;
  }).join('');
  if (all.length && !items.length) $('#recList').innerHTML = `<p class="empty">${q ? 'Nothing found.' : 'No lectures in this course yet.'}</p>`;
  document.querySelectorAll('.rec-item').forEach((li) => li.addEventListener('click', () => {
    selectedId = li.dataset.id;
    renderList();
  }));
  renderDetail();
}
$('#search').addEventListener('input', () => renderList());

let detailTab = 'transcript';
let renderedDetailId = null;

function turnsOf(r) {
  const out = [];
  for (const s of (r.transcript && r.transcript.segments) || []) {
    const last = out[out.length - 1];
    if (last && last.speaker === s.speaker) {
      last.text += ' ' + s.text;
      last.end = s.end;
    } else out.push({ ...s });
  }
  return out;
}
const speakerLabel = (r, n) => (r.speakerNames && r.speakerNames[n]) || `Speaker ${n}`;

function renderDetail() {
  const box = $('#detail');
  const r = all.find((x) => x.id === selectedId);
  if (!r) {
    box.innerHTML = '<p class="empty">Pick a recording on the left.</p>';
    renderedDetailId = null;
    return;
  }
  // Keep the audio player playing if we only refresh the same recording.
  const audio = $('#player');
  const keepTime = renderedDetailId === r.id && audio ? { t: audio.currentTime, playing: !audio.paused } : null;
  renderedDetailId = r.id;
  const j = jobs[r.id];
  const busy = j && (j.state === 'working' || j.state === 'queued');
  const q = $('#search').value.trim();

  box.innerHTML = `
    <input class="detail-title" id="dTitle" value="${esc(r.title)}" />
    <div class="meta">
      <span>${new Date(r.createdAt).toLocaleString()}</span><span>${clock(r.duration)}</span>
      <select id="dCourse" title="Course"><option value="">No course</option>${courses.map((c) => `<option value="${esc(c)}" ${c === r.course ? 'selected' : ''}>${esc(c)}</option>`).join('')}<option value="__new">+ New course…</option></select>
      ${r.transcript ? `<span>${r.transcript.speakerCount || 0} speaker(s)</span>` : ''}
      ${r.drive && r.drive.audioLink ? `<a data-link="${esc(r.drive.audioLink)}">MP3 on Drive</a>` : ''}
      ${r.drive && r.drive.docLink ? `<a data-link="${esc(r.drive.docLink)}">Transcript on Drive</a>` : ''}
    </div>
    ${r.hasLocalVideo ? `<video id="player" controls preload="metadata" src="lr-media://video/${r.id}"></video>` : r.hasLocalAudio ? `<audio id="player" controls preload="metadata" src="lr-media://audio/${r.id}"></audio>` : '<p class="hint" style="text-align:left">The MP3 is stored on Google Drive only.</p>'}
    ${j && (busy || j.state === 'error') ? `<div class="status-line ${j.state === 'error' ? 'err' : ''}">${esc(j.step)}${j.percent != null && busy ? ` (${j.percent}%)` : ''}${busy && j.percent != null ? `<div class="progress"><div style="width:${j.percent}%"></div></div>` : ''}</div>` : ''}
    <div class="actions">
      <button class="btn" id="aTranscribe" ${busy || !r.hasLocalAudio ? 'disabled' : ''}>${r.transcript ? 'Transcribe again' : 'Transcribe'}</button>
      <div class="menu-wrap"><button class="btn ghost" id="aAi">Send to my AI ▾</button></div>
      <div class="menu-wrap"><button class="btn ghost" id="aExport" ${r.transcript ? '' : 'disabled'}>Export ▾</button></div>
      <button class="btn ghost" id="aDrive" ${busy ? 'disabled' : ''}>${r.drive && r.drive.audioId ? 'Update on Drive' : 'Save to Google Drive'}</button>
      <button class="btn ghost" id="aReveal">Show in folder</button>
      <button class="btn danger" id="aDelete">Delete</button>
    </div>
    <div id="transcribeForm" class="inline-form hidden">
      <label>Language <select id="tLang">${LANGUAGES.map(([v, l]) => `<option value="${v}" ${v === settings.language ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Speakers <select id="tSpk"><option value="0">Detect automatically</option>${[1, 2, 3, 4, 5, 6, 8, 10].map((n) => `<option value="${n}">${n}</option>`).join('')}</select></label>
      <button class="btn small" id="tGo">Start</button>
    </div>
    <div class="tabs">
      <button class="tab ${detailTab === 'summary' ? 'active' : ''}" data-tab="summary">Summary</button>
      <button class="tab ${detailTab === 'transcript' ? 'active' : ''}" data-tab="transcript">Transcript</button>
      <button class="tab ${detailTab === 'bookmarks' ? 'active' : ''}" data-tab="bookmarks">Bookmarks (${(r.bookmarks || []).length})</button>
      <button class="tab ${detailTab === 'notes' ? 'active' : ''}" data-tab="notes">Notes</button>
    </div>
    <div id="tabBody"></div>`;

  if (keepTime && $('#player')) {
    $('#player').currentTime = keepTime.t;
    if (keepTime.playing) $('#player').play();
  }

  const body = $('#tabBody');
  if (detailTab === 'transcript') {
    const turns = turnsOf(r);
    body.innerHTML = !r.transcript
      ? `<p class="empty">${busy ? 'Working on the transcript…' : 'No transcript yet. Press Transcribe.'}</p>`
      : turns.length === 0
        ? '<p class="empty">No speech was found in this recording.</p>'
        : turns.map((t) => `<div class="turn" data-start="${t.start}" data-end="${t.end}">
            <div class="who">${t.speaker ? `<button class="s${((t.speaker - 1) % 8) + 1}" data-speaker="${t.speaker}" title="Click to rename">${esc(speakerLabel(r, t.speaker))}</button>` : ''}<span class="time" data-seek="${t.start}">${clock(t.start)}</span></div>
            <p>${highlight(t.text, q)}</p></div>`).join('');
  } else if (detailTab === 'summary') {
    const s = r.summary;
    const summarizing = busy && j && j.kind === 'summary';
    body.innerHTML = `<div class="summary-box">${
      s
        ? `${s.text ? `<h3>Summary</h3><p>${highlight(s.text, q)}</p>` : ''}${(s.points || []).length ? `<h3>Key points</h3><ul>${s.points.map((p) => `<li>${highlight(p, q)}</li>`).join('')}</ul>` : ''}
           <p class="hint">Made on this computer by a free AI model. It can make mistakes, so check important details in the transcript.</p>
           <p><button class="btn ghost small" id="sMake" ${busy ? 'disabled' : ''}>Make again</button></p>`
        : `<p class="empty">${summarizing ? 'Working on the summary…' : r.transcript ? 'Get a short summary and the key points of this lecture. It is made on this computer, for free.' : 'Transcribe this recording first, then you can make a summary.'}</p>
           ${r.transcript && !summarizing ? `<p style="text-align:center"><button class="btn" id="sMake" ${busy ? 'disabled' : ''}>Make summary</button></p><p class="hint" id="sNote"></p>` : ''}`
    }</div>`;
    if ($('#sNote')) api.summaryModelReady().then((ready) => {
      if (!ready && $('#sNote')) $('#sNote').textContent = 'The first time, AudioFlow downloads a free AI model (about 1.1 GB). After that it works offline.';
    });
  } else if (detailTab === 'bookmarks') {
    const bms = r.bookmarks || [];
    body.innerHTML = bms.length
      ? bms.map((b, i) => `<div class="bm"><span class="time" data-seek="${b.t}">${clock(b.t)}</span><input data-bm="${i}" value="${esc(b.label)}" /><button class="btn ghost small" data-bmdel="${i}">Remove</button></div>`).join('')
      : '<p class="empty">No bookmarks. While recording, press B to mark important moments.</p>';
    if (r.hasLocalAudio) body.insertAdjacentHTML('beforeend', '<p><button class="btn ghost small" id="bmAdd">Add bookmark at current play position</button></p>');
  } else {
    body.innerHTML = `
      <div class="field"><span>My notes</span><textarea id="nMine" rows="6" placeholder="Anything you want to remember">${esc(r.notes || '')}</textarea></div>
      <div class="field"><span>AI study notes</span><textarea id="nAi" rows="12" placeholder="Use “Send to my AI”, then paste the notes your AI wrote here so they are saved with this lecture.">${esc(r.aiNotes || '')}</textarea></div>
      <small class="hint" style="text-align:left">Notes save automatically.</small>`;
  }
  wireDetail(r);
}

// A clear, stay-on-screen explanation of what to do in the AI website.
function showAiNotice(res) {
  const keys = api.platform === 'darwin' ? 'Cmd + V' : 'Ctrl + V';
  document.querySelector('.ai-notice')?.remove();
  const box = document.createElement('div');
  box.className = 'ai-notice';
  const steps = res.prefilled
    ? `<li>${esc(res.label)} opened with your transcript already typed in.</li><li>Just press <b>Enter</b> (or the send arrow).</li>`
    : `<li>${res.opened ? `${esc(res.label)} is opening in your browser.` : 'Open your AI website.'}</li>
       <li>Click in its message box and press <kbd>${keys}</kbd> to paste the transcript.</li>
       <li>Press <b>Enter</b> to send.</li>`;
  box.innerHTML = `<div class="ai-notice-title">${res.copied ? '✅ Transcript copied' : '⚠️ Could not copy automatically'}</div>
    <ol>${steps}<li>When your AI answers, copy its notes and paste them into this lecture's <b>Notes</b> tab to keep them.</li></ol>
    <button class="btn small">Got it</button>`;
  box.querySelector('button').addEventListener('click', () => box.remove());
  document.body.appendChild(box);
}

function closeMenus() {
  document.querySelectorAll('.menu').forEach((m) => m.remove());
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('.menu-wrap')) closeMenus();
});

function openMenu(anchor, items) {
  closeMenus();
  const m = document.createElement('div');
  m.className = 'menu';
  for (const [label, fn] of items) {
    const b = document.createElement('button');
    b.textContent = label;
    b.addEventListener('click', () => {
      closeMenus();
      guard(fn);
    });
    m.appendChild(b);
  }
  anchor.parentElement.appendChild(m);
}

function wireDetail(r) {
  const save = (changes) => guard(async () => {
    const updated = await api.update(r.id, changes);
    Object.assign(all.find((x) => x.id === r.id), updated);
  });
  $('#dTitle').addEventListener('change', (e) => save({ title: e.target.value.trim() || r.title }).then(renderList));
  document.querySelectorAll('[data-link]').forEach((a) => a.addEventListener('click', () => api.openLink(a.dataset.link)));
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
    detailTab = t.dataset.tab;
    renderDetail();
  }));
  document.querySelectorAll('[data-seek]').forEach((el) => el.addEventListener('click', () => {
    const p = $('#player');
    if (p) {
      p.currentTime = Number(el.dataset.seek);
      p.play();
    }
  }));
  document.querySelectorAll('[data-speaker]').forEach((b) => b.addEventListener('click', () => {
    const n = b.dataset.speaker;
    const input = document.createElement('input');
    input.value = speakerLabel(r, n);
    input.style.width = '100px';
    b.replaceWith(input);
    input.focus();
    input.select();
    const done = () => save({ speakerNames: { ...(r.speakerNames || {}), [n]: input.value.trim() || `Speaker ${n}` } }).then(renderDetail);
    input.addEventListener('blur', done);
    input.addEventListener('keydown', (e) => e.key === 'Enter' && input.blur());
  }));

  const player = $('#player');
  if (player) {
    player.addEventListener('timeupdate', () => {
      const t = player.currentTime;
      document.querySelectorAll('.turn').forEach((el) => el.classList.toggle('playing', t >= +el.dataset.start && t < +el.dataset.end));
    });
  }

  $('#aTranscribe').addEventListener('click', () => $('#transcribeForm').classList.toggle('hidden'));
  if ($('#sMake')) $('#sMake').addEventListener('click', () => guard(async () => {
    await api.summarize(r.id);
    toast('Making the summary. You can keep using AudioFlow meanwhile.');
  }));
  $('#dCourse').addEventListener('change', (e) => guard(async () => {
    const sel = e.target;
    if (sel.value !== '__new') {
      await save({ course: sel.value });
      return renderList();
    }
    const input = document.createElement('input');
    input.placeholder = 'New course name';
    input.maxLength = 60;
    sel.replaceWith(input);
    input.focus();
    let done = false;
    const finish = () => guard(async () => {
      if (done) return;
      done = true;
      const name = input.value.trim() ? await api.addCourse(input.value) : r.course || '';
      await save({ course: name });
      renderList();
    });
    input.addEventListener('blur', finish);
    input.addEventListener('keydown', (ev) => ev.key === 'Enter' && input.blur());
  }));
  $('#tGo').addEventListener('click', () => guard(async () => {
    await api.transcribe(r.id, { language: $('#tLang').value, numSpeakers: Number($('#tSpk').value) });
    detailTab = 'transcript';
  }));
  $('#aAi').addEventListener('click', (e) => guard(async () => {
    // Remember the button now: after an "await", e.currentTarget is no longer set.
    const button = e.currentTarget;
    if (!r.transcript) {
      toast(jobs[r.id] && ['working', 'queued'].includes(jobs[r.id].state) ? 'The transcript is still being made. Try again when it is ready.' : 'Press Transcribe first. Then you can send the transcript to your AI.', 6000);
      return;
    }
    const platforms = await api.aiPlatforms();
    const items = Object.entries(platforms)
      .filter(([k]) => k !== 'custom' || settings.aiCustomUrl)
      .map(([k, label]) => [k === settings.aiPlatform ? `${label} (default)` : label, async () => {
        const res = await api.sendToAi(r.id, k);
        showAiNotice(res);
      }]);
    items.push(['Copy transcript only', async () => {
      await navigator.clipboard.writeText(turnsOf(r).map((t) => `${t.speaker ? speakerLabel(r, t.speaker) + ': ' : ''}${t.text}`).join('\n\n'));
      toast('Transcript copied.');
    }]);
    openMenu(button, items);
  }));
  $('#aExport').addEventListener('click', (e) => openMenu(e.currentTarget, [
    ['PDF (.pdf)', async () => (await api.exportAs(r.id, 'pdf')) && toast('Exported.')],
    ['Word (.docx)', async () => (await api.exportAs(r.id, 'docx')) && toast('Exported.')],
    ['Text file (.txt)', async () => (await api.exportAs(r.id, 'txt')) && toast('Exported.')],
    ['Markdown (.md)', async () => (await api.exportAs(r.id, 'md')) && toast('Exported.')],
    ['Subtitles (.srt)', async () => (await api.exportAs(r.id, 'srt')) && toast('Exported.')],
  ]));
  $('#aDrive').addEventListener('click', () => guard(async () => {
    const d = await api.driveStatus();
    if (!d.configured) return toast('Google Drive is not set up in this version of AudioFlow yet. Your recordings are safe on this computer.', 7000);
    if (!d.signedIn) {
      toast('First sign in with Google here, then press "Save to Google Drive" again.', 7000);
      return show('settings');
    }
    await api.upload(r.id);
    toast('Saved to Google Drive.');
    renderList();
  }));
  $('#aReveal').addEventListener('click', () => api.reveal(r.id));
  $('#aDelete').addEventListener('click', () => guard(async () => {
    if (!confirm(`Move "${r.title}" to the Trash? Copies on Google Drive are not touched.`)) return;
    await api.remove(r.id);
    selectedId = null;
    renderList();
  }));

  document.querySelectorAll('[data-bm]').forEach((inp) => inp.addEventListener('change', () => {
    const bms = [...r.bookmarks];
    bms[inp.dataset.bm] = { ...bms[inp.dataset.bm], label: inp.value };
    save({ bookmarks: bms });
  }));
  document.querySelectorAll('[data-bmdel]').forEach((b) => b.addEventListener('click', () => {
    const bms = r.bookmarks.filter((_, i) => i !== Number(b.dataset.bmdel));
    save({ bookmarks: bms }).then(renderDetail);
  }));
  const add = $('#bmAdd');
  if (add) add.addEventListener('click', () => {
    const t = Math.round(($('#player').currentTime || 0) * 10) / 10;
    const bms = [...(r.bookmarks || []), { t, label: `Bookmark ${(r.bookmarks || []).length + 1}` }].sort((a, b) => a.t - b.t);
    save({ bookmarks: bms }).then(renderDetail);
  });
  let timer;
  const autosave = (key) => (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => save({ [key]: e.target.value }), 600);
  };
  if ($('#nMine')) $('#nMine').addEventListener('input', autosave('notes'));
  if ($('#nAi')) $('#nAi').addEventListener('input', autosave('aiNotes'));
}

api.onJob((j) => {
  jobs[j.id] = j;
  if (j.state === 'error') toast(j.step, 8000);
  // Refresh at most once a second so the audio player is not interrupted too often.
  if (!$('#view-library').classList.contains('hidden') && !refreshPending && !document.querySelector('.menu')) {
    refreshPending = true;
    setTimeout(() => {
      refreshPending = false;
      renderList();
    }, j.state === 'working' ? 1000 : 0);
  }
});
let refreshPending = false;
api.onLibraryChanged(() => {
  if (!$('#view-library').classList.contains('hidden')) renderList();
});

// ---------------- Settings ----------------
async function refreshDrive() {
  const s = await api.driveStatus();
  $('#driveBadge').textContent = s.signedIn ? `Google Drive: ${s.email || 'connected'}` : s.configured ? 'Google Drive: not connected' : 'Google Drive: not set up in this build';
  $('#driveText').textContent = s.signedIn ? `Connected as ${s.email || 'your Google account'}` : 'Not connected';
  $('#btnDrive').textContent = s.signedIn ? 'Sign out' : 'Sign in with Google';
  $('#btnDrive').disabled = !s.configured;
  return s;
}

async function renderSettings() {
  settings = await api.getSettings();
  document.querySelectorAll('input[name=saveTo]').forEach((r) => (r.checked = r.value === settings.saveTo));
  $('#libDir').textContent = settings.libraryDir;
  $('#modelSize').innerHTML = Object.entries(settings.models).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('');
  $('#modelSize').value = settings.modelSize;
  $('#language').innerHTML = LANGUAGES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  $('#language').value = settings.language;
  $('#diarize').checked = settings.diarize;
  $('#autoTranscribe').checked = settings.autoTranscribe;
  $('#uploadTranscript').checked = settings.uploadTranscript;
  $('#liveCaptions').checked = settings.liveCaptions;
  $('#autoSummarize').checked = settings.autoSummarize;
  $('#checkUpdates').checked = settings.checkUpdates;
  $('#versionText').textContent = `AudioFlow ${await api.version()}`;
  api.summaryModelReady().then((ready) => ready && ($('#summaryModelNote').textContent = 'The free summary model is downloaded and works offline. No account or key needed.'));
  $('#bitrate').value = settings.bitrate;
  const platforms = await api.aiPlatforms();
  $('#aiPlatform').innerHTML = Object.entries(platforms).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('');
  $('#aiPlatform').value = settings.aiPlatform;
  $('#aiCustomWrap').classList.toggle('hidden', settings.aiPlatform !== 'custom');
  $('#aiCustomUrl').value = settings.aiCustomUrl;
  $('#aiPrompt').value = settings.aiPrompt;
  refreshDrive();
}

const setSetting = (changes) => guard(async () => (settings = await api.setSettings(changes)));
document.querySelectorAll('input[name=saveTo]').forEach((r) => r.addEventListener('change', async () => {
  const s = await api.driveStatus();
  if (r.value !== 'device' && !s.configured) toast('Google Drive is not set up in this version yet, so recordings will be saved on this computer for now.', 7000);
  else if (r.value !== 'device' && !s.signedIn) toast('Remember to sign in with Google below, or recordings will stay on this computer.', 6000);
  setSetting({ saveTo: r.value });
}));
$('#btnChooseDir').addEventListener('click', () => guard(async () => {
  settings = await api.chooseLibrary();
  $('#libDir').textContent = settings.libraryDir;
}));
for (const id of ['modelSize', 'language', 'bitrate']) $(`#${id}`).addEventListener('change', (e) => setSetting({ [id]: e.target.value }));
for (const id of ['diarize', 'autoTranscribe', 'uploadTranscript', 'liveCaptions', 'autoSummarize', 'checkUpdates']) $(`#${id}`).addEventListener('change', (e) => setSetting({ [id]: e.target.checked }));
$('#aiPlatform').addEventListener('change', (e) => {
  $('#aiCustomWrap').classList.toggle('hidden', e.target.value !== 'custom');
  setSetting({ aiPlatform: e.target.value });
});
$('#aiCustomUrl').addEventListener('change', (e) => {
  const v = e.target.value.trim();
  if (v && !v.startsWith('https://')) return toast('The link must start with https://');
  setSetting({ aiCustomUrl: v });
});
$('#aiPrompt').addEventListener('change', (e) => setSetting({ aiPrompt: e.target.value }));
$('#btnDrive').addEventListener('click', () => guard(async () => {
  const s = await api.driveStatus();
  if (s.signedIn) await api.driveSignOut();
  else {
    toast('Finish signing in with Google in your browser…', 8000);
    await api.driveSignIn();
    toast('Connected to Google Drive.');
  }
  refreshDrive();
}));

// ---------------- Updates ----------------
function showUpdate(info) {
  const box = $('#updateBox');
  box.innerHTML = `<b>AudioFlow ${esc(info.latest)} is available</b>
    <span>You have ${esc(info.current)}.</span>
    <button class="btn small" id="btnInstallUpdate">Download and install</button>
    <a href="${esc(info.page)}" target="_blank" rel="noreferrer">What's new</a>`;
  box.classList.remove('hidden');
  $('#btnInstallUpdate').addEventListener('click', () => guard(async () => {
    if (rec.id) return toast('Stop the recording first, then update.');
    const mac = api.platform === 'darwin';
    const ok = confirm(
      `AudioFlow will download version ${info.latest}${info.asset && info.asset.size ? ` (${Math.round(info.asset.size / 1e6)} MB)` : ''}, open the installer and close itself.\n\n` +
        (mac ? 'In the window that opens, drag AudioFlow into Applications and choose "Replace". Then open AudioFlow again.' : 'Follow the installer, then AudioFlow opens again.') +
        '\n\nYour recordings and settings are kept.'
    );
    if (!ok) return;
    $('#btnInstallUpdate').disabled = true;
    $('#btnInstallUpdate').textContent = 'Downloading…';
    const res = await api.installUpdate();
    if (res.opened === 'page') toast('Opened the download page in your browser.');
  }).finally(() => {
    const b = $('#btnInstallUpdate');
    if (b && b.textContent.startsWith('Downloading')) {
      b.disabled = false;
      b.textContent = 'Download and install';
    }
  }));
}
api.onUpdate(showUpdate);
api.onUpdateProgress(({ percent }) => {
  const b = $('#btnInstallUpdate');
  if (b) b.textContent = percent != null ? `Downloading… ${percent}%` : 'Downloading…';
});
$('#btnCheckUpdate').addEventListener('click', () => guard(async () => {
  const info = await api.checkUpdate();
  if (info && info.available) {
    showUpdate(info);
    toast(`AudioFlow ${info.latest} is available. See the box on the left.`);
  } else toast('You have the latest version.');
}));

// ---------------- Start ----------------
(async () => {
  settings = await api.getSettings();
  loadMics();
  refreshDrive();
  all = await api.list();
  refreshCourses();
})();
