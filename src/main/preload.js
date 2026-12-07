// A small, safe bridge: the only things the window is allowed to ask the main process for.
const { contextBridge, ipcRenderer } = require('electron');

const call = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('api', {
  platform: process.platform,
  getSettings: call('settings:get'),
  setSettings: call('settings:set'),
  chooseLibrary: call('settings:chooseLibrary'),
  micAccess: call('mic:access'),

  startRecording: call('rec:start'),
  sendChunk: (id, buf) => ipcRenderer.send('rec:chunk', id, buf),
  stopRecording: call('rec:stop'),
  importAudio: call('rec:import'),

  list: call('lib:list'),
  get: call('lib:get'),
  update: call('lib:update'),
  remove: call('lib:delete'),
  reveal: call('lib:reveal'),
  openLink: call('lib:openLink'),
  transcribe: call('lib:transcribe'),
  upload: call('lib:upload'),
  exportAs: call('lib:export'),

  aiPlatforms: call('ai:platforms'),
  sendToAi: call('ai:send'),

  driveStatus: call('drive:status'),
  driveSignIn: call('drive:signIn'),
  driveSignOut: call('drive:signOut'),

  onJob: (fn) => ipcRenderer.on('job:update', (_e, d) => fn(d)),
  onLibraryChanged: (fn) => ipcRenderer.on('library:changed', () => fn()),
});
