// Turns a transcript into text formats people can share: plain text, Markdown and subtitles (SRT).

function clock(sec, withMs = false) {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = Math.floor(s % 60);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  if (withMs) return `${p(h)}:${p(m)}:${p(r)},${p(Math.round((s % 1) * 1000), 3)}`;
  return h ? `${h}:${p(m)}:${p(r)}` : `${m}:${p(r)}`;
}

function speakerName(rec, n) {
  if (!n) return '';
  return (rec.speakerNames && rec.speakerNames[n]) || `Speaker ${n}`;
}

// Groups segments into "turns": one block each time the speaker changes.
function turns(rec) {
  const out = [];
  for (const s of (rec.transcript && rec.transcript.segments) || []) {
    const last = out[out.length - 1];
    if (last && last.speaker === s.speaker) {
      last.text += ' ' + s.text;
      last.end = s.end;
    } else {
      out.push({ ...s });
    }
  }
  return out;
}

function toText(rec) {
  const lines = [`${rec.title}`, `Recorded: ${new Date(rec.createdAt).toLocaleString()}`, ''];
  for (const t of turns(rec)) {
    const who = speakerName(rec, t.speaker);
    lines.push(`[${clock(t.start)}] ${who ? who + ': ' : ''}${t.text}`, '');
  }
  if (rec.bookmarks && rec.bookmarks.length) {
    lines.push('Bookmarks:');
    for (const b of rec.bookmarks) lines.push(`  [${clock(b.t)}] ${b.label || 'Bookmark'}`);
  }
  if (rec.notes) lines.push('', 'My notes:', rec.notes);
  if (rec.aiNotes) lines.push('', 'AI study notes:', rec.aiNotes);
  return lines.join('\n');
}

function toMarkdown(rec) {
  const lines = [`# ${rec.title}`, '', `_Recorded ${new Date(rec.createdAt).toLocaleString()}_`, ''];
  if (rec.bookmarks && rec.bookmarks.length) {
    lines.push('## Bookmarks', '');
    for (const b of rec.bookmarks) lines.push(`- **${clock(b.t)}** ${b.label || 'Bookmark'}`);
    lines.push('');
  }
  if (rec.notes) lines.push('## My notes', '', rec.notes, '');
  if (rec.aiNotes) lines.push('## AI study notes', '', rec.aiNotes, '');
  lines.push('## Transcript', '');
  for (const t of turns(rec)) {
    const who = speakerName(rec, t.speaker);
    lines.push(`**${who ? who + ' ' : ''}(${clock(t.start)})**  `, t.text, '');
  }
  return lines.join('\n');
}

function toSrt(rec) {
  const segs = (rec.transcript && rec.transcript.segments) || [];
  return segs
    .map((s, i) => {
      const who = speakerName(rec, s.speaker);
      return `${i + 1}\n${clock(s.start, true)} --> ${clock(s.end, true)}\n${who ? who + ': ' : ''}${s.text}\n`;
    })
    .join('\n');
}

module.exports = { clock, turns, toText, toMarkdown, toSrt };
