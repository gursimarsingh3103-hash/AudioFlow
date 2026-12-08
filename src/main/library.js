// Keeps track of recordings on disk. Each recording gets its own folder:
//   <Library>/<2026-01-15 Biology lecture>/
//        2026-01-15 Biology lecture.mp3
//        transcript.txt
//        recording.json   (title, bookmarks, transcript, speaker names, Drive links)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function safeName(s) {
  return (s || 'Recording').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Recording';
}

function dateStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}`;
}

class Library {
  constructor(getDir) {
    this.getDir = getDir;
  }

  dir() {
    const d = this.getDir();
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

  // Creates a new, empty recording folder and returns its record.
  create(title, course = '') {
    const id = crypto.randomUUID();
    const base = safeName(`${dateStamp()} ${title || 'Lecture'}`);
    let folder = path.join(this.dir(), base);
    for (let i = 2; fs.existsSync(folder); i++) folder = path.join(this.dir(), `${base} (${i})`);
    fs.mkdirSync(folder, { recursive: true });
    const rec = {
      id,
      title: title || 'Lecture',
      course: course || '',
      createdAt: new Date().toISOString(),
      folder: path.basename(folder),
      audioFile: `${path.basename(folder)}.mp3`,
      hasLocalAudio: false,
      duration: 0,
      bookmarks: [],
      notes: '',
      speakerNames: {},
      transcript: null,
      drive: {},
    };
    this.save(rec);
    return rec;
  }

  folderOf(rec) {
    return path.join(this.dir(), rec.folder);
  }

  videoPath(rec) {
    return path.join(this.folderOf(rec), rec.videoFile || `${rec.folder}.mp4`);
  }

  audioPath(rec) {
    return path.join(this.folderOf(rec), rec.audioFile);
  }

  save(rec) {
    fs.writeFileSync(path.join(this.folderOf(rec), 'recording.json'), JSON.stringify(rec, null, 2));
    return rec;
  }

  list() {
    const out = [];
    for (const name of fs.readdirSync(this.dir())) {
      const f = path.join(this.dir(), name, 'recording.json');
      try {
        const rec = JSON.parse(fs.readFileSync(f, 'utf8'));
        rec.folder = name; // the user may have renamed the folder
        rec.hasLocalAudio = fs.existsSync(this.audioPath(rec));
        rec.hasLocalVideo = !!rec.videoFile && fs.existsSync(this.videoPath(rec));
        out.push(rec);
      } catch {
        /* not one of ours */
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id) {
    const rec = this.list().find((r) => r.id === id);
    if (!rec) throw new Error('Recording not found');
    return rec;
  }

  update(id, changes) {
    const rec = { ...this.get(id), ...changes };
    return this.save(rec);
  }
}

module.exports = { Library, safeName };
