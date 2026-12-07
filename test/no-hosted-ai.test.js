// Guard rail: the app must never call an online AI API (they need keys and get retired,
// like the "gemini-2.5-flash ... 404 NOT_FOUND" error). Opening an AI *website* is fine.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const BANNED = [
  /generativelanguage\.googleapis\.com/i, /aiplatform\.googleapis\.com/i, /@google\/genai|@google\/generative-ai/i,
  /api\.openai\.com/i, /api\.anthropic\.com/i, /api\.groq\.com/i, /api-inference\.huggingface\.co/i,
  /\bapi[_-]?key\b/i,
];

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}

test('no online AI API is called anywhere in the app', () => {
  const src = path.join(__dirname, '..', 'src');
  for (const f of files(src).filter((f) => /\.(js|html|json)$/.test(f))) {
    const text = fs.readFileSync(f, 'utf8');
    for (const re of BANNED) assert.ok(!re.test(text), `${path.relative(src, f)} uses ${re}`);
  }
  const pkg = require('../package.json');
  for (const dep of Object.keys(pkg.dependencies)) assert.ok(!/openai|anthropic|genai|generative-ai/.test(dep), dep);
});
