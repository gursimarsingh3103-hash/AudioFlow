// Turns a transcript into formats people can share: plain text, Markdown, subtitles (SRT),
// a printable page (used for PDF) and a Word document (.docx).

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

const hasSummary = (rec) => !!(rec.summary && (rec.summary.text || (rec.summary.points || []).length));

function toText(rec) {
  const lines = [`${rec.title}`, `Recorded: ${new Date(rec.createdAt).toLocaleString()}`];
  if (rec.course) lines.push(`Course: ${rec.course}`);
  lines.push('');
  if (hasSummary(rec)) {
    lines.push('Summary:', rec.summary.text || '', '');
    if (rec.summary.points && rec.summary.points.length) lines.push('Key points:', ...rec.summary.points.map((p) => `  - ${p}`), '');
    lines.push('Transcript:', '');
  }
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
  const lines = [`# ${rec.title}`, '', `_Recorded ${new Date(rec.createdAt).toLocaleString()}${rec.course ? ` · ${rec.course}` : ''}_`, ''];
  if (hasSummary(rec)) {
    lines.push('## Summary', '', rec.summary.text || '', '');
    if (rec.summary.points && rec.summary.points.length) lines.push('## Key points', '', ...rec.summary.points.map((p) => `- ${p}`), '');
  }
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

const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const SPEAKER_COLOURS = ['#2563eb', '#db2777', '#059669', '#d97706', '#7c3aed', '#0891b2', '#dc2626', '#4d7c0f'];
const colourOf = (n) => SPEAKER_COLOURS[(Math.max(1, n) - 1) % SPEAKER_COLOURS.length];

// A clean, printable page. The app turns it into a PDF.
function toHtml(rec) {
  const meta = [new Date(rec.createdAt).toLocaleString(), rec.duration ? clock(rec.duration) : '', rec.course || ''].filter(Boolean).join(' · ');
  const parts = [];
  if (hasSummary(rec)) {
    parts.push('<h2>Summary</h2>', `<p>${escHtml(rec.summary.text)}</p>`);
    if ((rec.summary.points || []).length) parts.push('<h2>Key points</h2><ul>', ...rec.summary.points.map((p) => `<li>${escHtml(p)}</li>`), '</ul>');
  }
  if (rec.bookmarks && rec.bookmarks.length) {
    parts.push('<h2>Bookmarks</h2><ul>', ...rec.bookmarks.map((b) => `<li><b>${clock(b.t)}</b> ${escHtml(b.label || 'Bookmark')}</li>`), '</ul>');
  }
  if (rec.notes) parts.push('<h2>My notes</h2>', `<p class="pre">${escHtml(rec.notes)}</p>`);
  if (rec.aiNotes) parts.push('<h2>AI study notes</h2>', `<p class="pre">${escHtml(rec.aiNotes)}</p>`);
  parts.push('<h2>Transcript</h2>');
  for (const t of turns(rec)) {
    const who = speakerName(rec, t.speaker);
    parts.push(`<div class="turn"><div class="who">${who ? `<b style="color:${colourOf(t.speaker)}">${escHtml(who)}</b> ` : ''}<span class="time">${clock(t.start)}</span></div><p>${escHtml(t.text)}</p></div>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escHtml(rec.title)}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  body { font: 11pt/1.5 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #1f2937; margin: 0; }
  h1 { font-size: 20pt; margin: 0 0 4px; }
  .meta { color: #6b7280; margin-bottom: 18px; }
  h2 { font-size: 13pt; margin: 22px 0 8px; border-bottom: 1px solid #e5e7eb; padding-bottom: 4px; }
  ul { margin: 0; padding-left: 20px; }
  li { margin: 3px 0; }
  .turn { margin: 0 0 10px; break-inside: avoid; }
  .who { font-size: 10pt; }
  .time { color: #9ca3af; }
  .turn p { margin: 2px 0 0; }
  .pre { white-space: pre-wrap; }
  .foot { color: #9ca3af; font-size: 9pt; margin-top: 24px; }
</style></head><body>
<h1>${escHtml(rec.title)}</h1><div class="meta">${escHtml(meta)}</div>
${parts.join('\n')}
<div class="foot">Made with AudioFlow</div>
</body></html>`;
}

// A Word document (.docx), built with the free "docx" library.
async function toDocx(rec) {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel } = require('docx');
  const kids = [];
  kids.push(new Paragraph({ text: rec.title, heading: HeadingLevel.TITLE }));
  const meta = [new Date(rec.createdAt).toLocaleString(), rec.duration ? clock(rec.duration) : '', rec.course || ''].filter(Boolean).join(' · ');
  kids.push(new Paragraph({ children: [new TextRun({ text: meta, color: '6B7280' })] }));
  const heading = (text) => kids.push(new Paragraph({ text, heading: HeadingLevel.HEADING_1, spacing: { before: 300, after: 120 } }));
  const bullets = (items) => items.forEach((t) => kids.push(new Paragraph({ children: t, bullet: { level: 0 } })));
  const plain = (text) => String(text).split('\n').forEach((l) => kids.push(new Paragraph({ text: l })));
  if (hasSummary(rec)) {
    heading('Summary');
    plain(rec.summary.text || '');
    if ((rec.summary.points || []).length) {
      heading('Key points');
      bullets(rec.summary.points.map((p) => [new TextRun(p)]));
    }
  }
  if (rec.bookmarks && rec.bookmarks.length) {
    heading('Bookmarks');
    bullets(rec.bookmarks.map((b) => [new TextRun({ text: clock(b.t) + '  ', bold: true }), new TextRun(b.label || 'Bookmark')]));
  }
  if (rec.notes) {
    heading('My notes');
    plain(rec.notes);
  }
  if (rec.aiNotes) {
    heading('AI study notes');
    plain(rec.aiNotes);
  }
  heading('Transcript');
  for (const t of turns(rec)) {
    const who = speakerName(rec, t.speaker);
    const head = [];
    if (who) head.push(new TextRun({ text: who + '  ', bold: true, color: colourOf(t.speaker).slice(1) }));
    head.push(new TextRun({ text: clock(t.start), color: '9CA3AF' }));
    kids.push(new Paragraph({ children: head, spacing: { before: 160 }, keepNext: true }));
    kids.push(new Paragraph({ text: t.text }));
  }
  const doc = new Document({
    creator: 'AudioFlow',
    title: rec.title,
    styles: { default: { document: { run: { font: 'Calibri', size: 22 } } } },
    sections: [{ children: kids }],
  });
  return Packer.toBuffer(doc);
}

module.exports = { clock, turns, speakerName, toText, toMarkdown, toSrt, toHtml, toDocx };
