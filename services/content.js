'use strict';

// 内容服务层（改造阶段 1）
//
// 这是「读侧领域逻辑」的单一来源：作品 / 章节 / 访问控制 / 评分 / 续播 / 频道查询。
// 这些函数不依赖 Express 的 req/res，是纯数据函数，便于：
//   - 现有 server.js 路由直接调用；
//   - 未来 Astro 页面同进程 import（见改造文档决策 1）。
//
// 行为与原 server.js 内联 helper 完全一致；阶段 1 不改变任何对外表现。

const db = require('../lib/db');

const CONTENT_LANGS = ['zh', 'ja', 'en'];
const CONTENT_LANG_LABELS = { zh: '中文', ja: '日本語', en: 'English' };

function localizedMap(entity, field) {
  const map = { zh: '', ja: '', en: '' };
  if (!entity) return map;
  const texts = entity[field + 'Texts'];
  if (texts && typeof texts === 'object') {
    CONTENT_LANGS.forEach((lang) => { map[lang] = texts[lang] || ''; });
  }
  if (!CONTENT_LANGS.some((lang) => map[lang]) && entity[field]) {
    const lang = CONTENT_LANGS.includes(entity.lang) ? entity.lang : 'ja';
    map[lang] = entity[field];
  }
  return map;
}

function pickLocalized(map, preferredLang, fallbackValue) {
  const preferred = CONTENT_LANGS.includes(preferredLang) ? preferredLang : 'zh';
  return map[preferred] || map.zh || map.ja || map.en || fallbackValue || '';
}

function resolveWorkTitle(work, preferredLang) {
  return pickLocalized(localizedMap(work, 'title'), preferredLang, work && work.title);
}

function resolveWorkSynopsis(work, preferredLang) {
  return pickLocalized(localizedMap(work, 'synopsis'), preferredLang, work && work.synopsis);
}

// ---------- 作品 / 章节基础查询 ----------

function works() {
  return db.read().works;
}

/** 对公众可见的作品（连载中 / 已完结） */
function publicWorks() {
  return works().filter((w) => ['serializing', 'completed'].includes(w.status));
}

function isPublicWork(work) {
  return !!(work && ['serializing', 'completed'].includes(work.status));
}

function isPublicChapter(chapter) {
  return !!(chapter && !chapter.hidden);
}

function findWork(slugOrId) {
  const d = db.read();
  return d.works.find((w) => w.slug === slugOrId || w.id === slugOrId);
}

function chaptersOf(workId) {
  return db.read().chapters
    .filter((c) => c.workId === workId && isPublicChapter(c))
    .sort((a, b) => a.index - b.index);
}

function allChaptersOf(workId) {
  return db.read().chapters
    .filter((c) => c.workId === workId)
    .sort((a, b) => a.index - b.index);
}

function findChapter(id) {
  return db.read().chapters.find((c) => c.id === id) || null;
}

/** 某用户在某章节的已存进度：{ text, audio, video } 的 position（无则 0） */
function getProgress(userId, chapterId) {
  const out = { text: 0, audio: 0, video: 0 };
  if (!userId) return out;
  db.read().progress
    .filter((p) => p.userId === userId && p.chapterId === chapterId)
    .forEach((p) => { if (p.variant in out) out[p.variant] = p.position || 0; });
  return out;
}

// ---------- 章节/作品的音视频判定（沿用原有语义） ----------

// 注意：chapterHasAudioBook 的历史语义是「可作为有声书条目」= 有正文或音频，
// 并非「含音频」。精确的「含音频」请用 work.hasAudio（normalize/迁移脚本写入）。
function chapterHasAudioBook(c) {
  return !!(c && c.variants && (availableTextLangs(c).length || availableAudioLangs(c).length));
}
function chapterHasShortVideo(c) {
  return !!(c && c.variants && c.variants.videoUrl);
}
function workHasAudioBook(workId) {
  return chaptersOf(workId).some(chapterHasAudioBook);
}
function workHasShortVideo(workId) {
  return chaptersOf(workId).some(chapterHasShortVideo);
}

