// Checks GitHub for a newer AudioFlow and downloads the right installer for this computer.
// It only reads the public "latest release" page of the AudioFlow repository: no account, no key,
// and nothing about the user or their recordings is sent.
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');

const REPO = 'gursimarsingh3103-hash/AudioFlow';
const LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`;

// "v0.2.0" -> [0, 2, 0]. Anything after a "-" (like "-beta") is ignored.
function parseVersion(v) {
  return String(v || '')
    .trim()
    .replace(/^v/i, '')
    .split('-')[0]
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
}

function isNewer(latest, current) {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
}

// Picks the installer made for this computer from the release's files.
function pickAsset(assets, platform, arch) {
  const list = assets || [];
  if (platform === 'darwin') return list.find((a) => a.name.endsWith(`-mac-${arch}.dmg`)) || null;
  if (platform === 'win32') return list.find((a) => /-windows-setup\.exe$/.test(a.name)) || null;
  return null;
}

// Plan B when GitHub's API is busy (it allows 60 checks an hour per internet connection):
// the normal "latest release" web page redirects to the newest version's page.
async function latestFromPage(fetchImpl) {
  const res = await fetchImpl(RELEASES_PAGE, { redirect: 'manual', headers: { 'User-Agent': 'AudioFlow-update-check' } });
  const m = String(res.headers.get('location') || '').match(/\/releases\/tag\/(v?[\d.]+)/);
  if (!m) throw new Error(`Could not check for updates (GitHub answered ${res.status}).`);
  const tag = m[1];
  const v = tag.replace(/^v/i, '');
  const file = (name) => ({ name, browser_download_url: `https://github.com/${REPO}/releases/download/${tag}/${name}`, size: 0 });
  return {
    tag_name: tag,
    html_url: `https://github.com/${REPO}/releases/tag/${tag}`,
    assets: [file(`AudioFlow-${v}-mac-arm64.dmg`), file(`AudioFlow-${v}-mac-x64.dmg`), file(`AudioFlow-${v}-windows-setup.exe`)],
  };
}

async function checkForUpdate(currentVersion, { platform = process.platform, arch = process.arch, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(LATEST_URL, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'AudioFlow-update-check' } });
  if (res.status === 404) return { available: false, current: currentVersion };
  const rel = res.ok ? await res.json() : await latestFromPage(fetchImpl);
  const latest = String(rel.tag_name || '').replace(/^v/i, '');
  const asset = pickAsset(rel.assets, platform, arch);
  return {
    available: !rel.draft && !rel.prerelease && isNewer(latest, currentVersion),
    current: currentVersion,
    latest,
    notes: String(rel.body || '').slice(0, 2000),
    page: rel.html_url || RELEASES_PAGE,
    asset: asset ? { name: asset.name, url: asset.browser_download_url, size: asset.size } : null,
  };
}

async function downloadInstaller(asset, destDir, onProgress = () => {}) {
  if (!asset || !/^https:\/\/github\.com\//.test(asset.url)) throw new Error('No installer found for this computer.');
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, path.basename(asset.name));
  const res = await fetch(asset.url, { redirect: 'follow', headers: { 'User-Agent': 'AudioFlow-update-check' } });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}).`);
  const total = Number(res.headers.get('content-length')) || asset.size || 0;
  let done = 0;
  const body = Readable.fromWeb(res.body);
  body.on('data', (c) => {
    done += c.length;
    onProgress(total ? Math.round((done / total) * 100) : null);
  });
  await pipeline(body, fs.createWriteStream(dest + '.part'));
  fs.renameSync(dest + '.part', dest);
  return dest;
}

module.exports = { REPO, RELEASES_PAGE, parseVersion, isNewer, pickAsset, checkForUpdate, downloadInstaller };
