// Optional: save recordings to the user's own Google Drive.
// Uses the narrow "drive.file" permission: AudioFlow can only see the files it creates itself.
// Sign-in happens on Google's own page; the app only receives a short-lived (1 hour) pass.
import { GOOGLE_WEB_CLIENT_ID } from './config.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER_NAME = 'AudioFlow';
const KEY = 'af-google';

export const isConfigured = () => Boolean(GOOGLE_WEB_CLIENT_ID);

function saved() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || {};
  } catch {
    return {};
  }
}

export function isSignedIn() {
  const s = saved();
  return Boolean(s.token && s.expires > Date.now() + 60_000);
}
export const wasConnected = () => Boolean(saved().connected);

const appUrl = () => location.origin + location.pathname;

// Goes to Google's sign-in page, then comes back to the app.
// `after` is remembered and done when we come back (for example: upload lecture X).
export function signIn(after) {
  const state = crypto.randomUUID();
  sessionStorage.setItem('af-oauth-state', state);
  localStorage.setItem('af-oauth-after', JSON.stringify(after || null));
  const params = new URLSearchParams({
    client_id: GOOGLE_WEB_CLIENT_ID,
    redirect_uri: appUrl(),
    response_type: 'token',
    scope: SCOPE,
    include_granted_scopes: 'true',
    state,
  });
  if (wasConnected()) params.set('prompt', 'none');
  location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + params);
}

// Call once when the app opens. Returns what to do next (or null).
export function handleRedirect() {
  if (!location.hash.includes('state=')) return null;
  const p = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', appUrl());
  const expected = sessionStorage.getItem('af-oauth-state');
  sessionStorage.removeItem('af-oauth-state');
  const after = JSON.parse(localStorage.getItem('af-oauth-after') || 'null');
  localStorage.removeItem('af-oauth-after');
  if (!expected || p.get('state') !== expected) return null;
  if (p.get('error')) {
    // "Silent" sign-in didn't work: try again with the normal Google page.
    if (p.get('error') !== 'access_denied' && wasConnected()) {
      localStorage.setItem(KEY, JSON.stringify({ connected: false }));
      signIn(after);
      return { redirecting: true };
    }
    return { error: 'Google sign-in was cancelled.' };
  }
  const token = p.get('access_token');
  if (!token || !(p.get('scope') || '').includes('drive.file')) {
    return { error: 'Please tick the Google Drive box on the Google page so AudioFlow can save files.' };
  }
  localStorage.setItem(KEY, JSON.stringify({ token, expires: Date.now() + Number(p.get('expires_in') || 3600) * 1000, connected: true }));
  return { after };
}

export function signOut() {
  const s = saved();
  if (s.token) fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(s.token), { method: 'POST' }).catch(() => {});
  localStorage.removeItem(KEY);
}

class NeedSignIn extends Error {}
export { NeedSignIn };

async function call(url, options = {}) {
  if (!isSignedIn()) throw new NeedSignIn('Please sign in to Google again.');
  const res = await fetch(url, { ...options, headers: { ...(options.headers || {}), Authorization: 'Bearer ' + saved().token } });
  if (res.status === 401) {
    localStorage.setItem(KEY, JSON.stringify({ connected: true }));
    throw new NeedSignIn('Please sign in to Google again.');
  }
  if (!res.ok) throw new Error('Google Drive said: ' + res.status + ' ' + (await res.text()).slice(0, 200));
  return res;
}

async function folderId() {
  const q = encodeURIComponent(`name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const found = await (await call(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`)).json();
  if (found.files && found.files.length) return found.files[0].id;
  const created = await (await call('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
  })).json();
  return created.id;
}

// Big files (audio) go in two steps: say what's coming, then send it.
async function uploadFile({ name, blob, parent, asGoogleDoc = false }) {
  const meta = { name, parents: [parent] };
  if (asGoogleDoc) meta.mimeType = 'application/vnd.google-apps.document';
  const start = await call('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,webViewLink', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': blob.type || 'application/octet-stream' },
    body: JSON.stringify(meta),
  });
  const where = start.headers.get('Location');
  const res = await call(where, { method: 'PUT', body: blob });
  return res.json();
}

// Uploads the recording and (if there is one) the transcript as a Google Doc.
export async function uploadLecture({ title, audio, audioName, transcript }) {
  const parent = await folderId();
  const out = {};
  if (audio) out.audio = await uploadFile({ name: audioName, blob: audio, parent });
  if (transcript) {
    out.doc = await uploadFile({
      name: `${title} (transcript)`,
      blob: new Blob([transcript], { type: 'text/plain' }),
      parent,
      asGoogleDoc: true,
    });
  }
  return out;
}