function shortVideoItems() {
  const d = db.read();
  return d.chapters
    .filter((ch) => isPublicChapter(ch) && chapterHasShortVideo(ch))
    .map((ch) => ({ ch, work: d.works.find((w) => w.id === ch.workId) }))
    .filter((x) => isPublicWork(x.work))
    .sort((a, b) => (b.ch.updatedAt || b.ch.createdAt || 0) - (a.ch.updatedAt || a.ch.createdAt || 0));
}

// ---------- 续播 / 评分 ----------

/** 找最近阅读过的章节（用于"继续看"） */
function getResumeChapter(workId, userId) {
  const d = db.read();
  const chapterIds = new Set(d.chapters.filter((c) => c.workId === workId && isPublicChapter(c)).map((c) => c.id));
  const userProgress = d.progress.filter((p) => p.userId === userId && chapterIds.has(p.chapterId));
  if (!userProgress.length) return null;
  const latest = userProgress.reduce((best, p) => (p.updatedAt > best.updatedAt ? p : best));
  return d.chapters.find((c) => c.id === latest.chapterId) || null;
}

/** 用户书架：返回 [{ work, resume }]（resume 为最近阅读章节，可能为 null） */
function libraryItems(userId) {
  const d = db.read();
  return d.library
    .filter((l) => l.userId === userId)
    .map((l) => {
      const work = d.works.find((w) => w.id === l.workId);
      if (!isPublicWork(work)) return null;
      return { work, resume: getResumeChapter(work.id, userId) };
    })
    .filter(Boolean);
}

/** 某作品是否在用户书架 */
function inLibrary(userId, workId) {
  if (!userId) return false;
  return db.read().library.some((l) => l.userId === userId && l.workId === workId);
}

