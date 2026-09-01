// WebVTT parsing + sentence grouping for SVT Play subtitle files.
// Loaded as a plain script (no modules in MV3 content scripts), exposes window.SvtVtt.

(() => {
  'use strict';

  const CUE_TIMING = /(\d{1,2}:)?(\d{1,2}):(\d{2}[.,]\d{1,3})\s*-->\s*(\d{1,2}:)?(\d{1,2}):(\d{2}[.,]\d{1,3})/;

  function toSeconds(h, m, s) {
    return (Number(h ? h.slice(0, -1) : 0) * 3600) + (Number(m) * 60) + Number(String(s).replace(',', '.'));
  }

  // SVT ships caption-sdh files: cue payloads may carry <i>/<c> markup and
  // positioning settings on the timing line. We keep only the plain text.
  function stripMarkup(line) {
    return line.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  }

  function parse(text) {
    const cues = [];
    const blocks = text.replace(/\r\n?/g, '\n').split(/\n{2,}/);

    for (const block of blocks) {
      const lines = block.split('\n');
      const idx = lines.findIndex((l) => l.includes('-->'));
      if (idx === -1) continue;

      const m = lines[idx].match(CUE_TIMING);
      if (!m) continue;

      const payload = lines.slice(idx + 1).map(stripMarkup).filter(Boolean);
      if (!payload.length) continue;

      cues.push({
        start: toSeconds(m[1], m[2], m[3]),
        end: toSeconds(m[4], m[5], m[6]),
        // A cue's own line breaks are cosmetic (SVT wraps at ~35 chars),
        // so join them back into one string before translating.
        text: payload.join(' '),
      });
    }

    cues.sort((a, b) => a.start - b.start);
    return cues;
  }

  const ENDS_SENTENCE = /[.!?…:]["'»)\]]?$/;
  const MAX_GROUP_CHARS = 220;
  const MAX_GAP_SECONDS = 2.5;
  // A merged group holds one English line on screen for its whole span, so cap
  // the span even when the Swedish never reaches sentence-final punctuation.
  // Tuned against real Rapport tracks: 14s keeps ~96% of the merging benefit of
  // an uncapped run (1.56x vs 1.63x) and 83% complete sentences, with no line
  // held longer than 14s. Raising it to 16s buys 2% more sentences but lets 7
  // lines per episode sit past 15s; lowering it to 8s drops merging to 1.16x.
  const MAX_GROUP_SECONDS = 14;

  // Swedish subtitles split one sentence across several cues. Translating cue
  // by cue produces fragments, so merge cues that continue a sentence and
  // translate the whole thing. Two things must NOT be merged:
  //   - time-overlapping cues (simultaneous speakers, positioned separately)
  //   - a cue starting with "-" (SDH speaker change)
  function group(cues) {
    const groups = [];
    let current = null;

    for (const cue of cues) {
      const overlapsCurrent = current && cue.start < current.end - 0.05;
      const isNewSpeaker = /^[-–—]/.test(cue.text);
      const continues =
        current &&
        !overlapsCurrent &&
        !isNewSpeaker &&
        !ENDS_SENTENCE.test(current.text) &&
        cue.start - current.end < MAX_GAP_SECONDS &&
        cue.end - current.start < MAX_GROUP_SECONDS &&
        current.text.length + cue.text.length < MAX_GROUP_CHARS;

      if (continues) {
        current.end = Math.max(current.end, cue.end);
        current.text += ' ' + cue.text;
      } else {
        current = { start: cue.start, end: cue.end, text: cue.text, en: null };
        groups.push(current);
      }
    }

    return groups;
  }

  // Groups are sorted by start time and rarely overlap after grouping, but a
  // linear scan from a remembered cursor keeps seeking cheap either way.
  function findAt(groups, time, hint) {
    if (!groups.length) return -1;
    let i = Math.min(Math.max(hint | 0, 0), groups.length - 1);
    if (groups[i].start > time) i = 0;
    let best = -1;
    for (; i < groups.length; i++) {
      if (groups[i].start > time) break;
      if (time < groups[i].end) best = i; // later start wins on overlap
    }
    return best;
  }

  // First group that has not finished by `time` — the translation front line.
  function indexAtOrAfter(groups, time) {
    for (let i = 0; i < groups.length; i++) if (groups[i].end > time) return i;
    return 0;
  }

  // Pick the next indices to translate: forward from the playhead, then wrap
  // around for whatever is still missing behind it. Translating strictly
  // front-to-back would leave a viewer who seeks into the middle of a
  // programme waiting on the half they already skipped.
  function nextBatch(groups, pending, start, size) {
    const batch = [];
    for (let i = start; i < groups.length && batch.length < size; i++) {
      if (pending.has(i)) batch.push(i);
    }
    for (let i = 0; i < start && batch.length < size; i++) {
      if (pending.has(i)) batch.push(i);
    }
    return batch;
  }

  // A word is a run of letters, optionally carrying interior hyphens or
  // apostrophes (e-post, Annas, dan's). It must both start and end on a letter,
  // so a trailing dash in "Han -" stays punctuation rather than joining the word.
  const WORD = /[\p{L}\p{M}](?:[\p{L}\p{M}'’-]*[\p{L}\p{M}])?/gu;

  // Split a cue into words and the punctuation and spacing between them, so the
  // words can be made individually hoverable. Concatenating every token's text
  // reproduces the input exactly; the rendered line must not shift by so much
  // as a space.
  function tokenize(text) {
    const tokens = [];
    let last = 0;

    for (const match of text.matchAll(WORD)) {
      if (match.index > last) {
        tokens.push({ text: text.slice(last, match.index), word: false });
      }
      tokens.push({ text: match[0], word: true });
      last = match.index + match[0].length;
    }

    if (last < text.length) tokens.push({ text: text.slice(last), word: false });
    return tokens;
  }

  window.SvtVtt = { parse, group, findAt, indexAtOrAfter, nextBatch, tokenize };
})();
