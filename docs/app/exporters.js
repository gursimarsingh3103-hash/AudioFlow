// Turns a transcript into text you can share: plain text, Markdown and subtitles (SRT).

export function clock(sec, withMs = false) {
  const s = Math.max(0, sec || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = Math.floor(s % 60);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  if (withMs) return `${p(h)}:${p(m)}:${p(r)},${p(Math.round((s % 1) * 1000) % 1000, 3)}`;
  return h ? `${h}:${p(m)}:${p(r)}` : `${m}:${p(r)}`;
}

const segs = (rec) => (rec.transcript && rec.transcript.segments) || [];

// Groups sentences into paragraphs: a new one after a pause or every minute or so.
export function paragraphs(rec) {
  const out = [];
  for (const s of segs(rec)) {
    const last = out[out.length - 1];
    if (last && s.start - last.end < 2 && s.start - last.start < 60) {
      last.text += ' ' + s.text;
      last.end = s.end;
    } else {
      out.push({ ...s });
    }
  }
  return out;
}

function bookmarkLines(rec, md) {
  if (!rec.bookmarks || !rec.bookmarks.length) return [];
  return [md ? '## Bookmarks\n' : 'Bookmarks:', ...rec.bookmarks.map((b) => (md ? `- **${clock(b.t)}** Bookmark` : `  [${clock(b.t)}] Bookmark`)), ''];
}

export function toText(rec) {
  const lines = [rec.title, `Recorded: ${new Date(rec.createdAt).toLocaleString()}`, ''];
  for (const p of paragraphs(rec)) lines.push(`[${clock(p.start)}] ${p.text}`, '');
  return [...lines, ...bookmarkLines(rec, false)].join('\n');
}

export function toMarkdown(rec) {
  const lines = [`# ${rec.title}`, '', `_Recorded ${new Date(rec.createdAt).toLocaleString()}_`, '', ...bookmarkLines(rec, true), '## Transcript', ''];
  for (const p of paragraphs(rec)) lines.push(`**(${clock(p.start)})**  `, p.text, '');
  return lines.join('\n');
}

export function toSrt(rec) {
  return segs(rec).map((s, i) => `${i + 1}\n${clock(s.start, true)} --> ${clock(s.end, true)}\n${s.text}\n`).join('\n');
}
