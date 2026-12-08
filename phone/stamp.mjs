// Gives the phone app a new build number whenever its files change, so phones notice the
// update and show "Update available, Reload". Run after editing docs/app:  cd phone && npm run stamp
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'app');
const swPath = path.join(app, 'sw.js');

export function buildHash(appDir) {
  const sw = fs.readFileSync(path.join(appDir, 'sw.js'), 'utf8');
  const files = sw.match(/const FILES = \[([\s\S]*?)\];/)[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1)).filter((f) => f !== './');
  const h = crypto.createHash('sha256');
  for (const f of files) h.update(f).update(fs.readFileSync(path.join(appDir, f)));
  // sw.js itself, without its own BUILD line.
  h.update(sw.replace(/const BUILD = '[^']*';/, ''));
  return h.digest('hex').slice(0, 10);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hash = buildHash(app);
  const sw = fs.readFileSync(swPath, 'utf8');
  fs.writeFileSync(swPath, sw.replace(/const BUILD = '[^']*';/, `const BUILD = '${hash}';`));
  console.log('Phone app build', hash);
}
