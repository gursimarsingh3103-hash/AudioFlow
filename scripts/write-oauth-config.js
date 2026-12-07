// Writes src/main/oauth-config.json from environment variables, so the Google
// "Sign in" button works in the installers without users entering any key.
// Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (GitHub Actions secrets, or a local .env file).
const fs = require('fs');
const path = require('path');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const out = path.join(__dirname, '..', 'src', 'main', 'oauth-config.json');
const clientId = process.env.GOOGLE_CLIENT_ID || '';
const clientSecret = process.env.GOOGLE_CLIENT_SECRET || '';
if (!clientId) {
  console.warn('GOOGLE_CLIENT_ID is not set: the app will build, but Google Drive sign-in will be turned off.');
}
fs.writeFileSync(out, JSON.stringify({ clientId, clientSecret }, null, 2));
console.log('Wrote', out);
