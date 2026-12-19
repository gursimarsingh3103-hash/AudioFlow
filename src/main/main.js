// The "main process": opens the window and does everything that needs the computer's
// file system, ffmpeg, the AI models, or Google Drive.
const { app, BrowserWindow, ipcMain, dialog, shell, protocol, clipboard, session, systemPreferences, utilityProcess, desktopCapturer } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const { Library } = require('./library');
const { Drive } = require('./drive');
const models = require('./models');
const exporters = require('./exporters');
const { migrateFromOldName } = require('./migrate');
const updates = require('./updates');

// ffmpeg ships inside the app. In an installed app it lives outside the .asar archive.
const ffmpegPath = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');

// On Mac, Chromium normally opens the Keychain at start-up (to encrypt browser cookies AudioFlow
// doesn't use). For an app without a paid Apple signature that shows a password prompt after
// every update, so we tell it not to use the Keychain.
if (process.platform === 'darwin') app.commandLine.appendSwitch('use-mock-keychain');

protocol.registerSchemesAsPrivileged([
  { scheme: 'lr-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
]);

// ---------- Settings ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const DEFAULTS = {
  libraryDir: null,
  saveTo: 'device', // 'device' | 'drive' | 'both'
  modelSize: 'parakeet', // the most accurate English model; Whisper is used for other languages
  language: 'en', // '' = detect automatically
  diarize: true,
  autoTranscribe: true,
  bitrate: '96k',
  uploadTranscript: true,
  inputDeviceId: '',
  liveCaptions: true,
  autoSummarize: false,
  checkUpdates: true,
  courses: [], // course names the user created (recordings store their course name)
  aiPlatform: 'chatgpt',
  aiCustomUrl: '',
  aiPrompt:
    'Here is the transcript of a lecture. Turn it into clear study notes: a short summary, the key ideas as headings with bullet points, important definitions, and 5 practice questions with answers.',
};

// "Send to my AI": the transcript is copied and the user's own AI website opens, ready to paste.
// Nothing is sent anywhere by the app itself, and no API key is needed.
// `prefill` = the site accepts the text in its web address, so it appears already typed in.
const AI_PLATFORMS = {
  chatgpt: { label: 'ChatGPT', url: 'https://chatgpt.com/', prefill: 'https://chatgpt.com/?q=' },
  claude: { label: 'Claude', url: 'https://claude.ai/new', prefill: 'https://claude.ai/new?q=' },
  gemini: { label: 'Gemini', url: 'https://gemini.google.com/app' },
  copilot: { label: 'Microsoft Copilot', url: 'https://copilot.microsoft.com/' },
  perplexity: { label: 'Perplexity', url: 'https://www.perplexity.ai/', prefill: 'https://www.perplexity.ai/search?q=' },
  notebooklm: { label: 'NotebookLM', url: 'https://notebooklm.google.com/' },
  custom: { label: 'Other (my own link)', url: '' },
};
// Longer web addresses get cut off by browsers, so only short transcripts are typed in for you.
const MAX_PREFILL_URL = 7000;
let settings;

function loadSettings() {
  migrateFromOldName(app.getPath('appData'), app.getPath('userData'), app.getPath('documents'));
  try {
    settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
  } catch {
    settings = { ...DEFAULTS };
  }
  if (!settings.libraryDir) settings.libraryDir = path.join(app.getPath('documents'), 'AudioFlow');
  // 0.3: move people from the small Whisper models (often inaccurate) to Parakeet for English,
  // and stop "detect automatically" from switching languages in the middle of a lecture.
  if (!settings.settingsVersion || settings.settingsVersion < 4) {
    if (settings.language === '') settings.language = 'en';
    // English: Parakeet is more accurate than every Whisper size, so use it for everyone.
    if (settings.language === 'en') settings.modelSize = 'parakeet';
    saveSettings({ settingsVersion: 4 });
  }
}

// Parakeet only understands English. For another language, the accurate Whisper "small" model is used.
function speechModelFor(language) {
  const lang = language ?? settings.language;
  if (settings.modelSize === 'parakeet' && lang && lang !== 'en') return 'small';
  return settings.modelSize;
}
function saveSettings(changes) {
  settings = { ...settings, ...changes };
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  return settings;
}

