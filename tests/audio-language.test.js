'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  audioMapForChapter,
  availableAudioLangs,
  resolveChapterAudio,
} = require('../services/content');

describe('章节多语音频', () => {
  it('按请求语言选择对应音频', () => {
    const chapter = {
      variants: {
        audioUrls: {
          zh: 'https://media.example.com/chapter-zh.mp3',
          ja: 'https://media.example.com/chapter-ja.mp3',
          en: '',
        },
      },
    };

    assert.deepEqual(availableAudioLangs(chapter), ['zh', 'ja']);
    assert.equal(resolveChapterAudio(chapter, 'zh', 'ja').url, chapter.variants.audioUrls.ja);
    assert.equal(resolveChapterAudio(chapter, 'en').selectedLang, 'zh');
  });

  it('兼容旧 audioUrl 并按正文语言归类', () => {
    const chapter = {
      variants: {
        texts: { zh: '', ja: '日本語本文', en: '' },
        audioUrl: 'https://media.example.com/legacy.mp3',
      },
    };

    assert.equal(audioMapForChapter(chapter).ja, chapter.variants.audioUrl);
    assert.equal(resolveChapterAudio(chapter, 'ja').url, chapter.variants.audioUrl);
  });
});
