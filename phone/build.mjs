// Copies the MP3 library the phone app needs into docs/app/vendor, so recording works offline from the start.
// Run:  cd phone && npm install --ignore-scripts && npm run build
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'docs', 'app', 'vendor');
const nm = path.join(here, 'node_modules');
fs.mkdirSync(out, { recursive: true });

// 1. lamejs (makes the MP3 files).
fs.copyFileSync(path.join(nm, '@breezystack', 'lamejs', 'dist', 'lamejs.js'), path.join(out, 'lamejs.js'));

// 2. Licenses of these libraries.
const lic = (p) => (fs.existsSync(path.join(nm, p)) ? fs.readFileSync(path.join(nm, p), 'utf8') : '');
fs.writeFileSync(
  path.join(out, 'LICENSES.txt'),
  [
    '== Transformers.js (Apache-2.0), loaded from jsDelivr ==\nhttps://github.com/huggingface/transformers.js/blob/main/LICENSE',
    '== onnxruntime-web (MIT License, Copyright (c) Microsoft Corporation), loaded from jsDelivr ==\nhttps://github.com/microsoft/onnxruntime/blob/main/LICENSE',
    '== lamejs (LGPL-3.0) ==\n' + lic('@breezystack/lamejs/LICENSE'),
  ].join('\n\n'),
);
console.log('Vendor files written to', out);
