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

async function startRecording() {
  const allowed = await api.micAccess();
  if (!allowed) return toast('Microphone access is off. Turn it on in System Settings > Privacy & Security > Microphone.', 8000);
  const deviceId = $('#micSelect').value;
  rec.stream = await navigator.mediaDevices.getUserMedia({
    audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: false, noiseSuppression: true, autoGainControl: true },
  });
  loadMics(); // labels become visible after permission is granted
  const r = await api.startRecording($('#recTitle').value.trim() || 'Lecture');
  rec.id = r.id;
  rec.bookmarks = [];
  rec.elapsedBefore = 0;
  rec.paused = false;
  rec.startedAt = performance.now();
  rec.media = new MediaRecorder(rec.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 128000 });
  rec.media.ondataavailable = async (e) => {
    if (e.data && e.data.size) api.sendChunk(rec.id, await e.data.arrayBuffer());
  };
  rec.media.start(1000);
  rec.ctx = new AudioContext();
  rec.analyser = rec.ctx.createAnalyser();
  rec.analyser.fftSize = 1024;
  rec.ctx.createMediaStreamSource(rec.stream).connect(rec.analyser);
  drawMeter();
  rec.tick = setInterval(() => ($('#timer').textContent = clock(elapsed()).padStart(7, '0:')), 250);
  $('#btnRecord').classList.add('recording');
  $('#btnRecord').setAttribute('aria-label', 'Stop recording');
  $('#btnPause').disabled = false;
  $('#btnBookmark').disabled = false;
  $('#recTitle').disabled = true;
  $('#micSelect').disabled = true;
  $('#recHint').textContent = 'Recording. Press the button again to stop and save.';
  renderLiveBookmarks();
}

async function stopRecording() {
  const id = rec.id;
  const stopped = new Promise((r) => (rec.media.onstop = r));
  rec.media.stop();
  await stopped;
  await new Promise((r) => setTimeout(r, 300)); // let the last audio piece arrive
  rec.stream.getTracks().forEach((t) => t.stop());
  cancelAnimationFrame(rec.raf);
  clearInterval(rec.tick);
  rec.ctx.close();
  $('#btnRecord').classList.remove('recording');
  $('#btnRecord').setAttribute('aria-label', 'Start recording');
  $('#btnPause').disabled = true;
  $('#btnPause').textContent = 'Pause';
  $('#btnBookmark').disabled = true;
  $('#recTitle').disabled = false;
  $('#micSelect').disabled = false;
  $('#recHint').textContent = 'Saving your MP3...';
  const bookmarks = rec.bookmarks;
  rec.id = null;
  await guard(async () => {
    await api.stopRecording(id, { bookmarks });
    $('#recHint').innerHTML = 'Saved! Find it in your <b>Library</b>.';
    $('#recTitle').value = '';
    $('#timer').textContent = '0:00:00';
    $('#liveBookmarks').innerHTML = '';
    selectedId = id;
    show('library');
  });
}

$('#btnRecord').addEventListener('click', () => guard(() => (rec.id ? stopRecording() : startRecording())));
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

async function renderList() {
  all = await api.list();
  const q = $('#search').value.trim();
  const items = all.filter((r) => !q || r.title.toLowerCase().includes(q.toLowerCase()) || transcriptText(r).toLowerCase().includes(q.toLowerCase()) || (r.notes || '').toLowerCase().includes(q.toLowerCase()));
  $('#libEmpty').classList.toggle('hidden', all.length > 0);
  $('#recList').innerHTML = items.map((r) => {
    let snip = '';
    if (q) {
      const t = transcriptText(r);
      const i = t.toLowerCase().indexOf(q.toLowerCase());
      if (i >= 0) snip = `<div class="snip">…${highlight(t.slice(Math.max(0, i - 40), i + q.length + 60), q)}…</div>`;
    }
    return `<li class="rec-item ${r.id === selectedId ? 'selected' : ''}" data-id="${r.id}">
      <div class="t">${highlight(r.title, q)}</div>
      <div class="m">${new Date(r.createdAt).toLocaleDateString()} · ${clock(r.duration)} ${statusChip(r)}</div>${snip}</li>`;
  }).join('');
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
      ${r.transcript ? `<span>${r.transcript.speakerCount || 0} speaker(s)</span>` : ''}
      ${r.drive && r.drive.audioLink ? `<a data-link="${esc(r.drive.audioLink)}">MP3 on Drive</a>` : ''}
      ${r.drive && r.drive.docLink ? `<a data-link="${esc(r.drive.docLink)}">Transcript on Drive</a>` : ''}
    </div>
    ${r.hasLocalAudio ? `<audio id="player" controls preload="metadata" src="lr-media://audio/${r.id}"></audio>` : '<p class="hint" style="text-align:left">The MP3 is stored on Google Drive only.</p>'}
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
for (const id of ['diarize', 'autoTranscribe', 'uploadTranscript']) $(`#${id}`).addEventListener('change', (e) => setSetting({ [id]: e.target.checked }));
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

// ---------------- Start ----------------
(async () => {
  settings = await api.getSettings();
  loadMics();
  refreshDrive();
})();