let win;
let library;
let drive;
const modelsDir = () => path.join(app.getPath('userData'), 'models');
const send = (channel, data) => win && !win.isDestroyed() && win.webContents.send(channel, data);

// ---------- Helpers ----------
function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `ffmpeg exited with ${code}`))));
  });
}

function probeDuration(file) {
  return new Promise((resolve) => {
    const p = spawn(ffmpegPath, ['-hide_banner', '-i', file], { windowsHide: true });
    let out = '';
    p.stderr.on('data', (d) => (out += d));
    p.on('close', () => {
      const m = out.match(/Duration: (\d+):(\d+):(\d+\.\d+)/);
      resolve(m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0);
    });
  });
}

function jobUpdate(id, data) {
  send('job:update', { id, ...data });
}

// ---------- Saving to Drive ----------
async function uploadToDrive(id) {
  let rec = library.get(id);
  if (!drive.status().signedIn) throw new Error('Sign in with Google in Settings first');
  jobUpdate(id, { state: 'working', step: 'Uploading to Google Drive' });
  const driveInfo = { ...rec.drive };
  if (rec.hasLocalAudio && !driveInfo.audioId) {
    const r = await drive.upload(library.audioPath(rec), { name: rec.audioFile, mimeType: 'audio/mpeg' });
    driveInfo.audioId = r.id;
    driveInfo.audioLink = r.webViewLink;
  }
  if (rec.hasLocalVideo && !driveInfo.videoId) {
    jobUpdate(id, { state: 'working', step: 'Uploading the screen recording to Google Drive' });
    const r = await drive.upload(library.videoPath(rec), { name: rec.videoFile, mimeType: 'video/mp4' });
    driveInfo.videoId = r.id;
    driveInfo.videoLink = r.webViewLink;
  }
  if (rec.transcript && settings.uploadTranscript) {
    const txt = path.join(os.tmpdir(), `lr-${id}.txt`);
    fs.writeFileSync(txt, exporters.toText(rec));
    const r = await drive.upload(txt, {
      name: `${rec.folder} - transcript`,
      mimeType: 'text/plain',
      asGoogleDoc: true,
      existingId: driveInfo.docId || null,
    });
    fs.rmSync(txt, { force: true });
    driveInfo.docId = r.id;
    driveInfo.docLink = r.webViewLink || driveInfo.docLink;
  }
  rec = library.update(id, { drive: driveInfo });
  jobUpdate(id, { state: 'idle', step: 'Saved to Google Drive' });
  return rec;
}

// If the user picked "Google Drive only", the local MP3 is removed once it is safely uploaded.
async function finishSaving(id) {
  if (settings.saveTo === 'device') return;
  // Not signed in to Google (or Drive isn't set up in this build): just keep it on this computer.
  // This is not an error, so the recording is not flagged.
  if (!drive.status().signedIn) {
    jobUpdate(id, { state: 'idle', step: 'Saved on this computer' });
    return;
  }
  try {
    const rec = await uploadToDrive(id);
    if (settings.saveTo === 'drive' && rec.drive.audioId && rec.hasLocalAudio) {
      fs.rmSync(library.audioPath(rec), { force: true });
    }
    if (settings.saveTo === 'drive' && rec.drive.videoId && rec.hasLocalVideo) {
      fs.rmSync(library.videoPath(rec), { force: true });
    }
  } catch (e) {
    jobUpdate(id, { state: 'error', step: `Drive upload failed: ${e.message.replace(/\.$/, '')}. The recording is still saved on this computer.` });
  }
}

// Runs a helper script in a background process, reports its progress, and ends it when finished.
function runWorker(file, name, message, onProgress) {
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(path.join(__dirname, file), [], { serviceName: name });
    let finished = false;
    const finish = (fn, value) => {
      if (finished) return;
      finished = true;
      fn(value);
      child.kill();
    };
    child.on('message', (m) => {
      if (m.type === 'progress') onProgress(m);
      if (m.type === 'done') finish(resolve, m.result);
      if (m.type === 'error') finish(reject, new Error(m.message));
    });
    child.on('exit', (code) => finish(reject, new Error(`${name} stopped unexpectedly (code ${code}).`)));
    child.postMessage(message);
  });
}

