'use strict';

const crypto = require('crypto');
const { marked } = require('marked');
const { sanitizeChapterHtml } = require('./markdown');

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function hashText(value) {
  return crypto.createHash('sha256').update(normalizeText(value)).digest('hex');
}

function markdownBlocks(markdown) {
  const tokens = marked.lexer(String(markdown || ''));
  const paragraphs = [];

  function visit(items) {
    for (const token of items || []) {
      if (token.type === 'paragraph') paragraphs.push(token);
      if (Array.isArray(token.tokens) && token.type !== 'paragraph') visit(token.tokens);
      if (Array.isArray(token.items)) {
        token.items.forEach((item) => visit(item.tokens));
      }
    }
  }
  visit(tokens);

  const seen = new Map();
  return paragraphs.map((token, index) => {
    const source = normalizeText(token.text || token.raw);
    const base = hashText(source).slice(0, 12);
    const occurrence = (seen.get(base) || 0) + 1;
    seen.set(base, occurrence);
    return {
      blockId: occurrence === 1 ? base : `${base}-${occurrence}`,
      index,
      text: source,
    };
  });
}

function renderMarkdownWithBlocks(markdown) {
  const blocks = markdownBlocks(markdown);
  let index = 0;
  const renderer = new marked.Renderer();
  renderer.paragraph = function paragraph(html) {
    const block = blocks[index++];
    if (!block) return `<p>${html}</p>\n`;
    return `<p data-audio-block="${block.blockId}">${html}</p>\n`;
  };
  const rawHtml = marked.parse(String(markdown || ''), { renderer });
  const allowedAudioBlockIds = new Set(blocks.map((block) => block.blockId));
  const html = sanitizeChapterHtml(rawHtml, { allowAudioBlock: true, allowedAudioBlockIds });
  return { html, blocks };
}

function timelineForChapter(chapter, lang) {
  return chapter && chapter.variants && chapter.variants.audioCues
    ? chapter.variants.audioCues[lang] || null
    : null;
}

function isTimelineCurrent(timeline, markdown, audioUrl) {
  return !!(
    timeline
    && timeline.sourceTextHash === hashText(markdown)
    && timeline.audioUrl === audioUrl
    && Array.isArray(timeline.cues)
  );
}

function validateCues(rawCues, blocks) {
  if (!Array.isArray(rawCues)) throw new Error('时间轴格式错误');
  if (rawCues.length !== blocks.length) throw new Error('时间轴必须覆盖全部段落');
  const expected = new Set(blocks.map((block) => block.blockId));
  const seen = new Set();
  let previousStart = -1;
  return rawCues.map((cue) => {
    const blockId = String(cue.blockId || '');
    const start = Number(cue.start);
    const end = Number(cue.end);
    if (!expected.has(blockId) || seen.has(blockId)) throw new Error('时间轴段落与当前正文不匹配');
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      throw new Error('每段的结束时间必须大于开始时间');
    }
    if (start < previousStart) throw new Error('段落开始时间必须按顺序递增');
    seen.add(blockId);
    previousStart = start;
    return {
      blockId,
      start: Math.round(start * 1000) / 1000,
      end: Math.round(end * 1000) / 1000,
    };
  });
}

module.exports = {
  hashText,
  markdownBlocks,
  renderMarkdownWithBlocks,
  timelineForChapter,
  isTimelineCurrent,
  validateCues,
};
