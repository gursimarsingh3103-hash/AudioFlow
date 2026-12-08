const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { migrateFromOldName } = require('../src/main/migrate');

test('moves settings, models and recordings from the old "Lecture Recorder" name', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'af-'));
  const appData = path.join(root, 'appdata');
  const docs = path.join(root, 'Documents');
  const oldData = path.join(appData, 'Lecture Recorder');
  fs.mkdirSync(path.join(oldData, 'models'), { recursive: true });
  fs.writeFileSync(path.join(oldData, 'settings.json'), JSON.stringify({ libraryDir: path.join(docs, 'Lecture Recorder'), modelSize: 'small' }));
  fs.mkdirSync(path.join(docs, 'Lecture Recorder', 'My lecture'), { recursive: true });
  const userData = path.join(appData, 'AudioFlow');

  migrateFromOldName(appData, userData, docs);

  const s = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8'));
  assert.strictEqual(s.modelSize, 'small');
  assert.strictEqual(s.libraryDir, path.join(docs, 'AudioFlow'));
  assert.ok(fs.existsSync(path.join(userData, 'models')));
  assert.ok(fs.existsSync(path.join(docs, 'AudioFlow', 'My lecture')));
  migrateFromOldName(appData, userData, docs); // running twice is harmless
  assert.ok(fs.existsSync(path.join(docs, 'AudioFlow', 'My lecture')));
});