// ---------- Transcription queue (one at a time) ----------
const queue = [];
let busy = false;

function enqueueTranscription(id, opts = {}) {
  if (!queue.find((q) => q.id === id)) queue.push({ id, opts });
  jobUpdate(id, { state: 'queued', step: 'Waiting to transcribe' });
  pump();
}

async function pump() {
  if (busy || !queue.length) return;
  busy = true;
  const { id, opts } = queue.shift();
  try {
    const rec = library.get(id);
    if (!rec.hasLocalAudio) throw new Error('The audio is not on this computer, so it cannot be transcribed.');
    const size = speechModelFor(opts.language);
    const paths = await models.ensureModels(modelsDir(), size, (p) => jobUpdate(id, { state: 'working', ...p }));
    const result = await runWorker(
      'transcribe-worker.js',
      'Transcriber',
      {
        file: library.audioPath(rec),
        ffmpegPath,
        models: paths,
        language: opts.language ?? settings.language,
        numSpeakers: Number(opts.numSpeakers) || 0,
        diarize: opts.diarize ?? settings.diarize,
      },
      (m) => jobUpdate(id, { state: 'working', step: m.step, percent: m.percent })
    );
    library.update(id, { transcript: { ...result, model: size, createdAt: new Date().toISOString() }, duration: result.duration || rec.duration });
    fs.writeFileSync(path.join(library.folderOf(rec), 'transcript.txt'), exporters.toText(library.get(id)));
    jobUpdate(id, { state: 'idle', step: 'Transcript ready' });
    if (settings.autoSummarize && result.segments.length) enqueueSummary(id, true);
    else await finishSaving(id);
  } catch (e) {
    jobUpdate(id, { state: 'error', step: e.message });
  } finally {
    busy = false;
    send('library:changed');
    pump();
  }
}

// ---------- Free on-device summaries (one at a time) ----------
const summaryQueue = [];
let summarizing = false;

// `thenSave`: upload to Drive afterwards (used when the summary is made right after transcribing).
function enqueueSummary(id, thenSave = false) {
  if (!summaryQueue.some((q) => q.id === id)) summaryQueue.push({ id, thenSave });
  jobUpdate(id, { state: 'queued', kind: 'summary', step: 'Waiting to summarise' });
  pumpSummaries();
}

async function pumpSummaries() {
  if (summarizing || !summaryQueue.length) return;
  summarizing = true;
  const { id, thenSave } = summaryQueue.shift();
  try {
    const rec = library.get(id);
    if (!rec.transcript || !rec.transcript.segments.length) throw new Error('Transcribe this recording first.');
    const modelPath = await models.ensureSummaryModel(modelsDir(), (p) => jobUpdate(id, { state: 'working', kind: 'summary', ...p }));
    const text = exporters.turns(rec).map((t) => (t.speaker ? `${exporters.speakerName(rec, t.speaker)}: ` : '') + t.text).join('\n');
    const result = await runWorker('summarize-worker.js', 'Summary', { modelPath, text, title: rec.title }, (m) =>
      jobUpdate(id, { state: 'working', kind: 'summary', step: m.step, percent: m.percent })
    );
    if (!result.text && !result.points.length) throw new Error('The summary came out empty. Try again.');
    const updated = library.update(id, { summary: { ...result, model: models.SUMMARY_MODEL.file, createdAt: new Date().toISOString() } });
    fs.writeFileSync(path.join(library.folderOf(updated), 'transcript.txt'), exporters.toText(updated));
    jobUpdate(id, { state: 'idle', step: 'Summary ready' });
  } catch (e) {
    jobUpdate(id, { state: 'error', step: `Summary: ${e.message}` });
  } finally {
    summarizing = false;
    send('library:changed');
    // Upload (if the user saves to Drive) after the summary, so the Drive copy includes it.
    if (thenSave) await finishSaving(id);
    pumpSummaries();
  }
}

// ---------- Live captions ----------
// While recording, the window also sends 16 kHz audio here; a helper turns it into captions.
const captions = new Map(); // recording id -> { child, ready }

