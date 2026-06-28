'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  hashText,
  markdownBlocks,
  renderMarkdownWithBlocks,
  isTimelineCurrent,
  validateCues,
} = require('../services/audio-timeline');

describe('段落音频时间轴', () => {
  it('段落 ID 由内容生成，前方插入段落不会改变原 ID', () => {
    const before = markdownBlocks('第一段。\n\n第二段。');
    const after = markdownBlocks('新增段落。\n\n第一段。\n\n第二段。');
    assert.equal(before[0].blockId, after[1].blockId);
    assert.equal(before[1].blockId, after[2].blockId);
  });

  it('渲染后的段落带稳定 data-audio-block', () => {
    const rendered = renderMarkdownWithBlocks('第一段 **重点**。\n\n第二段。');
    assert.equal(rendered.blocks.length, 2);
    assert.match(rendered.html, new RegExp(`data-audio-block="${rendered.blocks[0].blockId}"`));
  });

  it('只接受覆盖全部段落的有序时间轴', () => {
    const blocks = markdownBlocks('第一段。\n\n第二段。');
    const cues = validateCues([
      { blockId: blocks[0].blockId, start: 0, end: 3.25 },
      { blockId: blocks[1].blockId, start: 3.25, end: 8 },
    ], blocks);
    assert.equal(cues.length, 2);
    assert.throws(() => validateCues(cues.slice(0, 1), blocks), /全部段落/);
  });

  it('正文或音频改变时时间轴自动过期', () => {
    const markdown = '第一段。';
    const timeline = { sourceTextHash: hashText(markdown), audioUrl: '/audio/zh.mp3', cues: [] };
    assert.equal(isTimelineCurrent(timeline, markdown, '/audio/zh.mp3'), true);
    assert.equal(isTimelineCurrent(timeline, '修改后的段落。', '/audio/zh.mp3'), false);
    assert.equal(isTimelineCurrent(timeline, markdown, '/audio/new.mp3'), false);
  });
});
