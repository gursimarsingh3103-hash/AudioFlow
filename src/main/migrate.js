// The app used to be called "Lecture Recorder". This carries over settings, downloaded models,
// the Google sign-in and the recordings folder, so nothing is lost after the rename to AudioFlow.
const fs = require('fs');
const path = require('path');

function move(from, to) {
  try {
    if (fs.existsSync(from) && !fs.existsSync(to)) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(from, to);
    }
  } catch {
    /* ignore: worst case the models download again */
  }
}

function migrateFromOldName(appData, userData, documents) {
  const oldData = path.join(appData, 'Lecture Recorder');
  if (fs.existsSync(oldData) && !fs.existsSync(path.join(userData, 'settings.json'))) {
    for (const name of ['settings.json', 'google-token.bin', 'models']) move(path.join(oldData, name), path.join(userData, name));
  }
  const oldLib = path.join(documents, 'Lecture Recorder');
  const newLib = path.join(documents, 'AudioFlow');
  move(oldLib, newLib);
  // Point a saved library setting at the moved folder.
  const settingsFile = path.join(userData, 'settings.json');
  try {
    const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    if (s.libraryDir === oldLib && fs.existsSync(newLib)) {
      s.libraryDir = newLib;
      fs.writeFileSync(settingsFile, JSON.stringify(s, null, 2));
    }
  } catch {
    /* no settings yet */
  }
}

module.exports = { migrateFromOldName };
