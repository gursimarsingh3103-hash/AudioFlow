// Checks for the phone app (docs/app). Same hard rule as the desktop app:
// it must never call an online AI service or need a key.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const APP = path.join(__dirname, '..', 'docs', 'app');
const BANNED = [
  /generativelanguage\.googleapis\.com/i, /aiplatform\.googleapis\.com/i, /@google\/genai|@google\/generative-ai/i,
  /api\.openai\.com/i, /api\.anthropic\.com/i, /api\.groq\.com/i, /api-inference\.huggingface\.co/i, /router\.huggingface\.co/i,
  /\bapi[_-]?key\b/i,
];

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}

test('phone app never calls an online AI service', () => {
  for (const f of files(APP).filter((f) => /\.(js|mjs|html|json|webmanifest)$/.test(f))) {
    const text = fs.readFileSync(f, 'utf8');
    for (const re of BANNED) assert.ok(!re.test(text), `${path.relative(APP, f)} uses ${re}`);
  }
});

test('every file the offline cache needs exists', () => {
  const sw = fs.readFileSync(path.join(APP, 'sw.js'), 'utf8');
  const list = sw.match(/const FILES = \[([\s\S]*?)\];/)[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
  for (const f of list) if (f !== './') assert.ok(fs.existsSync(path.join(APP, f)), `missing ${f}`);
});

test('resampler keeps the length right', async () => {
  const { Resampler } = await import(pathToFileURL(path.join(APP, 'audio-utils.js')));
  for (const [from, to] of [[48000, 16000], [44100, 16000], [48000, 24000], [44100, 24000]]) {
    const r = new Resampler(from, to);
    let n = 0;
    for (let i = 0; i < 10; i++) n += r.process(new Float32Array(from / 10)).length;
    assert.ok(Math.abs(n - to) <= 2, `${from}->${to}: ${n}`);
  }
});

test('exports have timestamps and paragraphs', async () => {
  const { toText, toSrt, clock } = await import(pathToFileURL(path.join(APP, 'exporters.js')));
  const rec = {
    title: 'Biology', createdAt: 0, bookmarks: [{ t: 65 }],
    transcript: { segments: [{ start: 0, end: 3, text: 'Hello.' }, { start: 3.5, end: 6, text: 'Cells.' }, { start: 70, end: 72, text: 'Later.' }] },
  };
  const txt = toText(rec);
  assert.match(txt, /\[0:00\] Hello\. Cells\./);
  assert.match(txt, /\[1:10\] Later\./);
  assert.match(txt, /\[1:05\] Bookmark/);
  assert.match(toSrt(rec), /00:00:03,500 --> 00:00:06,000/);
  assert.strictEqual(clock(3725), '1:02:05');
});

test('phone app build number is up to date (run: cd phone && npm run stamp)', async () => {
  const { buildHash } = await import(pathToFileURL(path.join(__dirname, '..', 'phone', 'stamp.mjs')));
  const sw = fs.readFileSync(path.join(APP, 'sw.js'), 'utf8');
  const build = sw.match(/const BUILD = '([^']*)';/)[1];
  assert.strictEqual(build, buildHash(APP), 'docs/app changed: run "cd phone && npm run stamp" so phones get the update');
});

test('phone summaries read the model answer like the desktop app', async () => {
  const { parseSummary, chunkText } = await import(pathToFileURL(path.join(APP, 'summarizer.js')));
  const r = parseSummary('SUMMARY:\nCells make energy.\nKEY POINTS:\n- Mitochondria\n- ATP');
  assert.strictEqual(r.text, 'Cells make energy.');
  assert.deepStrictEqual(r.points, ['Mitochondria', 'ATP']);
  assert.ok(chunkText('One. Two. Three. Four.', 3, (t) => t.split(' ').length).length >= 2);
});

test('Word export is a valid zip with the document inside', async () => {
  const { makeDocx } = await import(pathToFileURL(path.join(APP, 'docx.js')));
  const blob = makeDocx([{ type: 'title', text: 'Bio & <Chem>' }, { type: 'p', text: 'ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ' }], 'Bio');
  const buf = Buffer.from(await blob.arrayBuffer());
  assert.strictEqual(buf.readUInt32LE(0), 0x04034b50);
  assert.strictEqual(buf.readUInt32LE(buf.length - 22), 0x06054b50);
  const text = buf.toString('utf8');
  assert.ok(text.includes('word/document.xml'));
  assert.ok(text.includes('Bio &amp; &lt;Chem&gt;'));
  assert.ok(text.includes('ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ'));
});