async function startCaptions(id) {
  // Captions must keep up with the speaker: Parakeet is fast enough; for Whisper use Tiny or Base.
  // English captions always use Parakeet (accurate and fast). Other languages: Whisper Base keeps up live.
  const lang = settings.language;
  const size = !lang || lang === 'en' ? 'parakeet' : ['tiny', 'base'].includes(settings.modelSize) ? settings.modelSize : 'base';
  const say = (data) => send('captions', { id, ...data });
  const entry = { child: null, ready: false, stopped: false };
  captions.set(id, entry);
  try {
    if (!fs.existsSync(models.modelPaths(modelsDir(), size).encoder)) {
      say({ type: 'status', text: 'Getting live captions ready (one-time download)…' });
    }
    const paths = await models.ensureWhisper(modelsDir(), size, (p) =>
      say({ type: 'status', text: `Getting live captions ready: downloading${p.percent != null ? ` ${p.percent}%` : '…'}` })
    );
    const vadModel = await models.ensureVad(modelsDir());
    if (entry.stopped) return;
    const child = utilityProcess.fork(path.join(__dirname, 'captions-worker.js'), [], { serviceName: 'Live captions' });
    entry.child = child;
    child.on('message', (m) => {
      if (m.type === 'ready') {
        entry.ready = true;
        say({ type: 'status', text: size === 'parakeet' ? 'Live captions on (English). Words appear a moment after each sentence.' : `Live captions on (Whisper ${size}).` });
      } else if (m.type === 'error') say({ type: 'status', text: `Live captions paused: ${m.message}` });
      else say(m);
    });
    child.on('exit', () => captions.get(id) === entry && captions.delete(id));
    child.postMessage({ type: 'start', models: paths, vadModel, language: settings.language });
  } catch (e) {
    say({ type: 'status', text: `Live captions are not available right now (${e.message}). Your recording is not affected.` });
  }
}

function stopCaptions(id) {
  const entry = captions.get(id);
  if (!entry) return;
  entry.stopped = true;
  if (entry.child) entry.child.kill();
  captions.delete(id);
}

// ---------- Recording ----------
let screenSourceId = null; // the screen or window the user picked to record
// While recording, the window streams small audio pieces here and we append them to a temp file,
// so even a crash keeps what was recorded so far.
const live = new Map(); // id -> { tmp, fd }

async function finishRecording(id, { bookmarks = [], videoMime = '' } = {}) {
  const l = live.get(id);
  if (!l) throw new Error('No recording in progress');
  stopCaptions(id);
  fs.closeSync(l.fd);
  live.delete(id);
  const rec = library.get(id);
  jobUpdate(id, { state: 'working', step: 'Saving MP3' });
  await runFfmpeg(['-i', l.tmp, '-vn', '-ac', '1', '-codec:a', 'libmp3lame', '-b:a', settings.bitrate, library.audioPath(rec)]);
  let videoSaved = false;
  if (l.screen) {
    jobUpdate(id, { state: 'working', step: 'Saving the screen recording (MP4)' });
    const out = library.videoPath(rec);
    const encode = ['-i', l.tmp, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out];
    try {
      // Most computers record H.264 directly, so the video only needs repackaging (takes seconds).
      if (/mp4|avc1|h264/i.test(videoMime)) await runFfmpeg(['-i', l.tmp, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]);
      else await runFfmpeg(encode);
      videoSaved = true;
    } catch {
      try {
        await runFfmpeg(encode);
        videoSaved = true;
      } catch (e) {
        jobUpdate(id, { state: 'error', step: `The screen recording could not be saved: ${e.message}` });
      }
    }
  }
  fs.rmSync(l.tmp, { force: true });
  const duration = await probeDuration(library.audioPath(rec));
  library.update(id, { bookmarks, duration, hasLocalAudio: true, ...(videoSaved ? { videoFile: rec.videoFile } : { videoFile: null }) });
  jobUpdate(id, { state: 'idle', step: 'Saved' });
  send('library:changed');
  if (settings.autoTranscribe) enqueueTranscription(id);
  else finishSaving(id);
  return library.get(id);
}

