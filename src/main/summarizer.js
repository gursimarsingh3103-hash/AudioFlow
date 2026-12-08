// Free, on-device lecture summaries. A small open AI model (see models.js) runs on this computer
// with node-llama-cpp: no internet once it is downloaded, no account, no API key.
//
// Long lectures don't fit into the model at once, so we work like a student would:
// note the key points of each part, then write the summary from those notes.

const SYSTEM_PROMPT =
  'You are a careful study assistant. You summarise lecture transcripts for students. ' +
  'Only use information that is in the transcript. Do not invent facts. ' +
  'Always write in the same language as the transcript.';

const FORMAT = `Use exactly this format:
SUMMARY:
<3 to 5 sentences>
KEY POINTS:
- <point>
- <point>`;

function finalPrompt(title, body, fromNotes) {
  const what = fromNotes
    ? `Here are notes taken from each part of a lecture${title ? ` called "${title}"` : ''}, in order:\n\n${body}`
    : `Here is the transcript of a lecture${title ? ` called "${title}"` : ''}:\n\n<transcript>\n${body}\n</transcript>`;
  return `${what}\n\nWrite a short summary of the whole lecture (3 to 5 sentences), then the 5 to 10 most important key points, one per line.\n\n${FORMAT}`;
}

function partPrompt(i, n, text) {
  return `Here is part ${i} of ${n} of a lecture transcript:\n\n<transcript>\n${text}\n</transcript>\n\nList the important points made in this part, one per line, each starting with "- ". At most 8 points. Only use what is in the text.`;
}

// Splits text into pieces of at most `maxTokens` (counted by `count`), cutting between sentences.
function chunkText(text, maxTokens, count) {
  const sentences = String(text).match(/[^.!?。！？\n]+[.!?。！？]*\s*|\n+/g) || [];
  const chunks = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && count(cur + s) > maxTokens) {
      chunks.push(cur.trim());
      cur = '';
    }
    // A single enormous "sentence" (no punctuation): cut it by words.
    if (count(s) > maxTokens) {
      for (const w of s.split(/(\s+)/)) {
        if (cur && count(cur + w) > maxTokens) {
          chunks.push(cur.trim());
          cur = '';
        }
        cur += w;
      }
    } else cur += s;
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

const cleanPoint = (l) => l.replace(/^\s*(?:[-*•‣–]|\d+[.)])\s*/, '').replace(/\*\*/g, '').trim();
const isPoint = (l) => /^\s*(?:[-*•‣–]|\d+[.)])\s+\S/.test(l);

// Reads the model's answer: "SUMMARY: ... KEY POINTS: - ...". Copes with small format slips.
function parseSummary(raw) {
  const text = String(raw || '').replace(/\r/g, '').replace(/^#+\s*/gm, '');
  const sm = text.match(/\**\s*summary\s*\**\s*:?\s*\**/i);
  const km = text.match(/\**\s*key\s*points\s*\**\s*:?\s*\**/i);
  let summary;
  let pointsPart;
  if (km) {
    summary = text.slice(sm && sm.index < km.index ? sm.index + sm[0].length : 0, km.index);
    pointsPart = text.slice(km.index + km[0].length);
  } else {
    const lines = text.split('\n');
    summary = lines.filter((l) => !isPoint(l)).join('\n');
    pointsPart = lines.filter(isPoint).join('\n');
    if (sm) summary = summary.replace(sm[0], '');
  }
  const points = pointsPart.split('\n').map(cleanPoint).filter((l) => l.length > 2);
  return { text: summary.replace(/\*\*/g, '').trim(), points: [...new Set(points)].slice(0, 12) };
}

// `ask(prompt)` sends one prompt to the model (with a fresh chat) and returns its answer.
// `count(text)` returns the number of tokens. `onProgress(step, percent)` reports progress.
async function summarize({ text, title = '', ask, count, maxInputTokens = 3000, onProgress = () => {} }) {
  if (!String(text).trim()) throw new Error('There is no transcript text to summarise.');
  const chunks = chunkText(text, maxInputTokens, count);
  if (chunks.length === 1) {
    onProgress('Writing the summary', null);
    return parseSummary(await ask(finalPrompt(title, chunks[0], false)));
  }
  let notes = [];
  for (let i = 0; i < chunks.length; i++) {
    onProgress(`Reading part ${i + 1} of ${chunks.length}`, Math.round((i / (chunks.length + 1)) * 100));
    const answer = await ask(partPrompt(i + 1, chunks.length, chunks[i]));
    const pts = answer.split('\n').filter(isPoint).map(cleanPoint).filter(Boolean);
    notes.push(...(pts.length ? pts : [answer.trim()]));
  }
  // Very long lectures: if the notes themselves are too long, keep the notes evenly spread.
  let joined = notes.map((n) => `- ${n}`).join('\n');
  while (count(joined) > maxInputTokens && notes.length > 10) {
    notes = notes.filter((_, i) => i % 2 === 0);
    joined = notes.map((n) => `- ${n}`).join('\n');
  }
  onProgress('Writing the summary', Math.round((chunks.length / (chunks.length + 1)) * 100));
  return parseSummary(await ask(finalPrompt(title, joined, true)));
}

module.exports = { SYSTEM_PROMPT, chunkText, parseSummary, summarize };
