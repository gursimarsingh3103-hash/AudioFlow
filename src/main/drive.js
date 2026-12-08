// Google Drive support. Users only click "Sign in with Google" in their browser.
// The app asks for the narrow "drive.file" permission: it can only see files it created itself.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { app, shell, safeStorage } = require('electron');
const { OAuth2Client } = require('google-auth-library');

const SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/drive.file'];
const FOLDER_NAME = 'AudioFlow';

function loadClientConfig() {
  const envId = process.env.GOOGLE_CLIENT_ID;
  if (envId) return { clientId: envId, clientSecret: process.env.GOOGLE_CLIENT_SECRET || '' };
  try {
    return require('./oauth-config.json');
  } catch {
    return { clientId: '', clientSecret: '' };
  }
}

// Where the Google sign-in is remembered.
// On Mac we do NOT use the Keychain: for an app that isn't signed with a paid Apple certificate,
// macOS asks for your password every time the app updates. Instead the file is readable only by
// your own user account. On Windows and Linux the system's encryption is used (no prompts).
const useKeychain = () => process.platform !== 'darwin' && safeStorage.isEncryptionAvailable();
const tokenFile = () => path.join(app.getPath('userData'), useKeychain() ? 'google-token.bin' : 'google-token.json');

function saveTokens(tokens) {
  const json = JSON.stringify(tokens);
  const data = useKeychain() ? safeStorage.encryptString(json) : Buffer.from(json);
  fs.writeFileSync(tokenFile(), data, { mode: 0o600 });
}

function loadTokens() {
  // An old Keychain-encrypted sign-in on Mac would trigger the password prompt: drop it (just sign in again).
  if (process.platform === 'darwin') fs.rmSync(path.join(app.getPath('userData'), 'google-token.bin'), { force: true });
  try {
    const data = fs.readFileSync(tokenFile());
    const json = useKeychain() ? safeStorage.decryptString(data) : data.toString();
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function emailFromIdToken(idToken) {
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString());
    return payload.email || null;
  } catch {
    return null;
  }
}

class Drive {
  constructor() {
    this.config = loadClientConfig();
    this.client = null;
    const saved = loadTokens();
    if (saved && this.isConfigured()) {
      this.client = this.makeClient();
      this.client.setCredentials(saved);
      this.email = saved.email || null;
    }
  }

  isConfigured() {
    return Boolean(this.config.clientId);
  }

  makeClient(redirectUri) {
    const client = new OAuth2Client({
      clientId: this.config.clientId,
      clientSecret: this.config.clientSecret || undefined,
      redirectUri,
    });
    client.on('tokens', (t) => saveTokens({ ...client.credentials, ...t, email: this.email }));
    return client;
  }

  status() {
    return { configured: this.isConfigured(), signedIn: Boolean(this.client), email: this.email || null };
  }

  // Opens the browser for Google sign-in, then catches the answer on a local, temporary web address.
  async signIn() {
    if (!this.isConfigured()) throw new Error('Google sign-in is not set up in this build of the app.');
    const server = http.createServer();
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const redirectUri = `http://127.0.0.1:${server.address().port}`;
    const client = this.makeClient(redirectUri);
    const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
    const state = require('crypto').randomBytes(16).toString('hex');
    const url = client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: SCOPES,
      code_challenge_method: 'S256',
      code_challenge: codeChallenge,
      state,
    });

    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Sign-in timed out. Please try again.')), 5 * 60 * 1000);
      server.on('request', (req, res) => {
        const q = new URL(req.url, redirectUri).searchParams;
        if (!q.get('code') && !q.get('error')) {
          res.writeHead(404).end();
          return;
        }
        const ok = q.get('code') && q.get('state') === state;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<html><body style="font-family:sans-serif;text-align:center;padding-top:80px">
          <h2>${ok ? 'Signed in! You can close this tab and go back to AudioFlow.' : 'Sign-in was cancelled.'}</h2></body></html>`);
        clearTimeout(timer);
        ok ? resolve(q.get('code')) : reject(new Error(q.get('error') || 'Sign-in failed.'));
      });
      shell.openExternal(url);
    }).finally(() => server.close());

    const { tokens } = await client.getToken({ code, codeVerifier, redirect_uri: redirectUri });
    this.email = emailFromIdToken(tokens.id_token);
    client.setCredentials(tokens);
    saveTokens({ ...tokens, email: this.email });
    this.client = client;
    this.folderId = null;
    return this.status();
  }

  async signOut() {
    try {
      if (this.client) await this.client.revokeCredentials();
    } catch {
      /* already revoked: ignore */
    }
    this.client = null;
    this.email = null;
    this.folderId = null;
    fs.rmSync(tokenFile(), { force: true });
    return this.status();
  }

  async request(url, init = {}) {
    if (!this.client) throw new Error('Not signed in to Google Drive.');
    const { token } = await this.client.getAccessToken();
    const res = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`Google Drive error ${res.status}: ${await res.text()}`);
    return res;
  }

  async ensureFolder() {
    if (this.folderId) return this.folderId;
    const q = encodeURIComponent(`name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
    const found = await (await this.request(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`)).json();
    if (found.files && found.files.length) return (this.folderId = found.files[0].id);
    const created = await (
      await this.request('https://www.googleapis.com/drive/v3/files?fields=id', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
      })
    ).json();
    return (this.folderId = created.id);
  }

  // Uploads a file into the "AudioFlow" folder. Pass asGoogleDoc to turn a .txt into a Google Doc.
  async upload(filePath, { name, mimeType, asGoogleDoc = false, existingId = null } = {}) {
    const folderId = await this.ensureFolder();
    const meta = { name: name || path.basename(filePath) };
    if (!existingId) meta.parents = [folderId];
    if (asGoogleDoc) meta.mimeType = 'application/vnd.google-apps.document';
    const base = existingId
      ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=resumable`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable';
    const start = await this.request(`${base}&fields=id,webViewLink`, {
      method: existingId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': mimeType },
      body: JSON.stringify(meta),
    });
    const session = start.headers.get('location');
    const data = fs.readFileSync(filePath);
    const res = await fetch(session, { method: 'PUT', headers: { 'Content-Type': mimeType }, body: data });
    if (!res.ok) throw new Error(`Upload failed (${res.status}): ${await res.text()}`);
    return res.json();
  }
}

module.exports = { Drive };