// ---------- IPC: the menu of things the window can ask for ----------
function registerIpc() {
  ipcMain.handle('settings:get', () => ({ ...settings, models: Object.fromEntries(Object.entries(models.WHISPER_MODELS).map(([k, v]) => [k, v.label])) }));
  ipcMain.handle('settings:set', (_e, changes) => saveSettings(changes));
  ipcMain.handle('settings:chooseLibrary', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: settings.libraryDir });
    if (!r.canceled && r.filePaths[0]) saveSettings({ libraryDir: r.filePaths[0] });
    return settings;
  });

  // Screen recording (only when the user switches it on).
  ipcMain.handle('screen:access', () => (process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted'));
  ipcMain.handle('screen:sources', async () => {
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 } });
    const status = process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted';
    return {
      status,
      sources: sources
        .filter((s) => s.name !== 'AudioFlow' && !(win && s.id === win.getMediaSourceId()))
        .map((s) => ({ id: s.id, name: s.name, screen: s.id.startsWith('screen'), thumb: s.thumbnail.toDataURL() })),
    };
  });
  ipcMain.handle('screen:choose', (_e, id) => {
    screenSourceId = id;
  });
  ipcMain.handle('screen:openSettings', () => {
    if (process.platform === 'darwin') shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
  });

  ipcMain.handle('mic:access', async () => {
    if (process.platform === 'darwin') return systemPreferences.askForMediaAccess('microphone');
    return true;
  });

  ipcMain.handle('rec:start', (_e, title, course, opts = {}) => {
    let rec = library.create(title, course);
    if (opts.screen) rec = library.update(rec.id, { videoFile: `${rec.folder}.mp4` });
    const tmp = path.join(os.tmpdir(), `audioflow-${rec.id}.webm`);
    live.set(rec.id, { tmp, fd: fs.openSync(tmp, 'w'), screen: !!opts.screen });
    if (settings.liveCaptions) startCaptions(rec.id);
    return rec;
  });
  ipcMain.on('rec:pcm', (_e, id, data) => {
    const c = captions.get(id);
    if (c && c.ready && c.child) c.child.postMessage({ type: 'pcm', samples: data });
  });
  ipcMain.on('rec:chunk', (_e, id, data) => {
    const l = live.get(id);
    if (l) fs.writeSync(l.fd, Buffer.from(data));
  });
  ipcMain.handle('rec:stop', (_e, id, extra) => finishRecording(id, extra));

  ipcMain.handle('rec:import', async () => {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'Audio or video', extensions: ['mp3', 'm4a', 'wav', 'aac', 'ogg', 'flac', 'webm', 'mp4', 'mov', 'opus'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const src = r.filePaths[0];
    const rec = library.create(path.parse(src).name);
    jobUpdate(rec.id, { state: 'working', step: 'Converting to MP3' });
    send('library:changed');
    await runFfmpeg(['-i', src, '-vn', '-ac', '1', '-codec:a', 'libmp3lame', '-b:a', settings.bitrate, library.audioPath(rec)]);
    library.update(rec.id, { duration: await probeDuration(library.audioPath(rec)), hasLocalAudio: true });
    jobUpdate(rec.id, { state: 'idle', step: 'Saved' });
    send('library:changed');
    if (settings.autoTranscribe) enqueueTranscription(rec.id);
    else finishSaving(rec.id);
    return library.get(rec.id);
  });

  ipcMain.handle('lib:list', () => library.list());
  ipcMain.handle('lib:get', (_e, id) => library.get(id));
  ipcMain.handle('lib:update', (_e, id, changes) => {
    const allowed = ['title', 'notes', 'speakerNames', 'bookmarks', 'aiNotes', 'course', 'summary'];
    const clean = Object.fromEntries(Object.entries(changes).filter(([k]) => allowed.includes(k)));
    const rec = library.update(id, clean);
    if (rec.transcript) fs.writeFileSync(path.join(library.folderOf(rec), 'transcript.txt'), exporters.toText(rec));
    return rec;
  });
  ipcMain.handle('lib:delete', async (_e, id) => {
    const rec = library.get(id);
    await shell.trashItem(library.folderOf(rec)); // goes to the Trash / Recycle Bin, so it can be restored
    return true;
  });
  ipcMain.handle('lib:reveal', (_e, id) => {
    const rec = library.get(id);
    shell.showItemInFolder(rec.hasLocalVideo ? library.videoPath(rec) : rec.hasLocalAudio ? library.audioPath(rec) : path.join(library.folderOf(rec), 'recording.json'));
  });
  ipcMain.handle('lib:openLink', (_e, url) => {
    if (/^https:\/\/(docs|drive)\.google\.com\//.test(url)) shell.openExternal(url);
  });
  ipcMain.handle('lib:transcribe', (_e, id, opts) => enqueueTranscription(id, opts));
  ipcMain.handle('lib:upload', (_e, id) => uploadToDrive(id));
  ipcMain.handle('lib:summarize', (_e, id) => enqueueSummary(id));
  ipcMain.handle('lib:summaryModelReady', () => models.summaryModelReady(modelsDir()));
  ipcMain.handle('lib:export', async (_e, id, format) => {
    const rec = library.get(id);
    const makers = {
      txt: () => exporters.toText(rec),
      md: () => exporters.toMarkdown(rec),
      srt: () => exporters.toSrt(rec),
      pdf: () => htmlToPdf(exporters.toHtml(rec)),
      docx: () => exporters.toDocx(rec),
    };
    if (!makers[format]) throw new Error('Unknown export format');
    const names = { txt: 'Text', md: 'Markdown', srt: 'Subtitles', pdf: 'PDF', docx: 'Word document' };
    const r = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath('documents'), `${rec.folder}.${format}`),
      filters: [{ name: names[format], extensions: [format] }],
    });
    if (r.canceled || !r.filePath) return false;
    fs.writeFileSync(r.filePath, await makers[format]());
    return true;
  });

  // Courses: a simple way to group lectures (e.g. "Biology 101").
  ipcMain.handle('courses:list', () => courseList());
  ipcMain.handle('courses:add', (_e, name) => {
    const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!clean) throw new Error('Type a course name first.');
    if (!courseList().some((c) => c.toLowerCase() === clean.toLowerCase())) saveSettings({ courses: [...(settings.courses || []), clean] });
    return clean;
  });
  ipcMain.handle('courses:rename', (_e, from, to) => {
    const clean = String(to || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!clean) throw new Error('Type a course name first.');
    for (const r of library.list()) if (r.course === from) library.update(r.id, { course: clean });
    saveSettings({ courses: [...new Set((settings.courses || []).map((c) => (c === from ? clean : c)))] });
    return courseList();
  });
  ipcMain.handle('courses:remove', (_e, name) => {
    // Recordings are kept; they just no longer belong to a course.
    for (const r of library.list()) if (r.course === name) library.update(r.id, { course: '' });
    saveSettings({ courses: (settings.courses || []).filter((c) => c !== name) });
    return courseList();
  });

  // Updates from GitHub.
  ipcMain.handle('update:check', () => checkUpdates(true));
  ipcMain.handle('update:install', async () => {
    let info = lastUpdate || (await checkUpdates(true));
    // Right after a release is published, GitHub takes about 10 minutes to attach the installers.
    // If the app checked during that time, look again now instead of only opening the web page.
    if (info && info.available && !info.asset) info = (await checkUpdates(true)) || info;
    if (!info || !info.available) throw new Error('You already have the latest version.');
    if (!info.asset) {
      shell.openExternal(info.page);
      return { opened: 'page' };
    }
    const file = await updates.downloadInstaller(info.asset, path.join(app.getPath('downloads')), (percent) =>
      send('update:progress', { percent })
    );
    await shell.openPath(file);
    // Close AudioFlow so the new version can replace it.
    setTimeout(() => app.quit(), 1500);
    return { opened: 'installer', file };
  });
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('lib:exportText', (_e, id) => exporters.toText(library.get(id)));

  ipcMain.handle('ai:platforms', () => Object.fromEntries(Object.entries(AI_PLATFORMS).map(([k, v]) => [k, v.label])));
  ipcMain.handle('ai:send', async (_e, id, platformKey) => {
    const rec = library.get(id);
    if (!rec.transcript) throw new Error('Transcribe this recording first.');
    const key = platformKey || settings.aiPlatform;
    const platform = AI_PLATFORMS[key] || AI_PLATFORMS.chatgpt;
    const text = `${settings.aiPrompt}\n\n---\n\n${exporters.toText({ ...rec, aiNotes: '' })}`;
    // Always copy, so pasting works on every AI website.
    // In this Electron version the clipboard functions are asynchronous, so wait for them.
    await clipboard.writeText(text);
    const copied = (await clipboard.readText()) === text;
    let url = key === 'custom' ? settings.aiCustomUrl : platform.url;
    let prefilled = false;
    if (platform.prefill) {
      const withText = platform.prefill + encodeURIComponent(text);
      if (withText.length <= MAX_PREFILL_URL) {
        url = withText;
        prefilled = true;
      }
    }
    const opened = /^https:\/\//.test(url || '');
    if (opened) shell.openExternal(url);
    return { opened, copied, prefilled, label: key === 'custom' ? 'your AI' : platform.label };
  });

  ipcMain.handle('drive:status', () => drive.status());
  ipcMain.handle('drive:signIn', () => drive.signIn());
  ipcMain.handle('drive:signOut', () => drive.signOut());
}

