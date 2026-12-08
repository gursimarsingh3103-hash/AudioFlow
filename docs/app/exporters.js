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

// The transcript, or (if there isn't one yet) the live captions made while recording.
export function segments(rec) {
  const t = (rec.transcript && rec.transcript.segments) || [];
  if (t.length) return t;
  const c = rec.captions || [];
  return c.map((x, i) => ({ start: x.start, end: c[i + 1] ? Math.max(x.start, c[i + 1].start - 0.2) : x.start + 4, text: x.text }));
}
const segs = segments;
export const hasSummary = (rec) => Boolean(rec.summary && (rec.summary.text || (rec.summary.points || []).length));
const metaLine = (rec) => [new Date(rec.createdAt).toLocaleString(), rec.duration ? clock(rec.duration) : '', rec.course || ''].filter(Boolean).join(' · ');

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

function summaryLines(rec, md) {
  if (!hasSummary(rec)) return [];
  const out = [md ? '## Summary\n' : 'Summary:', rec.summary.text || '', ''];
  if ((rec.summary.points || []).length) out.push(md ? '## Key points\n' : 'Key points:', ...rec.summary.points.map((p) => (md ? `- ${p}` : `  - ${p}`)), '');
  return out;
}

export function toText(rec) {
  const lines = [rec.title, `Recorded: ${metaLine(rec)}`, '', ...summaryLines(rec, false)];
  if (hasSummary(rec)) lines.push('Transcript:', '');
  for (const p of paragraphs(rec)) lines.push(`[${clock(p.start)}] ${p.text}`, '');
  return [...lines, ...bookmarkLines(rec, false)].join('\n');
}

export function toMarkdown(rec) {
  const lines = [`# ${rec.title}`, '', `_${metaLine(rec)}_`, '', ...summaryLines(rec, true), ...bookmarkLines(rec, true), '## Transcript', ''];
  for (const p of paragraphs(rec)) lines.push(`**(${clock(p.start)})**  `, p.text, '');
  return lines.join('\n');
}

export function toSrt(rec) {
  return segs(rec).map((s, i) => `${i + 1}\n${clock(s.start, true)} --> ${clock(s.end, true)}\n${s.text}\n`).join('\n');
}

const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// A clean, printable page (used for "Save as PDF").
export function toHtml(rec) {
  const parts = [`<h1>${escHtml(rec.title)}</h1>`, `<div class="meta">${escHtml(metaLine(rec))}</div>`];
  if (hasSummary(rec)) {
    if (rec.summary.text) parts.push('<h2>Summary</h2>', `<p>${escHtml(rec.summary.text)}</p>`);
    if ((rec.summary.points || []).length) parts.push('<h2>Key points</h2><ul>', ...rec.summary.points.map((p) => `<li>${escHtml(p)}</li>`), '</ul>');
  }
  if (rec.bookmarks && rec.bookmarks.length) parts.push('<h2>Bookmarks</h2><ul>', ...rec.bookmarks.map((b) => `<li><b>${clock(b.t)}</b> Bookmark</li>`), '</ul>');
  parts.push('<h2>Transcript</h2>');
  for (const p of paragraphs(rec)) parts.push(`<div class="turn"><span class="time">${clock(p.start)}</span><p>${escHtml(p.text)}</p></div>`);
  parts.push('<div class="foot">Made with AudioFlow</div>');
  return parts.join('\n');
}

// The same content as Word document pieces (see docx.js).
export function toDocxBlocks(rec) {
  const b = [{ type: 'title', text: rec.title }, { type: 'meta', text: metaLine(rec) }];
  if (hasSummary(rec)) {
    if (rec.summary.text) b.push({ type: 'heading', text: 'Summary' }, ...rec.summary.text.split('\n').map((t) => ({ type: 'p', text: t })));
    if ((rec.summary.points || []).length) b.push({ type: 'heading', text: 'Key points' }, ...rec.summary.points.map((t) => ({ type: 'bullet', text: t })));
  }
  if (rec.bookmarks && rec.bookmarks.length) b.push({ type: 'heading', text: 'Bookmarks' }, ...rec.bookmarks.map((x) => ({ type: 'bullet', time: clock(x.t), text: 'Bookmark' })));
  b.push({ type: 'heading', text: 'Transcript' });
  for (const p of paragraphs(rec)) b.push({ type: 'time', time: clock(p.start) }, { type: 'p', text: p.text });
  return b;
}
