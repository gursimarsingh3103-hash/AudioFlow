const test = require('node:test');
const assert = require('node:assert');
const { mergeTurns, renumberSpeakers, splitRange, cleanText } = require('../src/main/transcriber');
const { toSrt, toText, turns } = require('../src/main/exporters');

test('merges neighbouring pieces from the same speaker', () => {
  const t = mergeTurns([{ start: 0, end: 2, speaker: 3 }, { start: 2.3, end: 4, speaker: 3 }, { start: 5, end: 6, speaker: 1 }]);
  assert.deepStrictEqual(t.map((x) => [x.start, x.end, x.speaker]), [[0, 4, 3], [5, 6, 1]]);
});

test('numbers speakers in order of first appearance', () => {
  const t = [{ speaker: 7 }, { speaker: 2 }, { speaker: 7 }];
  assert.strictEqual(renumberSpeakers(t), 2);
  assert.deepStrictEqual(t.map((x) => x.speaker), [1, 2, 1]);
});

test('splits long turns into chunks Whisper can handle', () => {
  const samples = new Float32Array(16000 * 70).fill(0.1);
  const pieces = splitRange(samples, 0, 70);
  assert.ok(pieces.length >= 3);
  for (const [a, b] of pieces) assert.ok(b - a <= 28.01);
  assert.strictEqual(pieces[pieces.length - 1][1], 70);
});

test('collapses repeated hallucinations', () => {
  assert.strictEqual(cleanText('Thank you. Thank you. Thank you. Thank you. Thank you.'), 'Thank you.');
});

test('exports text and subtitles with speaker names', () => {
  const rec = {
    title: 'Test', createdAt: new Date().toISOString(), speakerNames: { 1: 'Professor' },
    transcript: { segments: [{ start: 0, end: 2, speaker: 1, text: 'Hello' }, { start: 2, end: 4, speaker: 1, text: 'class.' }, { start: 4, end: 6.5, speaker: 2, text: 'Hi!' }] },
  };
  assert.strictEqual(turns(rec).length, 2);
  assert.match(toText(rec), /\[0:00\] Professor: Hello class\./);
  assert.match(toSrt(rec), /00:00:04,000 --> 00:00:06,500\nSpeaker 2: Hi!/);
});

test('drops sentences the speech model was only guessing (the "random words")', () => {
  const { dropUnsureSentences } = require('../src/main/transcriber');
  const result = {
    text: 'Revenue is recognized. I take the left.',
    tokens: [' Rev', 'enue', ' is', ' recognized', '.', ' I', ' take', ' the', ' le', 'ft', '.'],
    timestamps: [0, 0.2, 0.4, 0.6, 0.9, 5, 5.3, 5.6, 5.8, 5.9, 6.2],
    ys_log_probs: [-0.01, 0, -0.02, -0.05, -0.01, -0.06, -0.83, -0.07, -1.15, -0.01, -0.03],
  };
  assert.strictEqual(dropUnsureSentences(result), 'Revenue is recognized.');
  // Models that give no scores keep their text.
  assert.strictEqual(dropUnsureSentences({ text: 'hello there' }), 'hello there');
});

test('drops quiet chatter far from the mic but keeps the lecturer', () => {
  const { dropFaintRegions } = require('../src/main/transcriber');
  const sr = 16000;
  const samples = new Float32Array(sr * 40);
  const fill = (a, b, amp) => { for (let i = a * sr; i < b * sr; i++) samples[i] = amp * Math.sin(i / 5); };
  fill(0, 10, 0.3); // lecturer
  fill(12, 14, 0.01); // students at the back (about 30 dB quieter)
  fill(16, 30, 0.2); // lecturer, a bit further from the mic
  fill(32, 38, 0.3);
  const kept = dropFaintRegions(samples, [[0, 10], [12, 14], [16, 30], [32, 38]]);
  assert.deepStrictEqual(kept, [[0, 10], [16, 30], [32, 38]]);
});