function courseList() {
  const names = new Set(settings.courses || []);
  for (const r of library.list()) if (r.course) names.add(r.course);
  return [...names].sort((a, b) => a.localeCompare(b));
}

// Makes a PDF from a page, in a hidden window that cannot run scripts or load anything.
async function htmlToPdf(html) {
  const tmp = path.join(os.tmpdir(), `audioflow-export-${Date.now()}.html`);
  fs.writeFileSync(tmp, html);
  const pdfWin = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true } });
  try {
    await pdfWin.loadFile(tmp);
    return await pdfWin.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 },
    });
  } finally {
    pdfWin.destroy();
    fs.rmSync(tmp, { force: true });
  }
}

let lastUpdate = null;
async function checkUpdates(manual = false) {
  try {
    lastUpdate = await updates.checkForUpdate(app.getVersion());
    if (lastUpdate.available) send('update:available', lastUpdate);
    return lastUpdate;
  } catch (e) {
    if (manual) throw e;
    return null; // offline etc.: try again later, quietly
  }
}

// Plays local MP3s in the window, with seeking support.
function registerMediaProtocol() {
  protocol.handle('lr-media', async (req) => {
    const u = new URL(req.url);
    const id = u.pathname.replace(/^\//, '');
    const isVideo = u.host === 'video';
    let file;
    try {
      const r = library.get(id);
      file = isVideo ? library.videoPath(r) : library.audioPath(r);
    } catch {
      return new Response('Not found', { status: 404 });
    }
    const size = fs.statSync(file).size;
    const range = req.headers.get('range');
    const m = range && range.match(/bytes=(\d*)-(\d*)/);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      const { Readable } = require('stream');
      return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), {
        status: 206,
        headers: {
          'Content-Type': isVideo ? 'video/mp4' : 'audio/mpeg',
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Accept-Ranges': 'bytes',
        },
      });
    }
    const { Readable } = require('stream');
    return new Response(Readable.toWeb(fs.createReadStream(file)), {
      headers: { 'Content-Type': isVideo ? 'video/mp4' : 'audio/mpeg', 'Content-Length': String(size), 'Accept-Ranges': 'bytes' },
    });
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 600,
    title: 'AudioFlow',
    backgroundColor: '#f6f5f2',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.removeMenu?.();
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // Links clicked in the window open in the normal browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

app.whenReady().then(() => {
  loadSettings();
  library = new Library(() => settings.libraryDir);
  drive = new Drive();
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));
  // Gives the window the screen or window the user picked in AudioFlow's own picker,
  // plus the computer's sound ("loopback"), so Zoom/Teams audio is recorded too.
  session.defaultSession.setDisplayMediaRequestHandler(async (request, cb) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      const src = sources.find((s) => s.id === screenSourceId) || sources.find((s) => s.id.startsWith('screen'));
      if (!src) return cb({});
      cb(request.audioRequested && process.platform !== 'linux' ? { video: src, audio: 'loopback' } : { video: src });
    } catch {
      cb({});
    }
  });
  registerMediaProtocol();
  registerIpc();
  createWindow();
  if (settings.checkUpdates && app.isPackaged) {
    setTimeout(() => checkUpdates(false), 8000);
    setInterval(() => settings.checkUpdates && checkUpdates(false), 6 * 60 * 60 * 1000);
  }
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on('before-quit', () => {
  for (const id of [...captions.keys()]) stopCaptions(id);
  for (const [, l] of live) {
    try {
      fs.closeSync(l.fd);
    } catch {
      /* ignore */
    }
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
