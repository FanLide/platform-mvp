// scripts/lib/parser-md.mjs
// Markdown parsing utilities for per-language chapter sources.
//
// Model:
//   manifest.chapters.sources = { zh: {dir, filePattern, h1Regex}, ja: {...}, en: {...} }
//   Each language is a folder of per-chapter .md files. Filename is for matching only;
//   chapter index + title come from the H1 line inside the file (filename numbering
//   is often misaligned across the corpus).

import { readFile, readdir } from 'node:fs/promises';
import { join, basename } from 'node:path';

// Convert Chinese chapter number to int. Supports 1..99 (covers any practical chapter range).
// Examples: 一→1, 十→10, 十二→12, 二十→20, 二十三→23.
export function chineseToInt(s) {
  if (!s) return NaN;
  const digit = { 零:0, 一:1, 二:2, 三:3, 四:4, 五:5, 六:6, 七:7, 八:8, 九:9 };
  if (s in digit) return digit[s];
  if (s === '十') return 10;
  if (s.length === 2 && s[0] === '十') return 10 + digit[s[1]];
  if (s.length === 2 && s[1] === '十') return digit[s[0]] * 10;
  if (s.length === 3 && s[1] === '十') return digit[s[0]] * 10 + digit[s[2]];
  return NaN;
}

// Parse a captured chapter number string: ASCII digits OR Chinese numerals.
export function parseChapterIndex(raw) {
  if (raw === undefined || raw === '') return 0;
  if (/^\d+$/.test(raw)) return parseInt(raw, 10);
  return chineseToInt(raw);
}

// Parse a single chapter file. Returns [{ index, title, body }] (array — some files
// contain multiple chapter headings, e.g. `14-序章-第1章-…md` has both 序章 and 第一章).
//
// Scans markdown heading lines in the file. Each match becomes a chapter. The body of each
// chapter is the content between this heading and the next matched heading (or end of file). Headings that
// don't match the chapter regex (e.g. `# 《本能寺、化学で覆す》第一卷　七日`) are
// treated as work-title metadata and ignored.
//
// Throws if no H1 matches the chapter regex at all.
export async function parseChapterFile(filePath, h1Regex) {
  const content = await readFile(filePath, 'utf-8');
  const re = new RegExp(h1Regex);

  const lines = content.split('\n');
  const matches = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith('#')) continue;
    const m = line.match(re);
    if (m) matches.push({ line, lineIndex: i, text: m });
  }
  if (matches.length === 0) {
    throw new Error(`No H1 match in ${filePath} (regex: ${h1Regex})`);
  }

  const chapters = [];
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const next = matches[i + 1];
    const bodyEnd = next ? next.lineIndex : lines.length;
    const body = lines.slice(cur.lineIndex + 1, bodyEnd).join('\n').replace(/^\s*\n/, '').trim();

    const rawIndex = cur.text[1];
    const title = (cur.text[2] || '').trim();
    const index = parseChapterIndex(rawIndex);
    if (Number.isNaN(index)) {
      throw new Error(`Invalid chapter index in ${filePath}: "${cur.line}"`);
    }
    chapters.push({ file: basename(filePath), index, title, body });
  }
  return chapters;
}

// Parse all chapter files in a directory matching the given pattern.
// Returns { chapters: [{ file, index, title, body }], errors: [string] }.
// One file can produce multiple chapters (e.g. 14-序章-第1章-…md → 序章 + 第一章).
// Detects duplicate index WITHIN a single language (later occurrence is dropped, first wins;
// error is reported so the manifest author can fix the source).
export async function parseChapterDir(dir, filePattern, h1Regex) {
  const fileRe = new RegExp(filePattern);
  const entries = await readdir(dir, { withFileTypes: true });
  const matched = entries.filter((e) => e.isFile() && fileRe.test(e.name));
  const chapters = [];
  const errors = [];
  const seenIndex = new Map();

  for (const e of matched) {
    try {
      const fileChapters = await parseChapterFile(join(dir, e.name), h1Regex);
      for (const ch of fileChapters) {
        if (seenIndex.has(ch.index)) {
          errors.push(
            `Duplicate index ${ch.index} in ${dir}: ` +
              `first seen in ${seenIndex.get(ch.index)}, again in ${e.name}. ` +
              `First wins; ${e.name}'s #${ch.index} is dropped.`
          );
          continue;
        }
        seenIndex.set(ch.index, e.name);
        chapters.push(ch);
      }
    } catch (err) {
      errors.push(err.message);
    }
  }

  return { chapters, errors };
}

// Merge per-language chapter lists into a single sorted list keyed by index.
// sources: { zh: [ch, ...], ja: [ch, ...], en: [ch, ...] }
// Returns: [{ index, title, texts: { zh?, ja?, en? } }]
//   - title comes from any available source (priority: primaryLang > first available)
//   - texts[lang] = body from that language's source (only if file exists for this index)
export function mergeByIndex(sources, primaryLang) {
  const byIndex = new Map();

  for (const [lang, list] of Object.entries(sources)) {
    for (const ch of list || []) {
      let entry = byIndex.get(ch.index);
      if (!entry) {
        entry = { index: ch.index, title: '', texts: {} };
        byIndex.set(ch.index, entry);
      }
      if (ch.title && (lang === primaryLang || !entry.title)) {
        entry.title = ch.title;
      }
      entry.texts[lang] = ch.body;
    }
  }

  const merged = [...byIndex.values()];
  merged.sort((a, b) => a.index - b.index);
  return merged;
}

// Validate merged chapter list:
//   - indices contiguous from firstIndex..firstIndex+N-1, no duplicates
//   - first index defaults to 0 (序章), but manifests may set chapters.firstIndex=1
//     for stories without a prologue.
//   - primaryLang must have non-empty body for EVERY chapter
export function validateChapters(merged, primaryLang, firstIndex = 0) {
  const errors = [];
  const seen = new Set();
  for (const c of merged) {
    if (seen.has(c.index)) errors.push(`Duplicate chapter index: ${c.index}`);
    seen.add(c.index);
  }
  for (let i = 0; i < merged.length; i++) {
    const expected = firstIndex + i;
    if (merged[i].index !== expected) {
      errors.push(`Index gap: expected ${expected}, got ${merged[i].index}`);
    }
  }
  if (merged.length === 0) {
    errors.push('No chapters found');
    return errors;
  }
  if (merged[0].index !== firstIndex) {
    errors.push(`First chapter must be index ${firstIndex}, got ${merged[0].index}`);
  }
  for (const c of merged) {
    const body = c.texts[primaryLang];
    if (!body || body.trim().length === 0) {
      errors.push(`Chapter #${c.index} "${c.title}" has no ${primaryLang} body`);
    }
  }
  return errors;
}

// Project merged chapters to a subset of languages. langMode is "zh" | "ja" | "en" | "all".
// For non-primary languages with empty body, still keeps the key (empty string) so the
// schema stays consistent; server.js:138 accepts empty text_<lang>.
export function projectTexts(merged, langMode) {
  if (langMode === 'all') return merged;
  return merged.map((c) => ({
    ...c,
    texts: { [langMode]: c.texts[langMode] || '' },
  }));
}
