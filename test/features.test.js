// Tests for the 0.2 features: summaries, update check, courses and PDF/Word export.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { chunkText, parseSummary, summarize } = require('../src/main/summarizer');
const updates = require('../src/main/updates');
const exporters = require('../src/main/exporters');
const { Library } = require('../src/main/library');

const words = (t) => t.split(/\s+/).filter(Boolean).length;

test('chunkText keeps every word and respects the size limit', () => {
  const text = Array.from({ length: 200 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
  const chunks = chunkText(text, 50, words);
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.ok(words(c) <= 50, `chunk too big: ${words(c)}`);
  assert.strictEqual(chunks.join(' ').split(/\s+/).length, text.split(/\s+/).length);
  // A long text with no punctuation at all is cut by words.
  const flat = 'word '.repeat(500);
  assert.ok(chunkText(flat, 100, words).every((c) => words(c) <= 100));
});

test('parseSummary reads the expected format and small slips', () => {
  const a = parseSummary('SUMMARY:\nCells make energy.\nKEY POINTS:\n- Mitochondria\n- ATP\n');
  assert.deepStrictEqual(a, { text: 'Cells make energy.', points: ['Mitochondria', 'ATP'] });
  const b = parseSummary('**Summary:** Cells make energy.\n\n**Key Points:**\n1. Mitochondria\n2. **ATP**');
  assert.strictEqual(b.text, 'Cells make energy.');
  assert.deepStrictEqual(b.points, ['Mitochondria', 'ATP']);
  const c = parseSummary('Just a paragraph.\n• one point');
  assert.strictEqual(c.text, 'Just a paragraph.');
  assert.deepStrictEqual(c.points, ['one point']);
});

test('summarize uses one prompt for short lectures and part notes for long ones', async () => {
  const prompts = [];
  const ask = async (p) => {
    prompts.push(p);
    return p.includes('part') && p.includes('List the important points') ? '- a point\n- another' : 'SUMMARY:\nShort.\nKEY POINTS:\n- One';
  };
  const short = await summarize({ text: 'A short lecture.', ask, count: words, maxInputTokens: 100 });
  assert.strictEqual(prompts.length, 1);
  assert.deepStrictEqual(short, { text: 'Short.', points: ['One'] });
  prompts.length = 0;
  const long = await summarize({ text: 'This is one sentence. '.repeat(100), ask, count: words, maxInputTokens: 50 });
  assert.ok(prompts.length > 2);
  assert.match(prompts[prompts.length - 1], /notes taken from each part/);
  assert.strictEqual(long.text, 'Short.');
  await assert.rejects(summarize({ text: '  ', ask, count: words }));
});

test('update check compares versions and picks the right installer', async () => {
  assert.ok(updates.isNewer('v0.2.0', '0.1.2'));
  assert.ok(updates.isNewer('1.0.0', '0.9.9'));
  assert.ok(!updates.isNewer('0.2.0', '0.2.0'));
  assert.ok(!updates.isNewer('0.1.9', '0.2.0'));
  const assets = [
    { name: 'AudioFlow-0.3.0-mac-arm64.dmg', browser_download_url: 'https://github.com/x/mac-arm64', size: 1 },
    { name: 'AudioFlow-0.3.0-mac-x64.dmg', browser_download_url: 'https://github.com/x/mac-x64', size: 1 },
    { name: 'AudioFlow-0.3.0-windows-setup.exe', browser_download_url: 'https://github.com/x/win', size: 1 },
  ];
  assert.strictEqual(updates.pickAsset(assets, 'darwin', 'arm64').name, 'AudioFlow-0.3.0-mac-arm64.dmg');
  assert.strictEqual(updates.pickAsset(assets, 'darwin', 'x64').name, 'AudioFlow-0.3.0-mac-x64.dmg');
  assert.strictEqual(updates.pickAsset(assets, 'win32', 'x64').name, 'AudioFlow-0.3.0-windows-setup.exe');
  const fetchImpl = async (url) => {
    assert.match(url, /^https:\/\/api\.github\.com\/repos\/gursimarsingh3103-hash\/AudioFlow\/releases\/latest$/);
    return { ok: true, status: 200, json: async () => ({ tag_name: 'v0.3.0', html_url: 'https://github.com/r', assets }) };
  };
  const info = await updates.checkForUpdate('0.2.0', { platform: 'win32', arch: 'x64', fetchImpl });
  assert.strictEqual(info.available, true);
  assert.strictEqual(info.asset.url, 'https://github.com/x/win');
  const none = await updates.checkForUpdate('0.3.0', { platform: 'win32', arch: 'x64', fetchImpl });
  assert.strictEqual(none.available, false);
  // GitHub's API is busy: fall back to the "latest release" page redirect.
  const busy = async (url) =>
    url.includes('api.github.com')
      ? { ok: false, status: 403 }
      : { status: 302, headers: { get: () => 'https://github.com/gursimarsingh3103-hash/AudioFlow/releases/tag/v0.4.1' } };
  const fb = await updates.checkForUpdate('0.2.0', { platform: 'darwin', arch: 'arm64', fetchImpl: busy });
  assert.strictEqual(fb.latest, '0.4.1');
  assert.strictEqual(fb.asset.url, 'https://github.com/gursimarsingh3103-hash/AudioFlow/releases/download/v0.4.1/AudioFlow-0.4.1-mac-arm64.dmg');
});

const sample = () => ({
  title: 'Biology <week 3>',
  createdAt: '2026-12-01T10:00:00Z',
  duration: 125,
  course: 'Biology 101',
  speakerNames: { 1: 'Professor' },
  summary: { text: 'About cells.', points: ['Cells', 'Energy'] },
  bookmarks: [{ t: 12, label: 'Exam tip' }],
  transcript: { segments: [{ start: 0, end: 5, speaker: 1, text: 'Hello class.' }, { start: 5, end: 9, speaker: 2, text: 'A question.' }] },
});

test('PDF page and Word document include speaker names, summary and course', async () => {
  const html = exporters.toHtml(sample());
  assert.match(html, /Professor/);
  assert.match(html, /Speaker 2/);
  assert.match(html, /About cells\./);
  assert.match(html, /Biology 101/);
  assert.match(html, /Biology &lt;week 3&gt;/); // text is escaped
  assert.doesNotMatch(html, /<script/i);
  const buf = await exporters.toDocx(sample());
  assert.strictEqual(buf.subarray(0, 2).toString(), 'PK'); // .docx files are zip files
  const txt = exporters.toText(sample());
  assert.match(txt, /Course: Biology 101/);
  assert.match(txt, /Key points:\n {2}- Cells/);
});

test('recordings remember their course', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-'));
  const lib = new Library(() => dir);
  const r = lib.create('Lecture', 'Physics');
  assert.strictEqual(lib.get(r.id).course, 'Physics');
  lib.update(r.id, { course: '' });
  assert.strictEqual(lib.get(r.id).course, '');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('speech is kept only where someone talks', () => {
  const { clipToSpeech } = require('../src/main/transcriber');
  assert.deepStrictEqual(clipToSpeech(0, 30, [[2, 5], [10, 12], [29.9, 40]]), [[2, 5], [10, 12]]);
  assert.deepStrictEqual(clipToSpeech(0, 30, null), [[0, 30]]);
});

test('Parakeet is offered for English and has a download', () => {
  const models = require('../src/main/models');
  assert.ok(models.WHISPER_MODELS.parakeet.archive.startsWith('https://github.com/k2-fsa/sherpa-onnx/releases/'));
  const p = models.modelPaths('/m', 'parakeet');
  assert.strictEqual(p.kind, 'parakeet');
  assert.ok(p.joiner.endsWith('joiner.int8.onnx'));
});