/** 阅读历史：每章节取最新一条，最多 40 条 [{ work, ch, variant, position, updatedAt }] */
function readingHistory(userId) {
  const d = db.read();
  const sorted = d.progress
    .filter((p) => p.userId === userId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const seen = new Set();
  return sorted
    .filter((p) => (seen.has(p.chapterId) ? false : (seen.add(p.chapterId), true)))
    .slice(0, 40)
    .map((p) => {
      const ch = d.chapters.find((c) => c.id === p.chapterId);
      if (!isPublicChapter(ch)) return null;
      const work = d.works.find((w) => w.id === ch.workId);
      if (!isPublicWork(work)) return null;
      return { work, ch, variant: p.variant, position: p.position, updatedAt: p.updatedAt };
    })
    .filter(Boolean);
}

/** 评分汇总：贝叶斯加权平均（先验权重 5，全站均值 4.0） */
function ratingSummary(workId) {
  const rs = db.read().reviews.filter((r) => r.workId === workId);
  const C = 5, m = 4.0;
  const sum = rs.reduce((s, r) => s + r.rating, 0);
  const weighted = (C * m + sum) / (C + rs.length);
  const avg = rs.length ? sum / rs.length : 0;
  return { count: rs.length, avg: avg.toFixed(1), weighted: weighted.toFixed(2), reviews: rs };
}

// ---------- 访问判定 ----------

/** 返回 {allowed, reason?}；reason 为 'login' | 'verify' | 'paid' */
function canAccess(chapter, user) {
  if (chapter.access === 'FREE') return { allowed: true };
  if (chapter.access === 'LOGIN') {
    if (!user) return { allowed: false, reason: 'login' };
    if (!user.emailVerified) return { allowed: false, reason: 'verify' };
    return { allowed: true };
  }
  if (chapter.access === 'PAID') {
    if (!user) return { allowed: false, reason: 'login' };
    if (!user.emailVerified) return { allowed: false, reason: 'verify' };
    if (user.role === 'admin' || user.member) return { allowed: true };
    return { allowed: false, reason: 'paid' };
  }
  return { allowed: true };
}

// ---------- 频道查询（新增，供小说线 / 视频线使用） ----------
// 基于阶段 0 引入的 work.type / work.hasAudio / work.hasVideo 派生属性。

/** 小说频道：公开的 type==='novel' 作品 */
function novelWorks() {
  return publicWorks().filter((w) => w.type === 'novel');
}

/** 视频频道：公开的 type==='video' 独立视频作品 */
function videoWorks() {
  return publicWorks().filter((w) => w.type === 'video');
}

/** 有声筛选：含音频的小说（精确语义，依据 work.hasAudio） */
function audioNovels() {
  return novelWorks().filter((w) => w.hasAudio === true);
}

function textMapForChapter(c) {
  const texts = { zh: '', ja: '', en: '' };
  if (!c || !c.variants) return texts;
  if (c.variants.texts && typeof c.variants.texts === 'object') {
    CONTENT_LANGS.forEach((lang) => { texts[lang] = c.variants.texts[lang] || ''; });
  }
  if (!CONTENT_LANGS.some((lang) => texts[lang]) && c.variants.text) {
    texts.ja = c.variants.text;
  }
  return texts;
}

function availableTextLangs(c) {
  const texts = textMapForChapter(c);
  return CONTENT_LANGS.filter((lang) => (texts[lang] || '').trim());
}

function resolveChapterText(c, preferredLang, requestedLang) {
  const texts = textMapForChapter(c);
  const available = availableTextLangs(c);
  const requested = CONTENT_LANGS.includes(requestedLang) ? requestedLang : '';
  const preferred = CONTENT_LANGS.includes(preferredLang) ? preferredLang : 'zh';
  let selected = '';
  if (requested && texts[requested]) selected = requested;
  else if (texts[preferred]) selected = preferred;
  else selected = available[0] || '';
  return {
    text: selected ? texts[selected] : '',
    selectedLang: selected,
    requestedLang: requested,
    preferredLang: preferred,
    availableLangs: available,
    fallback: !!selected && selected !== preferred && !requested,
  };
}

function audioMapForChapter(c) {
  const variants = (c && c.variants) || {};
  const urls = { ...(variants.audioUrls || {}) };
  if (variants.audioUrl && !CONTENT_LANGS.some((lang) => urls[lang])) {
    const legacyLang = CONTENT_LANGS.includes(variants.audioLang)
      ? variants.audioLang
      : (availableTextLangs(c)[0] || 'ja');
    urls[legacyLang] = variants.audioUrl;
  }
  CONTENT_LANGS.forEach((lang) => { urls[lang] = urls[lang] || ''; });
  return urls;
}

function availableAudioLangs(c) {
  const urls = audioMapForChapter(c);
  return CONTENT_LANGS.filter((lang) => urls[lang]);
}

function resolveChapterAudio(c, preferredLang, requestedLang) {
  const urls = audioMapForChapter(c);
  const available = availableAudioLangs(c);
  const requested = CONTENT_LANGS.includes(requestedLang) ? requestedLang : '';
  const preferred = CONTENT_LANGS.includes(preferredLang) ? preferredLang : 'zh';
  const selected = (requested && urls[requested] && requested)
    || (urls[preferred] && preferred)
    || available[0]
    || '';
  return {
    url: selected ? urls[selected] : '',
    selectedLang: selected,
    requestedLang: requested,
    preferredLang: preferred,
    availableLangs: available,
    fallback: !!selected && selected !== preferred && !requested,
  };
}

module.exports = {
  works,
  publicWorks,
  isPublicWork,
  isPublicChapter,
  findWork,
  chaptersOf,
  allChaptersOf,
  findChapter,
  getProgress,
  libraryItems,
  inLibrary,
  readingHistory,
  chapterHasAudioBook,
  chapterHasShortVideo,
  workHasAudioBook,
  workHasShortVideo,
  shortVideoItems,
  getResumeChapter,
  ratingSummary,
  canAccess,
  // 频道查询
  novelWorks,
  videoWorks,
  audioNovels,
  CONTENT_LANGS,
  CONTENT_LANG_LABELS,
  localizedMap,
  resolveWorkTitle,
  resolveWorkSynopsis,
  textMapForChapter,
  availableTextLangs,
  resolveChapterText,
  audioMapForChapter,
  availableAudioLangs,
  resolveChapterAudio,
};
