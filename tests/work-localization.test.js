'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { localizedMap, resolveWorkTitle, resolveWorkSynopsis } = require('../services/content');

describe('作品多语言元数据', () => {
  const work = {
    lang: 'ja',
    title: '旧标题',
    synopsis: '旧简介',
    titleTexts: { zh: '中文标题', ja: '日本語タイトル', en: 'English title' },
    synopsisTexts: { zh: '中文简介', ja: '日本語の紹介', en: 'English synopsis' },
  };

  it('按网站界面语言读取标题和简介', () => {
    assert.equal(resolveWorkTitle(work, 'zh'), '中文标题');
    assert.equal(resolveWorkTitle(work, 'ja'), '日本語タイトル');
    assert.equal(resolveWorkTitle(work, 'en'), 'English title');
    assert.equal(resolveWorkSynopsis(work, 'en'), 'English synopsis');
  });

  it('缺少所选语言时回退到已有翻译，并兼容旧作品', () => {
    const partial = { titleTexts: { zh: '', ja: '日本語のみ', en: '' } };
    assert.equal(resolveWorkTitle(partial, 'en'), '日本語のみ');

    const legacy = { lang: 'ja', title: '従来タイトル' };
    assert.equal(localizedMap(legacy, 'title').ja, '従来タイトル');
    assert.equal(resolveWorkTitle(legacy, 'zh'), '従来タイトル');
  });
});
