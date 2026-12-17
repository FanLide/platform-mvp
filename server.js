if (process.env.NODE_ENV !== 'production') require('dotenv').config();
const path = require('path');
const fs = require('fs');
const { createHash, timingSafeEqual } = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const mime = require('mime-types');
const multer = require('multer');
const markdown = require('./services/markdown');
const legalPages = require('./services/legal');

const db = require('./lib/db');
const auth = require('./lib/auth');
const i18n = require('./lib/i18n');
const labels = require('./lib/labels');
const csrf = require('./lib/csrf');
const notify = require('./lib/notify');
const mediaStorage = require('./lib/media-storage');
const mailer = require('./lib/mailer');
const audioTimeline = require('./services/audio-timeline');

const app = express();
const PORT = process.env.PORT || 3000;
const BASE_URL = (process.env.BASE_URL || 'http://localhost:' + PORT).replace(/\/$/, '');
const startedAt = Date.now();
const metrics = {
  requests: 0,
  responses2xx: 0,
  responses3xx: 0,
  responses4xx: 0,
  responses5xx: 0,
  lastErrorAt: null,
  lastErrorMessage: '',
};

// ---------- 基础设置 ----------
if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET) {
  throw new Error('SESSION_SECRET must be set in production');
}
app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' 'unsafe-inline'",
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  });
  next();
});
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(cookieParser());

function decodedRequestPath(req) {
  try { return decodeURIComponent(req.path); } catch (_) { return ''; }
}

const serveStatic = express.static(path.join(__dirname, 'public'));
app.use('/static', (req, res, next) => {
  const pathname = decodedRequestPath(req);
  // 旧的本地上传目录在 public 下，禁止通过 /static 绕过上传响应策略。
  if (!pathname || /^\/uploads(?:\/|$)/i.test(path.posix.normalize(pathname.replace(/\\/g, '/')))) {
    return res.sendStatus(404);
  }
  serveStatic(req, res, next);
});
app.use('/vendor/easymde', express.static(path.join(__dirname, 'node_modules', 'easymde', 'dist')));

app.use((req, res, next) => {
  metrics.requests++;
  res.on('finish', () => {
    const bucket = Math.floor(res.statusCode / 100);
    if (bucket === 2) metrics.responses2xx++;
    else if (bucket === 3) metrics.responses3xx++;
    else if (bucket === 4) metrics.responses4xx++;
    else if (bucket === 5) metrics.responses5xx++;
  });
  next();
});

const UPLOAD_DIR = process.env.DATA_DIR
  ? path.join(process.env.DATA_DIR, 'uploads')
  : path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const RASTER_IMAGE_TYPE = /^image\/(?:apng|avif|bmp|gif|hei[cf]|jpeg|png|tiff|vnd\.microsoft\.icon|webp|x-icon)$/;
const ALLOWED_TYPES = new Map([
  ['cover', 'image'],
  ['avatar', 'image'],
  ['banner', 'image'],
  ['images', 'image'],
  ['heroImage', 'image'],
  ['audio', 'audio'],
  ['video', 'video'],
  ['asset', 'any'],
]);
function mediaKind(contentType) {
  if (RASTER_IMAGE_TYPE.test(contentType)) return 'image';
  return /^(audio|video)\/[a-z0-9][a-z0-9.+-]*$/.exec(contentType)?.[1];
}
function filenameMediaType(filename) {
  return typeof filename === 'string' ? mime.lookup(path.extname(filename)) || '' : '';
}
function isAllowedMedia(kind, filename, contentType) {
  const allowed = ALLOWED_TYPES.get(kind);
  const claimed = typeof contentType === 'string' && mediaKind(contentType.toLowerCase());
  return !!(claimed && (allowed === claimed || allowed === 'any') &&
    claimed === mediaKind(filenameMediaType(filename)));
}

const serveUpload = express.static(UPLOAD_DIR, {
  index: false,
  redirect: false,
  setHeaders(res, filename) {
    res.setHeader('Content-Type', filenameMediaType(filename));
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; frame-ancestors 'none'");
  },
});
app.use('/uploads', (req, res, next) => {
  if (!mediaKind(filenameMediaType(decodedRequestPath(req)))) return res.sendStatus(404);
  serveUpload(req, res, next);
});

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const safe = Date.now().toString(36) + '_' + file.originalname.replace(/[^\w.\-]/g, '_');
    cb(null, safe);
  }
});
const AUDIO_MAX_BYTES = 100 * 1024 * 1024;
const AUDIO_ALLOWED_MIME = new Set(['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a']);
const AUDIO_ALLOWED_EXT = /\.(mp3|m4a)$/i;
function uploadKindForField(fieldname) {
  return /^audio(_(zh|ja|en))?$/.test(fieldname) ? 'audio' : fieldname;
}
function isAllowedAudioFile({ mimetype, originalname, contentType, name }) {
  const type = String(mimetype || contentType || '').toLowerCase();
  const filename = String(originalname || name || '');
  return AUDIO_ALLOWED_MIME.has(type) && AUDIO_ALLOWED_EXT.test(filename);
}
// 上传被拒时给客户端一条固定文案（不回显文件名/路径），细节只留在服务端日志。
function uploadFilterError(clientMessage, detail) {
  const err = new Error(detail || clientMessage);
  err.isUploadError = true;
  err.uploadStatus = 400;
  err.uploadClientMessage = clientMessage;
  return err;
}
function fileFilter(req, file, cb) {
  const kind = uploadKindForField(file.fieldname);
  if (kind === 'audio' && !isAllowedAudioFile(file)) {
    return cb(uploadFilterError('音频仅支持 mp3/m4a 格式。', `音频仅支持 mp3/m4a：${file.originalname || file.mimetype}`));
  }
  if (isAllowedMedia(kind, file.originalname, file.mimetype)) return cb(null, true);
  cb(uploadFilterError('不支持的文件类型。', `不支持的文件类型（${kind}）：${file.mimetype}`));
}
const multerUpload = multer({ storage, fileFilter, limits: { fileSize: 500 * 1024 * 1024 } }); // 500MB
// Multer 抛出的错误（类型被拒 / 超出 limits / multipart 畸形）都是客户端错误：
// 打上标记后由末尾的错误中间件转成 4xx，不再落到 500 兜底处理。
function tagUploadError(middleware) {
  return (req, res, next) => middleware(req, res, (err) => {
    if (!err) return next();
    err.isUploadError = true;
    next(err);
  });
}
const upload = {
  single: (name) => tagUploadError(multerUpload.single(name)),
  fields: (names) => tagUploadError(multerUpload.fields(names)),
};
function cleanupUploadedFiles(req) {
  const files = req.files || {};
  Object.values(files).flat().forEach((file) => {
    if (file && file.path) fs.promises.unlink(file.path).catch(() => {});
  });
}
function validateAudioUploadRequest(req, res, next) {
  const files = req.files || {};
  const audioFiles = [];
  Object.entries(files).forEach(([field, list]) => {
    if (/^audio(_(zh|ja|en))?$/.test(field)) audioFiles.push(...(list || []));
  });
  const directAudioUrls = CONTENT_LANGS
    .map((lang) => String((req.body && req.body[`audioUrl_${lang}`]) || '').trim())
    .filter(Boolean);
  if (req.body && req.body.audioUrl) directAudioUrls.push(String(req.body.audioUrl).trim());
  if (audioFiles.length + directAudioUrls.length > 3) {
    cleanupUploadedFiles(req);
    return res.status(400).send('每个章节最多上传 3 个音频文件（中文、日语、英语各 1 个）。');
  }
  for (const file of audioFiles) {
    if (file.size > AUDIO_MAX_BYTES) {
      cleanupUploadedFiles(req);
      return res.status(400).send('音频文件过大，单个音频不能超过 100MB。');
    }
    if (!isAllowedAudioFile(file)) {
      cleanupUploadedFiles(req);
      return res.status(400).send('音频仅支持 mp3/m4a 格式。');
    }
  }
  for (const url of directAudioUrls) {
    if (!AUDIO_ALLOWED_EXT.test(url.split('?')[0])) {
      cleanupUploadedFiles(req);
      return res.status(400).send('音频仅支持 mp3/m4a 格式。');
    }
  }
  next();
}
async function persistUploadedMedia(req, res, next) {
  try {
    await mediaStorage.persistRequestFiles(req);
    next();
  } catch (err) {
    next(err);
  }
}

app.use(auth.attachUser(db));
app.use(i18n.middleware());
app.use(labels.middleware());
app.use(csrf.middleware());
app.use((req, res, next) => {
  res.locals.baseUrl = BASE_URL;
  res.locals.workTitle = (work) => resolveWorkTitle(work, res.locals.lang);
  res.locals.workSynopsis = (work) => resolveWorkSynopsis(work, res.locals.lang);
  next();
});

// ---------- 登录限流（内存，MVP 用；生产换 Redis） ----------
const _loginAttempts = new Map();
function _isRateLimited(ip, email) {
  const key = ip + ':' + (email || '');
  const e = _loginAttempts.get(key);
  return e && Date.now() < e.resetAt && e.count >= 5;
}
function _recordFail(ip, email) {
  const key = ip + ':' + (email || '');
  const now = Date.now();
  let e = _loginAttempts.get(key);
  if (!e || now >= e.resetAt) e = { count: 0, resetAt: now + 15 * 60 * 1000 };
  e.count++;
  _loginAttempts.set(key, e);
}
function _clearRate(ip, email) { _loginAttempts.delete(ip + ':' + (email || '')); }

// ---------- 内容服务层（读侧领域逻辑，已抽到 services/content.js，阶段 1） ----------
// 解构为同名标识符，原有调用点（含传入模板的引用）无需改动，行为保持一致。
const content = require('./services/content');
const {
  works,
  publicWorks,
  isPublicWork,
  isPublicChapter,
  findWork,
  chaptersOf,
  allChaptersOf,
  chapterHasAudioBook,
  chapterHasShortVideo,
  workHasAudioBook,
  workHasShortVideo,
  shortVideoItems,
  getResumeChapter,
  libraryItems,
  readingHistory,
  ratingSummary,
  canAccess,
  CONTENT_LANGS,
  CONTENT_LANG_LABELS,
  resolveWorkTitle,
  resolveWorkSynopsis,
  textMapForChapter,
  availableTextLangs,
  resolveChapterText,
  audioMapForChapter,
  availableAudioLangs,
  resolveChapterAudio,
} = content;

// ---------- 工具函数 ----------
function nextChapterIndex(workId) {
  const indexes = allChaptersOf(workId)
    .map((c) => Number(c.index))
    .filter((n) => Number.isFinite(n));
  return indexes.length ? Math.max(...indexes) + 1 : 0;
}

function chapterIndexFromBody(value, workId) {
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : nextChapterIndex(workId);
}

function textBodyFromRequest(body, fallbackLang) {
  const texts = {};
  CONTENT_LANGS.forEach((lang) => {
    texts[lang] = (body['text_' + lang] || '').trim();
  });
  const legacy = (body.text || '').trim();
  if (legacy && !CONTENT_LANGS.some((lang) => texts[lang])) {
    const selected = CONTENT_LANGS.includes(body.contentLang) ? body.contentLang : fallbackLang;
    texts[CONTENT_LANGS.includes(selected) ? selected : 'ja'] = legacy;
  }
  return texts;
}

function localizedTextMapFromBody(body, prefix, maxLen) {
  const out = {};
  CONTENT_LANGS.forEach((lang) => {
    out[lang] = String(body[`${prefix}_${lang}`] || '').trim().slice(0, maxLen);
  });
  return out;
}

function workLocalizedFieldsFromBody(body, fallbackLang, existingWork) {
  const hasLocalizedTitles = CONTENT_LANGS.some((lang) => Object.prototype.hasOwnProperty.call(body, `title_${lang}`));
  const hasLocalizedSynopses = CONTENT_LANGS.some((lang) => Object.prototype.hasOwnProperty.call(body, `synopsis_${lang}`));
  const titleTexts = hasLocalizedTitles
    ? localizedTextMapFromBody(body, 'title', 120)
    : Object.fromEntries(CONTENT_LANGS.map((lang) => [lang, String(existingWork?.titleTexts?.[lang] || '').slice(0, 120)]));
  const synopsisTexts = hasLocalizedSynopses
    ? localizedTextMapFromBody(body, 'synopsis', 2000)
    : Object.fromEntries(CONTENT_LANGS.map((lang) => [lang, String(existingWork?.synopsisTexts?.[lang] || '').slice(0, 2000)]));
  const legacyTitle = String(body.title || '').trim();
  const legacySynopsis = String(body.synopsis || '').trim();
  const lang = CONTENT_LANGS.includes(fallbackLang) ? fallbackLang : 'zh';
  if (legacyTitle) titleTexts[lang] = legacyTitle.slice(0, 120);
  if (legacySynopsis) synopsisTexts[lang] = legacySynopsis.slice(0, 2000);
  return { titleTexts, synopsisTexts };
}

function primaryWorkText(texts, preferredLang) {
  return pickLocalizedText(texts, preferredLang);
}

function pickLocalizedText(texts, lang) {
  const map = texts || {};
  return map[lang] || map.zh || map.ja || map.en || '';
}

function heroSlideTexts(images, lang) {
  return (images || []).map((img) => ({
    title: pickLocalizedText(img.titleTexts, lang),
    subtitle: pickLocalizedText(img.subtitleTexts, lang),
  }));
}
function primaryTextFromMap(texts, fallbackLang) {
  const lang = CONTENT_LANGS.includes(fallbackLang) ? fallbackLang : 'ja';
  return texts[lang] || texts.ja || texts.zh || texts.en || '';
}
function hasTextInRequest(body) {
  return !!((body.text || '').trim() || CONTENT_LANGS.some((lang) => (body['text_' + lang] || '').trim()));
}
const AUDIO_UPLOAD_FIELDS = CONTENT_LANGS.map((lang) => ({ name: `audio_${lang}`, maxCount: 1 }));
function hasAudioInRequest(req) {
  const files = req.files || {};
  return CONTENT_LANGS.some((lang) => (files[`audio_${lang}`] || []).length || req.body[`audioUrl_${lang}`]);
}
function audioUrlsFromRequest(req, existing) {
  const files = req.files || {};
  const urls = { ...(existing || {}) };
  CONTENT_LANGS.forEach((lang) => {
    const file = (files[`audio_${lang}`] || [])[0];
    const direct = req.body[`audioUrl_${lang}`] || '';
    if (file) urls[lang] = file.url || mediaStorage.localUrl(file);
    else if (direct) urls[lang] = direct;
    else if (req.body[`clearAudio_${lang}`] === '1') urls[lang] = '';
    else urls[lang] = urls[lang] || '';
  });
  if (!CONTENT_LANGS.some((lang) => urls[lang])) {
    const legacyFile = (files.audio || [])[0];
    const legacyDirect = req.body.audioUrl || '';
    if (legacyFile || legacyDirect) {
      const lang = CONTENT_LANGS.includes(req.body.contentLang) ? req.body.contentLang : 'ja';
      urls[lang] = legacyFile ? (legacyFile.url || mediaStorage.localUrl(legacyFile)) : legacyDirect;
    }
  }
  return urls;
}
function primaryAudioUrl(urls, fallbackLang) {
  const lang = CONTENT_LANGS.includes(fallbackLang) ? fallbackLang : 'ja';
  return urls[lang] || urls.ja || urls.zh || urls.en || '';
}
function addAudioAssetsFromRequest(d, req, title, ownerType, ownerId) {
  const files = req.files || {};
  CONTENT_LANGS.forEach((lang) => {
    const file = (files[`audio_${lang}`] || [])[0];
    const direct = req.body[`audioUrl_${lang}`] || '';
    const label = `${title} ${CONTENT_LANG_LABELS[lang]}音频`;
    if (file) addAsset(d, file, label, ownerType, ownerId);
    else if (direct) addAssetUrl(d, 'audio', direct, label, ownerType, ownerId);
  });
}
function logAudit(d, req, action, targetType, targetId, targetLabel, details) {
  if (!d.auditLogs) d.auditLogs = [];
  d.auditLogs.unshift({
    id: db.id(),
    actorId: req.user && req.user.id,
    actorName: req.user && req.user.name,
    action,
    targetType,
    targetId,
    targetLabel,
    details: details || '',
    createdAt: Date.now()
  });
  d.auditLogs = d.auditLogs.slice(0, 500);
}
function activeAdminCount(d) {
  return (d.users || []).filter((u) => u.role === 'admin' && !u.suspended).length;
}
function userAdminSummary(d, user) {
  const authorApplication = (d.authorApplications || []).find((a) => a.userId === user.id);
  const authoredWorks = (d.works || []).filter((w) => w.authorId === user.id).length;
  return {
    ...user,
    authorApplication,
    authoredWorks,
    authorStatus: user.authorProfile && user.authorProfile.status || 'none',
  };
}
function normalizeHandleInput(value) {
  return String(value || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/\s+/g, '-')         // spaces → hyphens
    .replace(/[^a-z0-9_-]/g, '') // remove remaining invalid chars
    .replace(/^-+|-+$/g, '')     // trim leading/trailing hyphens
    .slice(0, 32);
}
function isValidHandle(handle) {
  // Empty handle is allowed (user just hasn't set one)
  if (!handle) return true;
  return /^[a-z0-9][a-z0-9_-]{1,31}$/.test(handle);
}
function isHandleTaken(d, handle, currentUserId) {
  if (!handle) return false;
  return (d.users || []).some((u) => u.id !== currentUserId && u.profile && u.profile.handle === handle);
}
function workFollowerCount(d, workId) {
  return (d.workFollows || []).filter((f) => f.workId === workId).length;
}
function authorFollowerCount(d, authorId) {
  return (d.authorFollows || []).filter((f) => f.authorId === authorId).length;
}
function workReachedReaderCount(d, workId) {
  const chapterIds = new Set((d.chapters || []).filter((c) => c.workId === workId && !c.hidden).map((c) => c.id));
  return new Set((d.progress || []).filter((p) => chapterIds.has(p.chapterId)).map((p) => p.userId)).size;
}
function resumeChapterFromData(d, workId, userId) {
  const chapterIds = new Set((d.chapters || []).filter((c) => c.workId === workId && !c.hidden).map((c) => c.id));
  const userProgress = (d.progress || []).filter((p) => p.userId === userId && chapterIds.has(p.chapterId));
  if (!userProgress.length) return null;
  const latest = userProgress.reduce((best, p) => ((p.updatedAt || 0) > (best.updatedAt || 0) ? p : best));
  return d.chapters.find((c) => c.id === latest.chapterId) || null;
}
function libraryItemsFromData(d, userId) {
  return (d.library || [])
    .filter((l) => l.userId === userId)
    .map((l) => {
      const work = d.works.find((w) => w.id === l.workId);
      if (!isPublicWork(work)) return null;
      return { work, resume: resumeChapterFromData(d, work.id, userId) };
    })
    .filter(Boolean);
}
function readingHistoryFromData(d, userId) {
  const seen = new Set();
  return (d.progress || [])
    .filter((p) => p.userId === userId)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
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
function authorMetrics(d, authorId) {
  const authorWorks = (d.works || []).filter((w) => w.authorId === authorId);
  const workIds = new Set(authorWorks.map((w) => w.id));
  const publicWorkIds = new Set(authorWorks.filter(isPublicWork).map((w) => w.id));
  const chapters = (d.chapters || []).filter((c) => workIds.has(c.workId));
  const publicChapters = (d.chapters || []).filter((c) => publicWorkIds.has(c.workId) && !c.hidden);
  const publicChapterIds = new Set(publicChapters.map((c) => c.id));
  const reviews = (d.reviews || []).filter((r) => workIds.has(r.workId));
  const publicReviews = reviews.filter((r) => publicWorkIds.has(r.workId));
  const ratingSum = publicReviews.reduce((sum, r) => sum + (Number(r.rating) || 0), 0);
  const reachedReaders = new Set((d.progress || [])
    .filter((p) => publicChapterIds.has(p.chapterId))
    .map((p) => p.userId));
  const countsByStatus = authorWorks.reduce((acc, w) => {
    acc[w.status || 'draft'] = (acc[w.status || 'draft'] || 0) + 1;
    return acc;
  }, {});
  return {
    authorFollowerCount: authorFollowerCount(d, authorId),
    works: authorWorks,
    workCount: authorWorks.length,
    countsByStatus,
    chapterCount: chapters.length,
    totalWorkFollowers: (d.workFollows || []).filter((f) => publicWorkIds.has(f.workId)).length,
    totalLibraryAdds: (d.library || []).filter((l) => publicWorkIds.has(l.workId)).length,
    totalReviews: publicReviews.length,
    averageRating: publicReviews.length ? (ratingSum / publicReviews.length).toFixed(1) : '0.0',
    reachedReaderCount: reachedReaders.size,
    pendingRevisions: (d.contentRevisions || []).filter((r) => workIds.has(r.workId) && r.status === 'pending').length,
  };
}
function workStats(d, work) {
  const reviews = (d.reviews || []).filter((r) => r.workId === work.id);
  const ratingSum = reviews.reduce((sum, r) => sum + (Number(r.rating) || 0), 0);
  return {
    followers: workFollowerCount(d, work.id),
    libraryAdds: (d.library || []).filter((l) => l.workId === work.id).length,
    reviews: reviews.length,
    averageRating: reviews.length ? (ratingSum / reviews.length).toFixed(1) : '0.0',
    reachedReaders: workReachedReaderCount(d, work.id),
  };
}
function readerProfileSummary(d, userId) {
  const allLibraryItems = libraryItemsFromData(d, userId);
  const recentProgress = readingHistoryFromData(d, userId).slice(0, 5);
  const library = allLibraryItems.slice(0, 6);
  const visibleFollowedWorks = (d.workFollows || [])
    .filter((f) => f.userId === userId)
    .map((f) => {
      const work = d.works.find((w) => w.id === f.workId);
      return isPublicWork(work) ? { follow: f, work } : null;
    })
    .filter(Boolean)
    .sort((a, b) => (b.follow.createdAt || 0) - (a.follow.createdAt || 0));
  const visibleFollowedAuthors = (d.authorFollows || [])
    .filter((f) => f.userId === userId)
    .map((f) => {
      const author = d.users.find((u) => u.id === f.authorId && u.authorProfile && u.authorProfile.status === 'approved');
      return author ? { follow: f, author } : null;
    })
    .filter(Boolean)
    .sort((a, b) => (b.follow.createdAt || 0) - (a.follow.createdAt || 0));
  const myReviews = (d.reviews || [])
    .filter((r) => r.userId === userId)
    .map((r) => ({ review: r, work: d.works.find((w) => w.id === r.workId) || null }))
    .filter((x) => isPublicWork(x.work))
    .sort((a, b) => (b.review.createdAt || 0) - (a.review.createdAt || 0))
    .slice(0, 5);
  return {
    recentProgress,
    library,
    followedWorks: visibleFollowedWorks.slice(0, 6),
    followedAuthors: visibleFollowedAuthors.slice(0, 6),
    myReviews,
    stats: {
      libraryCount: allLibraryItems.length,
      followedWorkCount: visibleFollowedWorks.length,
      followedAuthorCount: visibleFollowedAuthors.length,
      reviewCount: (d.reviews || []).filter((r) => r.userId === userId).length,
      startedWorksCount: new Set((d.progress || []).filter((p) => p.userId === userId).map((p) => {
        const ch = d.chapters.find((c) => c.id === p.chapterId);
        return ch && ch.workId;
      }).filter(Boolean)).size,
    }
  };
}
function assetType(file) {
  if (!file || !file.mimetype) return 'file';
  if (file.mimetype.startsWith('image/')) return 'image';
  if (file.mimetype.startsWith('audio/')) return 'audio';
  if (file.mimetype.startsWith('video/')) return 'video';
  return 'file';
}
function addAsset(d, file, title, linkedType, linkedId) {
  if (!file) return null;
  if (!d.assets) d.assets = [];
  const asset = {
    id: db.id(),
    type: assetType(file),
    url: file.url || mediaStorage.localUrl(file),
    title: title || file.originalname,
    originalName: file.originalname,
    mime: file.mimetype,
    size: file.size || 0,
    linkedType: linkedType || '',
    linkedId: linkedId || '',
    createdAt: Date.now()
  };
  d.assets.unshift(asset);
  return asset;
}
// 由 URL 后缀猜测资产类型（直传时没有 mimetype）
function guessAssetType(url) {
  return mediaKind(filenameMediaType((url || '').split(/[?#]/, 1)[0])) || 'file';
}
// 记录「直传」资产（无 multer file，仅有 R2 公开 URL）
function addAssetUrl(d, type, url, title, linkedType, linkedId) {
  if (!url) return null;
  if (!d.assets) d.assets = [];
  const asset = {
    id: db.id(),
    type: type || 'file',
    url,
    title: title || url,
    originalName: '',
    mime: '',
    size: 0,
    linkedType: linkedType || '',
    linkedId: linkedId || '',
    createdAt: Date.now()
  };
  d.assets.unshift(asset);
  return asset;
}
const AUTHOR_TYPES = ['novel', 'video', 'both'];
const AUTHOR_GENRES = ['fantasy', 'romance', 'history', 'history-time-travel', 'sci-fi', 'mystery', 'horror', 'slice-of-life', 'business', 'education', 'other'];
const AGE_RANGES = ['under18', '18-24', '25-34', '35-44', '45plus', 'prefer-not'];

function normalizeAuthorType(value) {
  return AUTHOR_TYPES.includes(value) ? value : '';
}
function normalizeGenres(value) {
  const raw = Array.isArray(value) ? value : (value ? [value] : []);
  return raw.filter((g, i) => AUTHOR_GENRES.includes(g) && raw.indexOf(g) === i).slice(0, 5);
}
function normalizeAgeRange(value) {
  return AGE_RANGES.includes(value) ? value : '';
}
function canAuthorUploadVideo(user) {
  return user.role === 'admin' || ['video', 'both'].includes(user.authorType);
}
function canAuthorUploadNovel(user) {
  return user.role === 'admin' || ['novel', 'both'].includes(user.authorType);
}
function authorOwnsWork(user, work) {
  return !!work && (user.role === 'admin' || work.authorId === user.id);
}
function authorReviewWorks(d) {
  return d.works
    .filter((w) => w.authorId && w.status === 'pending_review')
    .map((w) => ({
      work: w,
      author: d.users.find((u) => u.id === w.authorId) || null,
      chapters: d.chapters.filter((c) => c.workId === w.id).sort((a, b) => a.index - b.index)
    }))
    .sort((a, b) => (b.work.submittedAt || 0) - (a.work.submittedAt || 0));
}
function revisionReviewItems(d) {
  return (d.contentRevisions || [])
    .filter((r) => r.status === 'pending')
    .map((r) => ({
      revision: r,
      work: d.works.find((w) => w.id === r.workId) || null,
      chapter: d.chapters.find((c) => c.id === r.chapterId) || null,
      author: d.users.find((u) => u.id === r.authorId) || null
    }))
    .filter((x) => x.work && x.chapter)
    .sort((a, b) => (b.revision.createdAt || 0) - (a.revision.createdAt || 0));
}
function ensureInviteCode(d, user) {
  const before = user.inviteCode || '';
  if (!user.inviteCode) user.inviteCode = ('U' + user.id).replace(/[^a-z0-9]/gi, '').slice(0, 10).toUpperCase();
  let code = user.inviteCode;
  let n = 1;
  while (d.users.some((u) => u.id !== user.id && u.inviteCode === code)) {
    code = (user.inviteCode + n).slice(0, 12);
    n++;
  }
  user.inviteCode = code;
  return before !== user.inviteCode;
}
function safeLocalPath(raw, fallback = '/') {
  const value = String(raw || '').trim();
  if (!value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(value)) return fallback;
  return value;
}

function languageReturnPath(req) {
  const referrer = req.get('referer');
  if (!referrer || referrer.startsWith('/')) return safeLocalPath(referrer);
  try {
    const { origin, username, password, pathname, search } = new URL(referrer);
    const site = process.env.BASE_URL ? BASE_URL : `${req.protocol}://${req.get('host')}`;
    if (!username && !password && origin === new URL(site).origin) {
      return safeLocalPath(pathname + search);
    }
  } catch (_) {
    // 无效 Referer 也回首页。
  }
  return '/';
}
function createEmailVerification(d, user) {
  if (!d.emailVerificationTokens) d.emailVerificationTokens = [];
  d.emailVerificationTokens.forEach((t) => {
    if (t.userId === user.id && !t.usedAt) t.usedAt = Date.now();
  });
  const token = db.id() + db.id();
  d.emailVerificationTokens.push({
    token,
    userId: user.id,
    email: user.email,
    expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    usedAt: null,
    createdAt: Date.now(),
  });
  return token;
}
function sendEmailVerification(d, user) {
  const token = createEmailVerification(d, user);
  const verifyUrl = BASE_URL + '/verify-email/' + token;
  return notify.sendMail(d, db, mailer.buildVerifyEmailMail(mailer.pickUserLang(user), user.email, verifyUrl));
}
function removeUploadedFile(url) {
  if (mediaStorage.keyFromUrl(url)) {
    mediaStorage.deleteByUrl(url).catch((err) => appLog('error', 'R2 delete failed', { url, error: err.message }));
    return;
  }
  if (!url || !url.startsWith('/uploads/')) return;
  const filePath = path.join(UPLOAD_DIR, path.basename(url));
  if (filePath.startsWith(UPLOAD_DIR) && fs.existsSync(filePath)) fs.unlinkSync(filePath);
}
function appLog(level, message, meta) {
  try {
    const dir = path.join(db.DATA_DIR, 'logs');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({ ts: new Date().toISOString(), level, message, meta: meta || {} }) + '\n';
    fs.appendFileSync(path.join(dir, 'app.log'), line);
  } catch (_) {}
}
function logFileInfo() {
  const file = path.join(db.DATA_DIR, 'logs', 'app.log');
  if (!fs.existsSync(file)) return { exists: false, size: 0, updatedAt: null };
  const stat = fs.statSync(file);
  return { exists: true, size: stat.size, updatedAt: stat.mtimeMs };
}
function appHealth() {
  const data = db.read();
  const logInfo = logFileInfo();
  const mem = process.memoryUsage();
  return {
    ok: true,
    uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    startedAt,
    dbFile: db.DB_FILE,
    dataDir: db.DATA_DIR,
    storageBackend: db.USE_POSTGRES ? 'postgres' : 'json',
    mediaBackend: mediaStorage.R2_ENABLED ? (process.env.R2_STORE_VIDEO === 'true' ? 'r2-all' : 'r2-image-audio') : 'local',
    storage: {
      works: data.works.length,
      chapters: data.chapters.length,
      users: data.users.length,
      assets: data.assets.length,
      mailLogs: data.mailLogs.length,
      auditLogs: data.auditLogs.length,
    },
    memory: {
      rss: mem.rss,
      heapUsed: mem.heapUsed,
      heapTotal: mem.heapTotal,
    },
    requests: { ...metrics },
    logs: logInfo,
  };
}
// 访问判定 canAccess 已抽到 services/content.js（见上方解构导入）。

// ---------- 基础监控 ----------
app.get('/healthz', (req, res) => {
  try {
    const health = appHealth();
    res.json({ ok: health.ok, uptimeSec: health.uptimeSec, storage: health.storage });
  } catch (err) {
    metrics.responses5xx++;
    metrics.lastErrorAt = Date.now();
    metrics.lastErrorMessage = err.message;
    appLog('error', err.message, { route: '/healthz', stack: err.stack });
    res.status(500).json({ ok: false });
  }
});

// ---------- robots.txt ----------
app.get('/robots.txt', (req, res) => {
  res.type('text/plain');
  res.send(`User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api\nDisallow: /library\nDisallow: /history\nSitemap: ${BASE_URL}/sitemap.xml\n`);
});

// ---------- sitemap.xml ----------
app.get('/sitemap.xml', (req, res) => {
  const d = db.read();
  const publicWorks = d.works.filter((w) => ['serializing', 'completed'].includes(w.status));
  const publicWorkIds = new Set(publicWorks.map((w) => w.id));
  const freeChapters = d.chapters.filter((c) => c.access === 'FREE' && publicWorkIds.has(c.workId));
  function fmt(ts) { return ts ? new Date(ts).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10); }
  const urls = [
    { loc: BASE_URL + '/', priority: '1.0', changefreq: 'daily', lastmod: fmt(Date.now()) },
    ...publicWorks.map((w) => ({ loc: BASE_URL + '/work/' + w.slug, priority: '0.9', changefreq: 'weekly', lastmod: fmt(w.updatedAt || w.createdAt) })),
    ...freeChapters.map((c) => ({ loc: BASE_URL + '/chapter/' + c.id, priority: '0.7', changefreq: 'monthly', lastmod: fmt(c.updatedAt || c.createdAt) })),
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${
    urls.map((u) => `  <url>\n    <loc>${u.loc}</loc>\n    <lastmod>${u.lastmod}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`).join('\n')
  }\n</urlset>`;
  res.set('Content-Type', 'application/xml');
  res.send(xml);
});

// ---------- 语言切换 ----------
app.get('/setlang/:lang', (req, res) => {
  if (i18n.SUPPORTED.includes(req.params.lang)) {
    res.cookie('lang', req.params.lang, { maxAge: 365 * 24 * 3600 * 1000, sameSite: 'lax' });
  }
  res.redirect(languageReturnPath(req));
});

// ---------- 前台 ----------
for (const [slug, document] of Object.entries(legalPages)) {
  app.get(`/legal/${slug}`, (req, res) => res.render('legal', {
    document,
    metaDesc: res.locals.t('legal_draft'),
    noindex: true,
  }));
}

app.get('/', (req, res) => {
  const list = publicWorks();
  const audiobooks = list.filter((w) => workHasAudioBook(w.id));
  const shorts = shortVideoItems().slice(0, 8);
  const d = db.read();
  const heroImages = d.siteSettings.heroImages || [];
  const heroImageIndex = d.siteSettings.heroImageIndex || 0;
  const heroText = d.siteSettings.heroText || { showTitle: true, showSubtitle: true, showButtons: true, align: 'left', customTitle: '', customSubtitle: '' };
  res.render('index', { works: list, audiobooks, shorts, heroImages, heroImageIndex, heroText, heroSlideTexts: heroSlideTexts(heroImages, res.locals.lang) });
});

app.get('/audiobooks', (req, res) => {
  const audiobooks = publicWorks().filter((w) => workHasAudioBook(w.id));
  const lang = res.locals.lang;
  res.render('audiobooks', {
    works: audiobooks,
    pageTitle: i18n.t(lang, 'section_audiobooks') + ' · ' + i18n.t(lang, 'site_name'),
    metaDesc: i18n.t(lang, 'page_audiobooks_intro'),
    canonical: BASE_URL + '/audiobooks',
  });
});

app.get('/shorts', (req, res) => {
  const shorts = shortVideoItems();
  const lang = res.locals.lang;
  res.render('shorts', {
    shorts,
    pageTitle: i18n.t(lang, 'section_shorts') + ' · ' + i18n.t(lang, 'site_name'),
    metaDesc: i18n.t(lang, 'page_shorts_intro'),
    canonical: BASE_URL + '/shorts',
  });
});

app.get('/work/:slug', (req, res) => {
  const work = findWork(req.params.slug);
  if (!isPublicWork(work)) return res.status(404).send('作品不存在');
  const d = db.read();
  const chapters = chaptersOf(work.id);
  const rating = ratingSummary(work.id);
  const author = work.authorId ? d.users.find((u) => u.id === work.authorId && u.authorProfile && u.authorProfile.status === 'approved') : null;
  const isWorkFollowed = !!(req.user && (d.workFollows || []).some((f) => f.userId === req.user.id && f.workId === work.id));
  const isAuthorFollowed = !!(req.user && author && (d.authorFollows || []).some((f) => f.userId === req.user.id && f.authorId === author.id));
  let inLibrary = false, resumeChapter = null;
  if (req.user) {
    inLibrary = d.library.some((l) => l.userId === req.user.id && l.workId === work.id);
    resumeChapter = getResumeChapter(work.id, req.user.id);
  }
  const workNoindex = ['draft', 'unlisted'].includes(work.status);
  const displayTitle = resolveWorkTitle(work, res.locals.lang);
  const displaySynopsis = resolveWorkSynopsis(work, res.locals.lang);
  res.render('work', {
    work, displayTitle, displaySynopsis, chapters, rating, inLibrary, canAccess, resumeChapter, chapterHasAudioBook, chapterHasShortVideo,
    author, isWorkFollowed, isAuthorFollowed,
    workFollowerCount: workFollowerCount(d, work.id),
    authorFollowerCount: author ? authorFollowerCount(d, author.id) : 0,
    availableTextLangs, contentLangLabels: CONTENT_LANG_LABELS,
    pageTitle: displayTitle + ' · 物語ライブラリ',
    metaDesc: (displaySynopsis || '').slice(0, 160),
    ogImage: work.cover ? BASE_URL + work.cover : '',
    ogType: 'book',
    canonical: BASE_URL + '/work/' + work.slug,
    noindex: workNoindex,
  });
});

app.get('/short/:id', (req, res) => {
  const d = db.read();
  const ch = d.chapters.find((c) => c.id === req.params.id);
  if (!isPublicChapter(ch) || !chapterHasShortVideo(ch)) return res.status(404).send('短视频不存在');
  const work = d.works.find((w) => w.id === ch.workId);
  if (!isPublicWork(work)) return res.status(404).send('作品不存在');
  const list = chaptersOf(ch.workId).filter(chapterHasShortVideo);
  const idx = list.findIndex((c) => c.id === ch.id);
  const prev = list[idx - 1] || null;
  const next = list[idx + 1] || null;
  const access = canAccess(ch, req.user);
  let mediaProgress = 0;
  if (req.user) {
    const mediaP = d.progress.find((x) => x.userId === req.user.id && x.chapterId === ch.id && x.variant === 'video');
    if (mediaP) mediaProgress = mediaP.position;
  }
  res.render('short', {
    work, ch, prev, next, access, mediaProgress,
    pageTitle: ch.title + ' · 短视频',
    metaDesc: work.title + ' — ' + ch.title,
    ogImage: work.cover ? BASE_URL + work.cover : '',
    canonical: BASE_URL + '/short/' + ch.id,
    noindex: ch.access !== 'FREE',
  });
});

app.get('/chapter/:id', (req, res) => {
  const d = db.read();
  const ch = d.chapters.find((c) => c.id === req.params.id);
  if (!isPublicChapter(ch)) return res.status(404).send('章节不存在');
  const work = d.works.find((w) => w.id === ch.workId);
  if (!isPublicWork(work)) return res.status(404).send('作品不存在');
  const list = chaptersOf(ch.workId);
  const idx = list.findIndex((c) => c.id === ch.id);
  const prev = list[idx - 1] || null;
  const next = list[idx + 1] || null;
  const access = canAccess(ch, req.user);
  const resolvedText = resolveChapterText(ch, res.locals.lang);
  const resolvedAudio = resolveChapterAudio(ch, res.locals.lang);

  let textProgress = 0, mediaProgress = 0;
  if (req.user) {
    const textP = d.progress.find((x) => x.userId === req.user.id && x.chapterId === ch.id && x.variant === 'text');
    const mediaP = d.progress.find((x) => x.userId === req.user.id && x.chapterId === ch.id && (x.variant === 'audio' || x.variant === 'video'));
    if (textP) textProgress = textP.position;
    if (mediaP) mediaProgress = mediaP.position;
    // 记录访问：文字章节首次访问时建立进度记录（用于"继续看"和历史）
    if (access.allowed && resolvedText.text && !textP) {
      d.progress.push({ userId: req.user.id, chapterId: ch.id, variant: 'text', position: 0, updatedAt: Date.now() });
      db.write(d);
    }
  }
  const textHtml = resolvedText.text ? markdown.renderSafeMarkdown(resolvedText.text) : '';
  let audioTranscriptHtml = '';
  let activeAudioTimeline = null;
  if (resolvedText.selectedLang && resolvedText.selectedLang === resolvedAudio.selectedLang && resolvedText.text) {
    const timeline = audioTimeline.timelineForChapter(ch, resolvedAudio.selectedLang);
    if (audioTimeline.isTimelineCurrent(timeline, resolvedText.text, resolvedAudio.url)) {
      const rendered = audioTimeline.renderMarkdownWithBlocks(resolvedText.text);
      audioTranscriptHtml = rendered.html;
      activeAudioTimeline = timeline;
    }
  }
  res.render('chapter', {
    work, ch, prev, next, access, textHtml, textProgress, mediaProgress,
    contentLang: resolvedText,
    chapterAudio: resolvedAudio,
    audioTranscriptHtml,
    audioTimeline: activeAudioTimeline,
    contentLangLabels: CONTENT_LANG_LABELS,
    chapterNum: idx + 1, chapterTotal: list.length,
    pageTitle: ch.title + ' · ' + work.title,
    metaDesc: work.title + ' — ' + ch.title,
    ogImage: work.cover ? BASE_URL + work.cover : '',
    ogType: 'article',
    canonical: BASE_URL + '/chapter/' + ch.id,
    noindex: ch.access !== 'FREE',
  });
});

// Markdown 实时预览（供后台 / 作者 EasyMDE 复用服务端同一消毒白名单）
app.post('/api/markdown/preview', auth.requireApprovedAuthor, csrf.protect, (req, res) => {
  const source = req.body && typeof req.body.text === 'string' ? req.body.text : '';
  res.json({ html: markdown.renderSafeMarkdown(source) });
});

// 保存阅读/收听进度（ajax）— 按 variant 分开存储，支持同章节文字+音频独立进度
app.post('/api/progress', auth.requireLogin, csrf.protect, (req, res) => {
  const { chapterId, variant, position } = req.body;
  const d = db.read();
  const ch = d.chapters.find((c) => c.id === chapterId);
  const work = ch ? d.works.find((w) => w.id === ch.workId) : null;
  if (!isPublicChapter(ch) || !isPublicWork(work)) return res.status(404).json({ ok: false });
  let p = d.progress.find((x) => x.userId === req.user.id && x.chapterId === chapterId && x.variant === variant);
  if (p) { p.position = position; p.updatedAt = Date.now(); }
  else d.progress.push({ userId: req.user.id, chapterId, variant, position, updatedAt: Date.now() });
  db.write(d);
  res.json({ ok: true });
});

// 申请 R2 预签名直传 URL（作者/管理员）。浏览器拿到后把大文件直传 R2，绕过 Node。
// R2 未配置时返回 { enabled:false }，前端据此回退到普通表单（multer）上传。
app.post('/api/uploads/presign', auth.requireApprovedAuthor, csrf.protect, async (req, res) => {
  try {
    const { kind = 'asset', contentType, originalName } = req.body || {};
    const size = Number(req.body && req.body.size ? req.body.size : 0);
    if (kind === 'audio') {
      if (size > AUDIO_MAX_BYTES) {
        return res.status(400).json({ ok: false, error: '音频文件过大，单个音频不能超过 100MB。' });
      }
      if (!isAllowedAudioFile({ contentType, name: originalName })) {
        return res.status(400).json({ ok: false, error: '音频仅支持 mp3/m4a 格式。' });
      }
    }
    if (!isAllowedMedia(kind, originalName, contentType)) {
      return res.status(400).json({ ok: false, error: '不支持的文件类型。' });
    }
    if (!mediaStorage.R2_ENABLED) {
      return res.json({ ok: true, enabled: false }); // 前端回退到普通上传
    }
    const presigned = await mediaStorage.presignPut({ folder: kind, originalName, contentType });
    res.json({ ok: true, enabled: true, ...presigned });
  } catch (err) {
    appLog('error', 'presign failed', { error: err.message });
    res.status(500).json({ ok: false, error: '生成上传地址失败' });
  }
});

// ---------- 账户 ----------
function setupTokenHash(value) {
  return createHash('sha256').update(value).digest();
}
const setupToken = process.env.ADMIN_SETUP_TOKEN || '';
const setupTokenDigest = setupToken.length >= 32 ? setupTokenHash(setupToken) : null;

function registrationMode(data) {
  if (data.users.length) return 'regular';
  if (setupTokenDigest) return 'token';
  if (setupToken || process.env.NODE_ENV === 'production') return 'closed';
  return 'local';
}

app.get('/register', (req, res) => {
  const mode = registrationMode(db.read());
  res.status(mode === 'closed' ? 503 : 200).render('register', {
    mode,
    error: null,
    next: safeLocalPath(req.query.next),
    inviteCode: req.query.invite || req.query.inviteCode || '',
    authorGenres: AUTHOR_GENRES,
    noindex: true,
  });
});
app.post('/register', csrf.protect, (req, res) => {
  const { email, name, password, adminSetupToken } = req.body;
  const d = db.read();
  const mode = registrationMode(d);
  const firstAdmin = mode !== 'regular';
  const nextUrl = firstAdmin ? '/admin' : safeLocalPath(req.body.next);
  const wantsAuthor = !firstAdmin && req.body.wantsAuthor === '1';
  const authorDisplayName = wantsAuthor ? (req.body.authorDisplayName || '').trim() : '';
  const authorBio = wantsAuthor ? (req.body.authorBio || '').trim() : '';
  const authorSampleUrl = wantsAuthor ? (req.body.authorSampleUrl || '').trim() : '';
  const authorType = wantsAuthor ? normalizeAuthorType(req.body.authorType) : '';
  const authorGenres = wantsAuthor ? normalizeGenres(req.body.genres) : [];
  const ageRange = wantsAuthor ? normalizeAgeRange(req.body.ageRange) : '';
  const registerView = {
    mode,
    next: nextUrl,
    inviteCode: req.body.inviteCode || '',
    wantsAuthor,
    authorType,
    selectedGenres: authorGenres,
    ageRange,
    authorDisplayName,
    authorBio,
    authorSampleUrl,
    authorGenres: AUTHOR_GENRES,
    noindex: true
  };
  if (mode === 'closed') return res.status(503).render('register', { ...registerView, error: null });
  if (!firstAdmin && req.body.firstAdmin === '1') {
    return res.status(409).render('register', { ...registerView, error: res.locals.t('reg_setup_complete') });
  }
  if (mode === 'token' && (typeof adminSetupToken !== 'string' ||
    !timingSafeEqual(setupTokenDigest, setupTokenHash(adminSetupToken)))) {
    return res.status(403).render('register', { ...registerView, error: res.locals.t('reg_setup_invalid') });
  }
  if (!email || !password) return res.render('register', { ...registerView, error: res.locals.t('err_required_fields') });
  if (d.users.some((u) => u.email === email)) return res.render('register', { ...registerView, error: res.locals.t('err_email_taken') });
  
  if (wantsAuthor) {
    if (!authorDisplayName || !authorBio || !authorType || !authorGenres.length || !ageRange) {
      return res.render('register', { ...registerView, error: res.locals.t('err_author_fields_required') });
    }
  }

  const inviter = !firstAdmin && (req.body.inviteCode || '').trim()
    ? d.users.find((u) => (u.inviteCode || '').toLowerCase() === String(req.body.inviteCode).trim().toLowerCase())
    : null;
  const user = {
    id: db.id(), email, name: name || email.split('@')[0],
    passHash: auth.hashPassword(password),
    role: firstAdmin ? 'admin' : 'user',
    member: false,
    suspended: false,
    suspendedAt: null,
    suspendedBy: '',
    suspendReason: '',
    emailVerified: false,
    emailVerifiedAt: null,
    inviteCode: '',
    invitedByUserId: inviter ? inviter.id : '',
    invitedByCode: inviter ? inviter.inviteCode : '',
    profile: {
      handle: '',
      signature: '',
      bio: '',
      avatarTone: 'gold',
      bannerTone: 'library',
      favoriteGenres: [],
      readingMode: '',
      readingGoal: '',
    },
    authorProfile: {
      status: wantsAuthor ? 'pending' : 'none',
      authorType,
      genres: authorGenres,
      ageRange,
      displayName: authorDisplayName,
      bio: authorBio,
      sampleUrl: authorSampleUrl,
    },
    createdAt: Date.now()
  };
  ensureInviteCode(d, user);
  d.users.push(user);

  if (wantsAuthor) {
    const appItem = {
      id: db.id(),
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
      displayName: authorDisplayName,
      authorType,
      genres: authorGenres,
      ageRange,
      bio: authorBio,
      sampleUrl: authorSampleUrl,
      status: 'pending',
      editHistory: [Date.now()],
      editLockedUntil: null,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    if (!d.authorApplications) d.authorApplications = [];
    d.authorApplications.unshift(appItem);
  }

  sendEmailVerification(d, user);
  db.write(d);
  csrf.refresh(res);
  auth.setSession(res, user);
  res.redirect('/verify-email-sent?next=' + encodeURIComponent(nextUrl));
});

app.get('/verify-email-sent', (req, res) => {
  res.render('verify-email-sent', {
    next: safeLocalPath(req.query.next || '/', '/'),
    resent: req.query.resent || '',
    noindex: true
  });
});

app.get('/verify-email/:token', (req, res) => {
  const d = db.read();
  const token = (d.emailVerificationTokens || []).find((x) => x.token === req.params.token && !x.usedAt && x.expiresAt > Date.now());
  if (!token) return res.render('verify-email-result', { ok: false, error: i18n.t(res.locals.lang, 'err_verify_link_invalid'), noindex: true });
  const user = d.users.find((u) => u.id === token.userId && u.email === token.email);
  if (!user) return res.render('verify-email-result', { ok: false, error: i18n.t(res.locals.lang, 'err_account_missing'), noindex: true });
  user.emailVerified = true;
  user.emailVerifiedAt = Date.now();
  token.usedAt = Date.now();
  logAudit(d, { user: { id: user.id, name: user.name } }, 'user.email.verify', 'user', user.id, user.email, '');
  db.write(d);
  csrf.refresh(res);
  auth.setSession(res, user);
  res.render('verify-email-result', { ok: true, error: null, verifiedAdmin: user.role === 'admin', noindex: true });
});

app.post('/email-verification/resend', auth.requireLogin, csrf.protect, (req, res) => {
  const d = db.read();
  const user = d.users.find((u) => u.id === req.user.id);
  let sent = false;
  if (user && !user.emailVerified) {
    sendEmailVerification(d, user);
    db.write(d);
    sent = true;
  }
  const nextUrl = safeLocalPath(req.body.next || req.query.next || '/', '/');
  if (req.body.redirect === 'verify-email-sent' || req.query.redirect === 'verify-email-sent') {
    return res.redirect('/verify-email-sent?resent=' + (sent ? '1' : '0') + '&next=' + encodeURIComponent(nextUrl));
  }
  res.redirect('/profile?msg=email_verification_resent');
});

app.get('/login', (req, res) => res.render('login', { error: null, next: req.query.next || '/', noindex: true }));
app.post('/login', csrf.protect, (req, res) => {
  const { email, password } = req.body;
  const nextUrl = safeLocalPath(req.body.next || '/', '/');
  const ip = req.ip || '';
  if (_isRateLimited(ip, email)) {
    return res.status(429).render('login', { error: res.locals.t('err_rate_limit'), next: nextUrl, noindex: true });
  }
  const u = db.read().users.find((x) => x.email === email);
  if (!u || !auth.verifyPassword(password, u.passHash)) {
    _recordFail(ip, email);
    return res.render('login', { error: res.locals.t('err_email_password'), next: nextUrl, noindex: true });
  }
  if (u.suspended) {
    _recordFail(ip, email);
    return res.render('login', { error: i18n.t(res.locals.lang, 'err_account_suspended'), next: nextUrl, noindex: true });
  }
  _clearRate(ip, email);
  csrf.refresh(res);
  auth.setSession(res, u);
  res.redirect(nextUrl);
});

// Astro 登录页（GET /login 由 Astro 渲染）提交到此：重定向式，便于 Astro 用 query 显示错误。
app.post('/api/auth/login', csrf.protect, (req, res) => {
  const { email, password } = req.body;
  const nextUrl = safeLocalPath(req.body.next || '/', '/');
  const back = (code) => '/login?next=' + encodeURIComponent(nextUrl) + '&error=' + code;
  const ip = req.ip || '';
  if (_isRateLimited(ip, email)) return res.redirect(back('rate'));
  const u = db.read().users.find((x) => x.email === email);
  if (!u || !auth.verifyPassword(password, u.passHash)) {
    _recordFail(ip, email);
    return res.redirect(back('cred'));
  }
  if (u.suspended) {
    _recordFail(ip, email);
    return res.redirect(back('suspended'));
  }
  _clearRate(ip, email);
  csrf.refresh(res);
  auth.setSession(res, u);
  res.redirect(nextUrl);
});

app.post('/logout', csrf.protect, (req, res) => { csrf.refresh(res); auth.clearSession(res); res.redirect('/'); });

app.get('/forgot-password', (req, res) => {
  res.render('forgot-password', { msg: null, error: null, noindex: true });
});
app.post('/forgot-password', csrf.protect, (req, res) => {
  const email = (req.body.email || '').trim();
  const d = db.read();
  const u = d.users.find((x) => x.email === email);
  const lang = u ? mailer.pickUserLang(u) : res.locals.lang;
  if (u) {
    const token = db.id() + db.id();
    d.resetTokens.push({ token, userId: u.id, expiresAt: Date.now() + 60 * 60 * 1000, usedAt: null, createdAt: Date.now() });
    const resetUrl = BASE_URL + '/reset-password/' + token;
    notify.sendMail(d, db, mailer.buildResetPasswordMail(lang, u.email, resetUrl));
  }
  db.write(d);
  res.render('forgot-password', { msg: i18n.t(res.locals.lang, 'msg_forgot_success'), error: null, noindex: true });
});
app.get('/reset-password/:token', (req, res) => {
  const d = db.read();
  const token = d.resetTokens.find((x) => x.token === req.params.token && !x.usedAt && x.expiresAt > Date.now());
  res.render('reset-password', { token: req.params.token, valid: !!token, error: null, noindex: true });
});
app.post('/reset-password/:token', csrf.protect, (req, res) => {
  const d = db.read();
  const token = d.resetTokens.find((x) => x.token === req.params.token && !x.usedAt && x.expiresAt > Date.now());
  if (!token) return res.render('reset-password', { token: req.params.token, valid: false, error: i18n.t(res.locals.lang, 'err_reset_link_invalid'), noindex: true });
  const password = req.body.password || '';
  if (password.length < 8) return res.render('reset-password', { token: req.params.token, valid: true, error: i18n.t(res.locals.lang, 'err_password_short'), noindex: true });
  const u = d.users.find((x) => x.id === token.userId);
  if (!u) return res.render('reset-password', { token: req.params.token, valid: false, error: i18n.t(res.locals.lang, 'err_account_not_found'), noindex: true });
  u.passHash = auth.hashPassword(password);
  token.usedAt = Date.now();
  notify.sendMail(d, db, mailer.buildPasswordChangedMail(mailer.pickUserLang(u), u.email, BASE_URL + '/forgot-password'));
  db.write(d);
  res.redirect('/login');
});

// ---------- 个人资料 ----------
app.get('/profile', auth.requireLogin, (req, res) => {
  const d = db.read();
  const fullUser = d.users.find((u) => u.id === req.user.id);
  const dirty = fullUser ? ensureInviteCode(d, fullUser) : false;
  const authorApplication = (d.authorApplications || []).find((a) => a.userId === req.user.id) || null;
  const readerSummary = readerProfileSummary(d, req.user.id);
  const authorSummary = fullUser && fullUser.authorProfile && fullUser.authorProfile.status === 'approved'
    ? authorMetrics(d, fullUser.id)
    : null;
  if (dirty) db.write(d);
  res.render('profile', { msg: req.query.msg || null, error: req.query.error || null, fullUser, authorApplication, readerSummary, authorSummary, noindex: true });
});

app.post('/profile/name', auth.requireLogin, csrf.protect, (req, res) => {
  const newName = (req.body.name || '').trim();
  if (!newName) return res.redirect('/profile?error=err_required_fields');
  const d = db.read();
  const u = d.users.find((x) => x.id === req.user.id);
  if (u) { u.name = newName; db.write(d); }
  // 重新签发 session（JWT 包含 name 字段）
  auth.setSession(res, { ...u });
  res.redirect('/profile?msg=profile_name_updated');
});

app.post('/profile/details', auth.requireLogin, upload.fields([{ name: 'avatar', maxCount: 1 }, { name: 'banner', maxCount: 1 }]), csrf.protect, persistUploadedMedia, (req, res) => {
  const name = (req.body.name || '').trim();
  if (!name) return res.redirect('/profile?error=err_required_fields');
  const handle = normalizeHandleInput(req.body.handle);
  if (!isValidHandle(handle)) return res.redirect('/profile?error=err_handle_invalid');
  const signature = String(req.body.signature || '').trim().slice(0, 80);
  const bio = String(req.body.bio || '').trim().slice(0, 240);
  const avatarTone = ['gold', 'rose', 'green', 'ink'].includes(req.body.avatarTone) ? req.body.avatarTone : 'gold';
  const bannerTone = ['library', 'night', 'sakura', 'paper'].includes(req.body.bannerTone) ? req.body.bannerTone : 'library';
  const favoriteGenres = Array.isArray(req.body.favoriteGenres)
    ? req.body.favoriteGenres
    : (req.body.favoriteGenres ? [req.body.favoriteGenres] : []);
  const allowedGenres = AUTHOR_GENRES;
  const readingMode = ['text', 'audio', 'video', 'mixed'].includes(req.body.readingMode) ? req.body.readingMode : '';
  const readingGoal = String(req.body.readingGoal || '').trim().slice(0, 40);
  const d = db.read();
  if (isHandleTaken(d, handle, req.user.id)) return res.redirect('/profile?error=err_handle_taken');
  const u = d.users.find((x) => x.id === req.user.id);
  if (u) {
    u.name = name;
    const prevProfile = u.profile || {};

    // Resolve avatar URL: new upload > keep existing > clear flag
    let avatarUrl = prevProfile.avatarUrl || '';
    const avatarFiles = req.files && req.files['avatar'];
    if (avatarFiles && avatarFiles[0]) {
      const af = avatarFiles[0];
      avatarUrl = af.url || `/uploads/${af.filename}`;
    } else if (req.body.clearAvatar === '1') {
      avatarUrl = '';
    }

    // Resolve banner URL: new upload > keep existing > clear flag
    let bannerUrl = prevProfile.bannerUrl || '';
    const bannerFiles = req.files && req.files['banner'];
    if (bannerFiles && bannerFiles[0]) {
      const bf = bannerFiles[0];
      bannerUrl = bf.url || `/uploads/${bf.filename}`;
    } else if (req.body.clearBanner === '1') {
      bannerUrl = '';
    }

    u.profile = {
      ...prevProfile,
      handle,
      signature,
      bio,
      avatarTone,
      bannerTone,
      avatarUrl,
      bannerUrl,
      favoriteGenres: favoriteGenres.filter((g) => allowedGenres.includes(g)).slice(0, 4),
      readingMode,
      readingGoal,
    };
    db.write(d);
    auth.setSession(res, { ...u });
  }
  res.redirect('/profile?msg=profile_name_updated');
});

app.post('/profile/password', auth.requireLogin, csrf.protect, (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword) return res.redirect('/profile?error=err_required_fields');
  if (newPassword.length < 8) return res.redirect('/profile?error=err_password_short');
  const d = db.read();
  const u = d.users.find((x) => x.id === req.user.id);
  if (!u || !auth.verifyPassword(currentPassword, u.passHash)) {
    return res.redirect('/profile?error=err_wrong_password');
  }
  u.passHash = auth.hashPassword(newPassword);
  db.write(d);
  res.redirect('/profile?msg=profile_password_updated');
});

// 7天内最多修改 3 次（approved 状态不受限）；超限锁定 24 小时
const APPLY_EDIT_WINDOW = 7 * 24 * 60 * 60 * 1000;
const APPLY_EDIT_MAX   = 3;
const APPLY_LOCK_MS    = 24 * 60 * 60 * 1000;

function applyEditStatus(appItem) {
  if (!appItem) return { locked: false, editsInWindow: 0, lockedUntil: null };
  if (appItem.status === 'approved') return { locked: false, editsInWindow: 0, lockedUntil: null };
  const now = Date.now();
  if (appItem.editLockedUntil && now < appItem.editLockedUntil) {
    return { locked: true, editsInWindow: APPLY_EDIT_MAX, lockedUntil: appItem.editLockedUntil };
  }
  const history = (appItem.editHistory || []).filter((t) => now - t < APPLY_EDIT_WINDOW);
  return { locked: false, editsInWindow: history.length, lockedUntil: null };
}

app.get('/creator/apply', auth.requireLogin, (req, res) => {
  const d = db.read();
  const existing = (d.authorApplications || []).find((a) => a.userId === req.user.id) || null;
  const fullUser = d.users.find((u) => u.id === req.user.id) || {};
  res.render('creator-apply', {
    existing,
    fullUser,
    authorTypes: AUTHOR_TYPES,
    authorGenres: AUTHOR_GENRES,
    ageRanges: AGE_RANGES,
    editStatus: applyEditStatus(existing),
    editMax: APPLY_EDIT_MAX,
    error: null,
    noindex: true
  });
});

app.post('/creator/apply', auth.requireLogin, csrf.protect, (req, res) => {
  const d = db.read();
  const fullUser = d.users.find((u) => u.id === req.user.id);
  const displayName = (req.body.displayName || '').trim();
  const authorType = normalizeAuthorType(req.body.authorType);
  const genres = normalizeGenres(req.body.genres);
  const ageRange = normalizeAgeRange(req.body.ageRange);
  const bio = (req.body.bio || '').trim();
  const sampleUrl = (req.body.sampleUrl || '').trim();
  const appItem = (d.authorApplications || []).find((a) => a.userId === req.user.id) || null;
  const editSt = applyEditStatus(appItem);
  const applyView = {
    existing: appItem,
    fullUser: fullUser || {},
    authorTypes: AUTHOR_TYPES,
    authorGenres: AUTHOR_GENRES,
    ageRanges: AGE_RANGES,
    editStatus: editSt,
    editMax: APPLY_EDIT_MAX,
    noindex: true
  };

  if (editSt.locked) {
    return res.render('creator-apply', { ...applyView, error: '修改次数过多，请等待锁定期结束后再试。' });
  }
  if (!displayName || !bio || !authorType || !genres.length || !ageRange) {
    return res.render('creator-apply', { ...applyView, error: '作者名、作者类型、题材、年龄段和简介必填' });
  }

  let item = appItem;
  const now = Date.now();
  if (item) {
    item.displayName = displayName;
    item.authorType = authorType;
    item.genres = genres;
    item.ageRange = ageRange;
    item.bio = bio;
    item.sampleUrl = sampleUrl;
    item.status = item.status === 'approved' ? 'approved' : 'pending';
    item.updatedAt = now;
    // track edit history (only for non-approved)
    if (item.status !== 'approved') {
      item.editHistory = [...((item.editHistory || []).filter((t) => now - t < APPLY_EDIT_WINDOW)), now];
      if (item.editHistory.length >= APPLY_EDIT_MAX) {
        item.editLockedUntil = now + APPLY_LOCK_MS;
      }
    }
  } else {
    item = {
      id: db.id(),
      userId: req.user.id,
      userEmail: req.user.email,
      userName: req.user.name,
      displayName,
      authorType,
      genres,
      ageRange,
      bio,
      sampleUrl,
      status: 'pending',
      editHistory: [now],
      editLockedUntil: null,
      createdAt: now,
      updatedAt: now,
    };
    d.authorApplications.unshift(item);
  }
  if (fullUser) {
    fullUser.authorProfile = {
      status: item.status,
      authorType,
      genres,
      ageRange,
      displayName,
      bio,
      sampleUrl,
      applicationId: item.id,
      updatedAt: now,
    };
  }
  logAudit(d, req, 'creator.apply', 'authorApplication', item.id, displayName, item.status);
  db.write(d);
  res.redirect('/profile?msg=creator_application_submitted');
});

// ---------- 书架 ----------
app.get('/library', auth.requireVerified, (req, res) => {
  res.render('library', { items: libraryItems(req.user.id), noindex: true });
});

// ---------- 阅读历史 ----------
app.get('/history', auth.requireVerified, (req, res) => {
  res.render('history', { history: readingHistory(req.user.id), noindex: true });
});
app.post('/library/:workId', auth.requireLogin, csrf.protect, (req, res) => {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.workId);
  if (!isPublicWork(work)) return res.redirect(safeLocalPath(req.get('Referrer'), '/'));
  const fallback = '/work/' + work.slug;
  if (!d.library.some((l) => l.userId === req.user.id && l.workId === req.params.workId)) {
    d.library.push({ userId: req.user.id, workId: req.params.workId, createdAt: Date.now() });
    db.write(d);
  }
  res.redirect(safeLocalPath(req.get('Referrer'), fallback));
});
app.post('/library/:workId/remove', auth.requireLogin, csrf.protect, (req, res) => {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.workId);
  const fallback = work && work.slug ? '/work/' + work.slug : '/library';
  const before = d.library.length;
  d.library = d.library.filter((l) => !(l.userId === req.user.id && l.workId === req.params.workId));
  if (d.library.length !== before) db.write(d);
  res.redirect(safeLocalPath(req.get('Referrer'), fallback));
});

app.post('/work/:id/follow', auth.requireLogin, csrf.protect, (req, res) => {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.id);
  if (!isPublicWork(work)) return res.status(404).send('作品不存在');
  d.workFollows = d.workFollows || [];
  if (!d.workFollows.some((f) => f.userId === req.user.id && f.workId === work.id)) {
    d.workFollows.push({ userId: req.user.id, workId: work.id, createdAt: Date.now() });
    logAudit(d, req, 'work.follow', 'work', work.id, work.title, '');
    db.write(d);
  }
  res.redirect(safeLocalPath(req.get('Referrer'), '/work/' + work.slug));
});
function removeWorkFollow(req, res) {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.id);
  if (!work) return res.status(404).send('作品不存在');
  const before = (d.workFollows || []).length;
  d.workFollows = (d.workFollows || []).filter((f) => !(f.userId === req.user.id && f.workId === work.id));
  if (d.workFollows.length !== before) {
    logAudit(d, req, 'work.unfollow', 'work', work.id, work.title, '');
    db.write(d);
  }
  res.redirect(safeLocalPath(req.get('Referrer'), '/work/' + work.slug));
}
app.post('/work/:id/follow/remove', auth.requireLogin, csrf.protect, removeWorkFollow);
app.post('/work/:id/unfollow', auth.requireLogin, csrf.protect, removeWorkFollow);
app.post('/authors/:id/follow', auth.requireLogin, csrf.protect, (req, res) => {
  const d = db.read();
  const author = d.users.find((u) => u.id === req.params.id && u.authorProfile && u.authorProfile.status === 'approved');
  if (!author) return res.status(404).send('作者不存在');
  if (author.id === req.user.id) return res.redirect(safeLocalPath(req.get('Referrer'), '/profile'));
  d.authorFollows = d.authorFollows || [];
  if (!d.authorFollows.some((f) => f.userId === req.user.id && f.authorId === author.id)) {
    d.authorFollows.push({ userId: req.user.id, authorId: author.id, createdAt: Date.now() });
    logAudit(d, req, 'author.follow', 'user', author.id, author.email, '');
    db.write(d);
  }
  res.redirect(safeLocalPath(req.get('Referrer'), '/profile'));
});
function removeAuthorFollow(req, res) {
  const d = db.read();
  const author = d.users.find((u) => u.id === req.params.id);
  if (!author) return res.status(404).send('作者不存在');
  const before = (d.authorFollows || []).length;
  d.authorFollows = (d.authorFollows || []).filter((f) => !(f.userId === req.user.id && f.authorId === author.id));
  if (d.authorFollows.length !== before) {
    logAudit(d, req, 'author.unfollow', 'user', author.id, author.email, '');
    db.write(d);
  }
  res.redirect(safeLocalPath(req.get('Referrer'), '/profile'));
}
app.post('/authors/:id/follow/remove', auth.requireLogin, csrf.protect, removeAuthorFollow);
app.post('/authors/:id/unfollow', auth.requireLogin, csrf.protect, removeAuthorFollow);

// ---------- 评分 / 评价 ----------
app.post('/work/:id/review', auth.requireLogin, csrf.protect, (req, res) => {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.id);
  if (!work) return res.status(404).send('作品不存在');
  const rating = Math.max(1, Math.min(5, parseInt(req.body.rating, 10) || 5));
  // 一人一作品一评：已存在则更新
  let r = d.reviews.find((x) => x.userId === req.user.id && x.workId === work.id);
  if (r) { r.rating = rating; r.body = req.body.body || ''; r.createdAt = Date.now(); }
  else d.reviews.push({
    id: db.id(), userId: req.user.id, userName: req.user.name,
    workId: work.id, rating, body: req.body.body || '', createdAt: Date.now()
  });
  db.write(d);
  res.redirect('/work/' + work.slug + '#reviews');
});

// ---------- 支付（占位） ----------
app.get('/payment', (req, res) => res.render('payment'));

// ---------- 作者工作台 ----------
app.get('/author', auth.requireApprovedAuthor, (req, res) => {
  const d = db.read();
  const authorWorks = req.user.role === 'admin'
    ? d.works
    : d.works.filter((w) => w.authorId === req.user.id);
  const workStatsById = {};
  authorWorks.forEach((w) => { workStatsById[w.id] = workStats(d, w); });
  const publicAuthorWorkIds = new Set(authorWorks.filter(isPublicWork).map((w) => w.id));
  const publicAuthorChapterIds = new Set((d.chapters || [])
    .filter((c) => publicAuthorWorkIds.has(c.workId) && !c.hidden)
    .map((c) => c.id));
  const authorSummary = req.user.role === 'admin'
    ? {
      authorFollowerCount: req.user.authorStatus === 'approved' ? authorFollowerCount(d, req.user.id) : 0,
      totalWorkFollowers: authorWorks.filter(isPublicWork).reduce((sum, w) => sum + workStatsById[w.id].followers, 0),
      totalLibraryAdds: authorWorks.filter(isPublicWork).reduce((sum, w) => sum + workStatsById[w.id].libraryAdds, 0),
      totalReviews: authorWorks.filter(isPublicWork).reduce((sum, w) => sum + workStatsById[w.id].reviews, 0),
      reachedReaderCount: new Set((d.progress || []).filter((p) => publicAuthorChapterIds.has(p.chapterId)).map((p) => p.userId)).size,
      pendingRevisions: (d.contentRevisions || []).filter((r) => r.status === 'pending').length,
    }
    : authorMetrics(d, req.user.id);
  const pendingRevisionsByChapter = {};
  (d.contentRevisions || [])
    .filter((r) => r.status === 'pending')
    .forEach((r) => { pendingRevisionsByChapter[r.chapterId] = r; });
  res.render('author/dashboard', {
    works: authorWorks,
    chaptersOf: allChaptersOf,
    workStatsById,
    authorSummary,
    pendingRevisionsByChapter,
    availableTextLangs,
    availableAudioLangs,
    noindex: true,
  });
});

app.post('/author/work/:id/submit', auth.requireApprovedAuthor, csrf.protect, (req, res) => {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.id && authorOwnsWork(req.user, w));
  if (!work) return res.status(404).send('作品不存在或无权访问');
  const hasContent = d.chapters.some((c) => c.workId === work.id);
  if (!hasContent) return res.redirect('/author?error=no_content');
  work.status = 'pending_review';
  work.submittedAt = Date.now();
  work.reviewNote = '';
  logAudit(d, req, 'author.work.submit', 'work', work.id, work.title, `author=${req.user.email}`);
  db.write(d);
  res.redirect('/author');
});

app.get('/author/work/new', auth.requireApprovedAuthor, (req, res) => {
  res.render('author/work-new', {
    error: null,
    noindex: true,
    canUploadNovel: canAuthorUploadNovel(req.user),
    canUploadVideo: canAuthorUploadVideo(req.user),
  });
});

app.post('/author/work', auth.requireApprovedAuthor, upload.single('cover'), csrf.protect, persistUploadedMedia, (req, res) => {
  const d = db.read();
  const canNovel = canAuthorUploadNovel(req.user);
  const canVideo = canAuthorUploadVideo(req.user);
  const formCtx = { error: null, noindex: true, canUploadNovel: canNovel, canUploadVideo: canVideo };
  const { slug, genre } = req.body;
  const trimSlug = (slug || '').trim();
  const newLang = ['zh', 'ja', 'en'].includes(req.body.lang) ? req.body.lang : 'ja';
  const localized = workLocalizedFieldsFromBody(req.body, newLang);
  const title = primaryWorkText(localized.titleTexts, newLang);
  const synopsis = primaryWorkText(localized.synopsisTexts, newLang);
  if (!title || !trimSlug) return res.render('author/work-new', { ...formCtx, error: '标题和 slug 必填' });
  if (!/^[a-z0-9][a-z0-9\-_]*$/.test(trimSlug)) return res.render('author/work-new', { ...formCtx, error: 'slug 只能含小写字母、数字、连字符' });
  if (d.works.some((w) => w.slug === trimSlug)) return res.render('author/work-new', { ...formCtx, error: 'slug 已被占用，请换一个' });
  // 作品类型受作者权限约束：只能创建自己有权上传的类型
  const allowedTypes = [];
  if (canNovel) allowedTypes.push('novel');
  if (canVideo) allowedTypes.push('video');
  let type = req.body.type;
  if (!allowedTypes.includes(type)) type = allowedTypes[0] || 'novel';
  const coverDirect = req.body.coverUrl || '';
  const work = {
    id: db.id(),
    slug: trimSlug,
    type,
    title,
    titleTexts: localized.titleTexts,
    genre: genre || '',
    synopsis,
    synopsisTexts: localized.synopsisTexts,
    lang: newLang,
    cover: req.file ? (req.file.url || mediaStorage.localUrl(req.file)) : coverDirect,
    status: 'draft',
    authorId: req.user.id,
    authorName: req.user.name,
    createdAt: Date.now()
  };
  d.works.push(work);
  if (req.file) addAsset(d, req.file, `${title} 封面`, 'work', work.id);
  else if (coverDirect) addAssetUrl(d, 'image', coverDirect, `${title} 封面`, 'work', work.id);
  logAudit(d, req, 'author.work.create', 'work', work.id, work.title, `author=${req.user.email}`);
  db.write(d);
  res.redirect('/author');
});

app.get('/author/work/:id/edit', auth.requireApprovedAuthor, (req, res) => {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.id && authorOwnsWork(req.user, w));
  if (!work) return res.status(404).send('作品不存在或无权访问');
  if (!['draft', 'pending_review', 'serializing', 'completed'].includes(work.status)) return res.status(403).send('作品状态不支持作者直接修改');
  res.render('author/work-edit', { work, error: null, noindex: true });
});

app.post('/author/work/:id/edit', auth.requireApprovedAuthor, upload.single('cover'), csrf.protect, persistUploadedMedia, (req, res) => {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.id && authorOwnsWork(req.user, w));
  if (!work) return res.status(404).send('作品不存在或无权访问');
  if (!['draft', 'pending_review', 'serializing', 'completed'].includes(work.status)) return res.status(403).send('作品状态不支持作者直接修改');
  const { slug, genre } = req.body;
  const trimSlug = (slug || '').trim();
  const newLang = ['zh', 'ja', 'en'].includes(req.body.lang) ? req.body.lang : (work.lang || 'ja');
  const localized = workLocalizedFieldsFromBody(req.body, newLang, work);
  const title = primaryWorkText(localized.titleTexts, newLang);
  const synopsis = primaryWorkText(localized.synopsisTexts, newLang);
  if (!title || !trimSlug) return res.render('author/work-edit', { work, error: '标题和 slug 必填', noindex: true });
  if (!/^[a-z0-9][a-z0-9\-_]*$/.test(trimSlug)) return res.render('author/work-edit', { work, error: 'slug 只能含小写字母、数字、连字符', noindex: true });
  if (d.works.some((w) => w.slug === trimSlug && w.id !== work.id)) {
    return res.render('author/work-edit', { work, error: 'slug 已被其他作品占用', noindex: true });
  }
  work.title = title;
  work.titleTexts = localized.titleTexts;
  work.slug = trimSlug;
  work.genre = genre || '';
  work.synopsis = synopsis;
  work.synopsisTexts = localized.synopsisTexts;
  work.lang = newLang;
  if (req.file) {
    work.cover = req.file.url || mediaStorage.localUrl(req.file);
    addAsset(d, req.file, `${work.title} 封面`, 'work', work.id);
  } else if (req.body.coverUrl) {
    work.cover = req.body.coverUrl;
    addAssetUrl(d, 'image', req.body.coverUrl, `${work.title} 封面`, 'work', work.id);
  }
  if (work.status === 'pending_review') {
    work.status = 'draft';
    work.reviewNote = '作者编辑作品后退回草稿，请重新提交审核。';
  }
  work.updatedAt = Date.now();
  logAudit(d, req, 'author.work.update', 'work', work.id, work.title, `author=${req.user.email}`);
  db.write(d);
  res.redirect('/author');
});

app.post('/author/work/:id/delete', auth.requireApprovedAuthor, csrf.protect, (req, res) => {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.id && authorOwnsWork(req.user, w));
  if (!work) return res.status(404).send('作品不存在或无权访问');
  if (!['draft', 'pending_review', 'serializing', 'completed'].includes(work.status)) return res.status(403).send('作品状态不支持作者直接删除');
  const chapterIds = new Set(d.chapters.filter((c) => c.workId === work.id).map((c) => c.id));
  d.works = d.works.filter((w) => w.id !== work.id);
  d.chapters = d.chapters.filter((c) => c.workId !== work.id);
  d.reviews = d.reviews.filter((r) => r.workId !== work.id);
  d.library = d.library.filter((l) => l.workId !== work.id);
  d.progress = d.progress.filter((p) => !chapterIds.has(p.chapterId));
  logAudit(d, req, 'author.work.delete', 'work', work.id, work.title, `chapters=${chapterIds.size}`);
  db.write(d);
  res.redirect('/author');
});

app.get('/author/work/:id/chapter/new', auth.requireApprovedAuthor, (req, res) => {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.id && authorOwnsWork(req.user, w));
  if (!work) return res.status(404).send('作品不存在或无权访问');
  if (!['draft', 'pending_review', 'serializing', 'completed'].includes(work.status)) return res.status(403).send('作品状态不支持上传章节');
  res.render('author/chapter-new', { work, error: null, nextIndex: nextChapterIndex(work.id), canUploadNovel: canAuthorUploadNovel(req.user), canUploadVideo: canAuthorUploadVideo(req.user), noindex: true });
});

app.post('/author/work/:id/chapter',
  auth.requireApprovedAuthor,
  upload.fields([...AUDIO_UPLOAD_FIELDS, { name: 'audio', maxCount: 1 }, { name: 'video', maxCount: 1 }, { name: 'images', maxCount: 8 }]),
  validateAudioUploadRequest,
  csrf.protect,
  persistUploadedMedia,
  (req, res) => {
    const d = db.read();
    const work = d.works.find((w) => w.id === req.params.id && authorOwnsWork(req.user, w));
    if (!work) return res.status(404).send('作品不存在或无权访问');
    if (!['draft', 'pending_review', 'serializing', 'completed'].includes(work.status)) return res.status(403).send('作品状态不支持上传章节');
    const files = req.files || {};
    const canNovel = canAuthorUploadNovel(req.user);
    const canVideo = canAuthorUploadVideo(req.user);
    const texts = canNovel ? textBodyFromRequest(req.body, work.lang) : { zh: '', ja: '', en: '' };
    const text = canNovel ? primaryTextFromMap(texts, work.lang) : '';
    // 直传 URL（浏览器已把大文件直传 R2，表单回填公开 URL）；无则走 multer 文件
    const videoUrlDirect = canVideo ? (req.body.videoUrl || '') : '';
    const imageUrlsDirect = canNovel ? [].concat(req.body.imageUrls || []).filter(Boolean) : [];
    const audioUrls = canNovel ? audioUrlsFromRequest(req) : { zh: '', ja: '', en: '' };
    const hasAudio = canNovel && Object.values(audioUrls).some(Boolean);
    const hasVideo = canVideo && (!!files.video || !!videoUrlDirect);
    if (!canNovel && !hasVideo) {
      return res.render('author/chapter-new', { work, error: '视频作者需要上传短视频文件', nextIndex: chapterIndexFromBody(req.body.index, work.id), canUploadNovel: canNovel, canUploadVideo: canVideo, noindex: true });
    }
    if (!canVideo && (files.video || req.body.videoUrl)) {
      return res.render('author/chapter-new', { work, error: '当前作者类型不能上传视频', nextIndex: chapterIndexFromBody(req.body.index, work.id), canUploadNovel: canNovel, canUploadVideo: canVideo, noindex: true });
    }
    if (!canNovel && (hasTextInRequest(req.body) || files.audio || hasAudioInRequest(req) || files.images || req.body.audioUrl)) {
      return res.render('author/chapter-new', { work, error: '当前作者类型不能上传小说/有声内容', nextIndex: chapterIndexFromBody(req.body.index, work.id), canUploadNovel: canNovel, canUploadVideo: canVideo, noindex: true });
    }
    const title = req.body.title || '未命名内容';
    const audioUrl = primaryAudioUrl(audioUrls, work.lang);
    const videoUrl = files.video ? (files.video[0].url || mediaStorage.localUrl(files.video[0])) : videoUrlDirect;
    const imageUrls = canNovel
      ? (files.images ? files.images.map((f) => f.url || mediaStorage.localUrl(f)) : imageUrlsDirect)
      : [];
    const chapter = {
      id: db.id(),
      workId: work.id,
      index: chapterIndexFromBody(req.body.index, work.id),
      title,
      access: 'FREE',
      variants: { text, texts, audioUrl, audioUrls, videoUrl, imageUrls },
      authorId: req.user.id,
      createdAt: Date.now()
    };
    d.chapters.push(chapter);
    if (work.status === 'pending_review') {
      work.status = 'draft';
      work.reviewNote = '作者更新内容后退回草稿，请重新提交审核。';
    }
    addAudioAssetsFromRequest(d, req, chapter.title, 'chapter', chapter.id);
    if (files.video) addAsset(d, files.video[0], `${chapter.title} 视频`, 'chapter', chapter.id);
    else if (videoUrlDirect) addAssetUrl(d, 'video', videoUrlDirect, `${chapter.title} 视频`, 'chapter', chapter.id);
    if (canNovel && files.images) files.images.forEach((f, i) => addAsset(d, f, `${chapter.title} 配图 ${i + 1}`, 'chapter', chapter.id));
    else if (canNovel && imageUrlsDirect.length) imageUrlsDirect.forEach((u, i) => addAssetUrl(d, 'image', u, `${chapter.title} 配图 ${i + 1}`, 'chapter', chapter.id));
    logAudit(d, req, 'author.chapter.create', 'chapter', chapter.id, chapter.title, `work=${work.title}`);
    db.write(d);
    res.redirect('/author');
  });

app.get('/author/chapter/:id/edit', auth.requireApprovedAuthor, (req, res) => {
  const d = db.read();
  const ch = d.chapters.find((c) => c.id === req.params.id);
  if (!ch) return res.status(404).send('章节不存在');
  const work = d.works.find((w) => w.id === ch.workId && authorOwnsWork(req.user, w));
  if (!work) return res.status(404).send('作品不存在或无权访问');
  if (!['draft', 'pending_review', 'serializing', 'completed'].includes(work.status)) return res.status(403).send('作品状态不支持编辑章节');
  const editingPublished = ['serializing', 'completed'].includes(work.status);
  const existingRevision = editingPublished
    ? ((d.contentRevisions || []).find((r) => r.chapterId === ch.id && r.authorId === req.user.id && r.status === 'pending') || null)
    : null;
  const formChapter = existingRevision
    ? {
        ...ch,
        title: existingRevision.patch.title || ch.title,
        index: !isNaN(existingRevision.patch.index) ? existingRevision.patch.index : ch.index,
        variants: {
          ...(ch.variants || {}),
          text: existingRevision.patch.text !== undefined ? existingRevision.patch.text : ch.variants.text,
          texts: existingRevision.patch.texts || ch.variants.texts,
          audioUrl: existingRevision.patch.audioUrl !== undefined ? existingRevision.patch.audioUrl : ch.variants.audioUrl,
          audioUrls: existingRevision.patch.audioUrls || ch.variants.audioUrls,
          videoUrl: existingRevision.patch.videoUrl !== undefined ? existingRevision.patch.videoUrl : ch.variants.videoUrl,
          imageUrls: Array.isArray(existingRevision.patch.imageUrls) ? existingRevision.patch.imageUrls : ch.variants.imageUrls,
        },
      }
    : ch;
  res.render('author/chapter-edit', {
    work,
    ch: formChapter,
    audioUrls: audioMapForChapter(formChapter),
    editingPublished,
    existingRevision,
    error: null,
    canUploadNovel: canAuthorUploadNovel(req.user),
    canUploadVideo: canAuthorUploadVideo(req.user),
    noindex: true
  });
});

app.get('/author/chapter/:id/audio-timeline', auth.requireApprovedAuthor, (req, res) => {
  const d = db.read();
  const ch = d.chapters.find((c) => c.id === req.params.id);
  if (!ch) return res.status(404).send('章节不存在');
  const work = d.works.find((w) => w.id === ch.workId && authorOwnsWork(req.user, w));
  if (!work) return res.status(404).send('作品不存在或无权访问');

  const texts = textMapForChapter(ch);
  const audioUrls = audioMapForChapter(ch);
  const availableLangs = CONTENT_LANGS.filter((lang) => texts[lang] && audioUrls[lang]);
  if (!availableLangs.length) {
    return res.status(400).send('需要先上传同一语言的正文和音频');
  }
  const requestedLang = CONTENT_LANGS.includes(req.query.lang) ? req.query.lang : '';
  const lang = availableLangs.includes(requestedLang) ? requestedLang : availableLangs[0];
  const blocks = audioTimeline.markdownBlocks(texts[lang]);
  const savedTimeline = audioTimeline.timelineForChapter(ch, lang);
  const timelineCurrent = audioTimeline.isTimelineCurrent(savedTimeline, texts[lang], audioUrls[lang]);

  res.render('author/audio-timeline', {
    work,
    ch,
    lang,
    availableLangs,
    contentLangLabels: CONTENT_LANG_LABELS,
    audioUrl: audioUrls[lang],
    blocks,
    timeline: timelineCurrent ? savedTimeline : null,
    timelineStale: !!savedTimeline && !timelineCurrent,
    saved: req.query.saved === '1',
    error: null,
    noindex: true,
  });
});

app.post('/author/chapter/:id/audio-timeline', auth.requireApprovedAuthor, csrf.protect, (req, res) => {
  const d = db.read();
  const ch = d.chapters.find((c) => c.id === req.params.id);
  if (!ch) return res.status(404).send('章节不存在');
  const work = d.works.find((w) => w.id === ch.workId && authorOwnsWork(req.user, w));
  if (!work) return res.status(404).send('作品不存在或无权访问');

  const lang = CONTENT_LANGS.includes(req.body.lang) ? req.body.lang : '';
  const texts = textMapForChapter(ch);
  const audioUrls = audioMapForChapter(ch);
  if (!lang || !texts[lang] || !audioUrls[lang]) return res.status(400).send('语言正文或音频不存在');

  try {
    const blocks = audioTimeline.markdownBlocks(texts[lang]);
    const parsed = JSON.parse(req.body.cuesJson || '[]');
    const cues = audioTimeline.validateCues(parsed, blocks);
    ch.variants.audioCues = ch.variants.audioCues || {};
    ch.variants.audioCues[lang] = {
      sourceTextHash: audioTimeline.hashText(texts[lang]),
      audioUrl: audioUrls[lang],
      cues,
      updatedAt: Date.now(),
      updatedBy: req.user.id,
    };
    ch.updatedAt = Date.now();
    logAudit(d, req, 'author.audioTimeline.update', 'chapter', ch.id, ch.title, `lang=${lang}; cues=${cues.length}`);
    db.write(d);
    res.redirect(`/author/chapter/${ch.id}/audio-timeline?lang=${lang}&saved=1`);
  } catch (err) {
    res.status(400).send(err.message || '时间轴保存失败');
  }
});

app.post('/author/chapter/:id/edit',
  auth.requireApprovedAuthor,
  upload.fields([...AUDIO_UPLOAD_FIELDS, { name: 'audio', maxCount: 1 }, { name: 'video', maxCount: 1 }, { name: 'images', maxCount: 8 }]),
  validateAudioUploadRequest,
  csrf.protect,
  persistUploadedMedia,
  (req, res) => {
    const d = db.read();
    const ch = d.chapters.find((c) => c.id === req.params.id);
    if (!ch) return res.status(404).send('章节不存在');
    const work = d.works.find((w) => w.id === ch.workId && authorOwnsWork(req.user, w));
    if (!work) return res.status(404).send('作品不存在或无权访问');
    if (!['draft', 'pending_review', 'serializing', 'completed'].includes(work.status)) return res.status(403).send('作品状态不支持编辑章节');

    const canNovel = canAuthorUploadNovel(req.user);
    const canVideo = canAuthorUploadVideo(req.user);
    const files = req.files || {};
    const { title, index, clearVideo, clearImages } = req.body;
    const editingPublished = ['serializing', 'completed'].includes(work.status);
    const existingRevision = editingPublished
      ? ((d.contentRevisions || []).find((r) => r.chapterId === ch.id && r.authorId === req.user.id && r.status === 'pending') || null)
      : null;
    const renderEditError = (error) => res.render('author/chapter-edit', {
      work,
      ch,
      audioUrls: audioMapForChapter(ch),
      editingPublished,
      existingRevision,
      error,
      canUploadNovel: canNovel,
      canUploadVideo: canVideo,
      noindex: true,
    });
    if (!title) {
      return renderEditError('标题必填');
    }
    if (!canVideo && (files.video || req.body.videoUrl)) {
      return renderEditError('当前作者类型不能上传视频');
    }
    if (!canNovel && (hasTextInRequest(req.body) || files.audio || hasAudioInRequest(req) || req.body.audioUrl || files.images || CONTENT_LANGS.some((lang) => req.body[`clearAudio_${lang}`] === '1') || clearImages === '1')) {
      return renderEditError('当前作者类型不能编辑小说/有声内容');
    }

    if (editingPublished) {
      const parsedIndex = parseInt(index, 10);
      const texts = canNovel ? textBodyFromRequest(req.body, work.lang) : ((ch.variants && ch.variants.texts) || {});
      const revisionAudioUrls = canNovel ? audioUrlsFromRequest(req, audioMapForChapter(ch)) : audioMapForChapter(ch);
      const baseImageUrls = Array.isArray(ch.variants.imageUrls) ? ch.variants.imageUrls.slice() : [];
      const appendedImageUrls = canNovel && files.images && files.images.length
        ? files.images.map((f) => f.url || mediaStorage.localUrl(f))
        : [];
      const imageUrls = canNovel
        ? (clearImages === '1' ? [] : baseImageUrls.concat(appendedImageUrls))
        : baseImageUrls;
      const videoUrl = canVideo && files.video
        ? (files.video[0].url || mediaStorage.localUrl(files.video[0]))
        : (canVideo && req.body.videoUrl ? req.body.videoUrl : (canVideo && clearVideo === '1' ? '' : ch.variants.videoUrl));
      const revision = {
        id: db.id(),
        authorId: req.user.id,
        authorName: req.user.name,
        workId: work.id,
        chapterId: ch.id,
        status: 'pending',
        note: (req.body.note || '').trim(),
        patch: {
          title,
          index: isNaN(parsedIndex) ? ch.index : parsedIndex,
          text: canNovel ? primaryTextFromMap(texts, work.lang) : ch.variants.text,
          texts,
          audioUrl: primaryAudioUrl(revisionAudioUrls, work.lang),
          audioUrls: revisionAudioUrls,
          videoUrl,
          imageUrls,
        },
        createdAt: Date.now(),
      };
      d.contentRevisions = (d.contentRevisions || []).filter((r) => !(r.chapterId === ch.id && r.authorId === req.user.id && r.status === 'pending'));
      d.contentRevisions.unshift(revision);
      if (canNovel) addAudioAssetsFromRequest(d, req, `${ch.title} 改稿`, 'revision', revision.id);
      if (canVideo && files.video) addAsset(d, files.video[0], `${ch.title} 改稿视频`, 'revision', revision.id);
      else if (canVideo && req.body.videoUrl) addAssetUrl(d, 'video', req.body.videoUrl, `${ch.title} 改稿视频`, 'revision', revision.id);
      if (canNovel && files.images) files.images.forEach((f, i) => addAsset(d, f, `${ch.title} 改稿配图 ${i + 1}`, 'revision', revision.id));
      logAudit(d, req, 'author.revision.submit', 'contentRevision', revision.id, ch.title, `work=${work.title}; source=edit`);
      db.write(d);
      return res.redirect('/author');
    }

    ch.title = title;
    const parsedIndex = parseInt(index, 10);
    if (!isNaN(parsedIndex)) ch.index = parsedIndex;
    if (canNovel) {
      const texts = textBodyFromRequest(req.body, work.lang);
      ch.variants.texts = texts;
      ch.variants.text = primaryTextFromMap(texts, work.lang);
    }
    if (canNovel) {
      ch.variants.audioUrls = audioUrlsFromRequest(req, audioMapForChapter(ch));
      ch.variants.audioUrl = primaryAudioUrl(ch.variants.audioUrls, work.lang);
      addAudioAssetsFromRequest(d, req, ch.title, 'chapter', ch.id);
    }
    if (canVideo && files.video) {
      ch.variants.videoUrl = files.video[0].url || mediaStorage.localUrl(files.video[0]);
      addAsset(d, files.video[0], `${ch.title} 视频`, 'chapter', ch.id);
    } else if (canVideo && req.body.videoUrl) {
      ch.variants.videoUrl = req.body.videoUrl;
      addAssetUrl(d, 'video', req.body.videoUrl, `${ch.title} 视频`, 'chapter', ch.id);
    } else if (canVideo && clearVideo === '1') ch.variants.videoUrl = '';
    if (!Array.isArray(ch.variants.imageUrls)) ch.variants.imageUrls = [];
    if (canNovel && clearImages === '1') ch.variants.imageUrls = [];
    if (canNovel && files.images && files.images.length) {
      const urls = files.images.map((f) => f.url || mediaStorage.localUrl(f));
      ch.variants.imageUrls = ch.variants.imageUrls.concat(urls);
      files.images.forEach((f, i) => addAsset(d, f, `${ch.title} 配图 ${i + 1}`, 'chapter', ch.id));
    }
    if (work.status === 'pending_review') {
      work.status = 'draft';
      work.reviewNote = '作者编辑内容后退回草稿，请重新提交审核。';
    }
    ch.updatedAt = Date.now();
    work.updatedAt = Date.now();
    logAudit(d, req, 'author.chapter.update', 'chapter', ch.id, ch.title, `work=${work.title}`);
    db.write(d);
    res.redirect('/author');
  });

app.post('/author/chapter/:id/delete', auth.requireApprovedAuthor, csrf.protect, (req, res) => {
  const d = db.read();
  const ch = d.chapters.find((c) => c.id === req.params.id);
  if (!ch) return res.status(404).send('章节不存在');
  const work = d.works.find((w) => w.id === ch.workId && authorOwnsWork(req.user, w));
  if (!work) return res.status(404).send('作品不存在或无权访问');
  if (!['draft', 'pending_review', 'serializing', 'completed'].includes(work.status)) return res.status(403).send('作品状态不支持删除章节');
  d.chapters = d.chapters.filter((c) => c.id !== ch.id);
  d.progress = d.progress.filter((p) => p.chapterId !== ch.id);
  if (work.status === 'pending_review') {
    work.status = 'draft';
    work.reviewNote = '作者删除内容后退回草稿，请重新提交审核。';
  }
  work.updatedAt = Date.now();
  logAudit(d, req, 'author.chapter.delete', 'chapter', ch.id, ch.title, `work=${work.title}`);
  db.write(d);
  res.redirect('/author');
});

app.get('/author/chapter/:id/revision/new', auth.requireApprovedAuthor, (req, res) => {
  res.redirect(`/author/chapter/${req.params.id}/edit`);
});

app.post('/author/chapter/:id/revision',
  auth.requireApprovedAuthor,
  upload.fields([...AUDIO_UPLOAD_FIELDS, { name: 'audio', maxCount: 1 }, { name: 'video', maxCount: 1 }, { name: 'images', maxCount: 8 }]),
  validateAudioUploadRequest,
  csrf.protect,
  persistUploadedMedia,
  (req, res) => {
    const d = db.read();
    const ch = d.chapters.find((c) => c.id === req.params.id);
    if (!ch) return res.status(404).send('章节不存在');
    const work = d.works.find((w) => w.id === ch.workId && authorOwnsWork(req.user, w));
    if (!work) return res.status(404).send('作品不存在或无权访问');
    if (!['serializing', 'completed'].includes(work.status)) return res.status(403).send('只有已发布内容需要提交改稿申请');

    const files = req.files || {};
    const canNovel = canAuthorUploadNovel(req.user);
    const canVideo = canAuthorUploadVideo(req.user);
    const title = (req.body.title || '').trim();
    if (!title) {
      return res.render('author/revision-new', { work, ch, existing: null, error: '标题必填', canUploadNovel: canNovel, canUploadVideo: canVideo, noindex: true });
    }
    if (!canVideo && files.video) {
      return res.render('author/revision-new', { work, ch, existing: null, error: '当前作者类型不能上传视频', canUploadNovel: canNovel, canUploadVideo: canVideo, noindex: true });
    }
    if (!canNovel && (hasTextInRequest(req.body) || files.audio || hasAudioInRequest(req) || files.images)) {
      return res.render('author/revision-new', { work, ch, existing: null, error: '当前作者类型不能提交小说/有声改稿', canUploadNovel: canNovel, canUploadVideo: canVideo, noindex: true });
    }
    const texts = canNovel ? textBodyFromRequest(req.body, work.lang) : (ch.variants.texts || {});

    const revisionAudioUrls = canNovel ? audioUrlsFromRequest(req, audioMapForChapter(ch)) : audioMapForChapter(ch);
    const revision = {
      id: db.id(),
      authorId: req.user.id,
      authorName: req.user.name,
      workId: work.id,
      chapterId: ch.id,
      status: 'pending',
      note: (req.body.note || '').trim(),
      patch: {
        title,
        index: parseInt(req.body.index, 10),
        text: canNovel ? primaryTextFromMap(texts, work.lang) : ch.variants.text,
        texts,
        audioUrl: primaryAudioUrl(revisionAudioUrls, work.lang),
        audioUrls: revisionAudioUrls,
        videoUrl: canVideo && files.video ? (files.video[0].url || mediaStorage.localUrl(files.video[0])) : ch.variants.videoUrl,
        imageUrls: canNovel && files.images && files.images.length
          ? files.images.map((f) => f.url || mediaStorage.localUrl(f))
          : (ch.variants.imageUrls || [])
      },
      createdAt: Date.now()
    };
    d.contentRevisions = (d.contentRevisions || []).filter((r) => !(r.chapterId === ch.id && r.authorId === req.user.id && r.status === 'pending'));
    d.contentRevisions.unshift(revision);
    if (canNovel) addAudioAssetsFromRequest(d, req, `${ch.title} 改稿`, 'revision', revision.id);
    if (canVideo && files.video) addAsset(d, files.video[0], `${ch.title} 改稿视频`, 'revision', revision.id);
    if (canNovel && files.images) files.images.forEach((f, i) => addAsset(d, f, `${ch.title} 改稿配图 ${i + 1}`, 'revision', revision.id));
    logAudit(d, req, 'author.revision.submit', 'contentRevision', revision.id, ch.title, `work=${work.title}`);
    db.write(d);
    res.redirect('/author');
  });

// ---------- 后台 ----------
app.get('/admin', auth.requireAdmin, (req, res) => {
  const d = db.read();
  const allWorks = d.works || [];
  const allUsers = d.users || [];
  const pendingApps = (d.authorApplications || []).filter((a) => a.status === 'pending');
  const pendingWorks = allWorks.filter((w) => w.status === 'pending_review');

  res.render('admin/dashboard', {
    works: allWorks,
    chaptersOf: allChaptersOf,
    userCount: allUsers.length,
    pendingWorks,
    pendingApps,
    totalWorks: allWorks.length
  });
});
app.get('/admin/users', auth.requireAdmin, (req, res) => {
  const d = db.read();
  const q = String(req.query.q || '').trim().toLowerCase();
  const users = (d.users || [])
    .filter((u) => {
      if (!q) return true;
      return [u.email, u.name, u.id, u.inviteCode]
        .some((v) => String(v || '').toLowerCase().includes(q));
    })
    .map((u) => userAdminSummary(d, u))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  res.render('admin/users', {
    users,
    q: req.query.q || '',
    activeAdmins: activeAdminCount(d),
    msg: req.query.msg || null,
    error: req.query.error || null,
    noindex: true,
  });
});
app.post('/admin/users/:id/role', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const u = d.users.find((x) => x.id === req.params.id);
  const next = '/admin/users' + (req.body.q ? '?q=' + encodeURIComponent(req.body.q) : '');
  const role = ['admin', 'user'].includes(req.body.role) ? req.body.role : '';
  if (!u || !role) return res.redirect('/admin/users?error=user_not_found');
  if (u.role === 'admin' && role !== 'admin' && activeAdminCount(d) <= 1 && !u.suspended) {
    return res.redirect(next + (next.includes('?') ? '&' : '?') + 'error=last_admin_role');
  }
  const oldRole = u.role || 'user';
  u.role = role;
  u.updatedAt = Date.now();
  logAudit(d, req, 'user.role.update', 'user', u.id, u.email, `${oldRole} -> ${role}`);
  db.write(d);
  res.redirect(next + (next.includes('?') ? '&' : '?') + 'msg=role_updated');
});
app.post('/admin/users/:id/suspend', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const u = d.users.find((x) => x.id === req.params.id);
  const next = '/admin/users' + (req.body.q ? '?q=' + encodeURIComponent(req.body.q) : '');
  if (!u) return res.redirect('/admin/users?error=user_not_found');
  if (u.role === 'admin' && !u.suspended && activeAdminCount(d) <= 1) {
    return res.redirect(next + (next.includes('?') ? '&' : '?') + 'error=last_admin_suspend');
  }
  const reason = String(req.body.reason || '').trim().slice(0, 160);
  u.suspended = true;
  u.suspendedAt = Date.now();
  u.suspendedBy = req.user.id;
  u.suspendReason = reason;
  u.updatedAt = Date.now();
  logAudit(d, req, 'user.suspend', 'user', u.id, u.email, reason);
  db.write(d);
  res.redirect(next + (next.includes('?') ? '&' : '?') + 'msg=user_suspended');
});
app.post('/admin/users/:id/unsuspend', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const u = d.users.find((x) => x.id === req.params.id);
  const next = '/admin/users' + (req.body.q ? '?q=' + encodeURIComponent(req.body.q) : '');
  if (!u) return res.redirect('/admin/users?error=user_not_found');
  u.suspended = false;
  u.suspendedAt = null;
  u.suspendedBy = '';
  u.suspendReason = '';
  u.updatedAt = Date.now();
  logAudit(d, req, 'user.unsuspend', 'user', u.id, u.email, '');
  db.write(d);
  res.redirect(next + (next.includes('?') ? '&' : '?') + 'msg=user_unsuspended');
});
app.get('/admin/audit', auth.requireAdmin, (req, res) => {
  const logs = (db.read().auditLogs || []).slice(0, 200);
  res.render('admin/audit', { logs, noindex: true });
});
app.get('/admin/media', auth.requireAdmin, (req, res) => {
  const d = db.read();
  const assets = (d.assets || []).slice(0, 300);
  res.render('admin/media', { assets, error: null, noindex: true });
});
app.post('/admin/media', auth.requireAdmin, upload.single('asset'), csrf.protect, persistUploadedMedia, (req, res) => {
  const d = db.read();
  const assetUrl = req.body.assetUrl || '';
  if (!req.file && !assetUrl) return res.render('admin/media', { assets: d.assets || [], error: '请选择文件', noindex: true });
  const asset = req.file
    ? addAsset(d, req.file, req.body.title || '', 'media', '')
    : addAssetUrl(d, guessAssetType(assetUrl), assetUrl, req.body.title || '', 'media', '');
  logAudit(d, req, 'asset.create', 'asset', asset.id, asset.title, asset.url);
  db.write(d);
  res.redirect('/admin/media');
});
app.post('/admin/media/:id/delete', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const asset = (d.assets || []).find((a) => a.id === req.params.id);
  if (asset) {
    const stillUsed = (d.assets || []).some((a) => a.id !== asset.id && a.url === asset.url);
    d.assets = d.assets.filter((a) => a.id !== asset.id);
    if (!stillUsed) removeUploadedFile(asset.url);
    logAudit(d, req, 'asset.delete', 'asset', asset.id, asset.title || asset.originalName, asset.url);
    db.write(d);
  }
  res.redirect('/admin/media');
});
app.get('/admin/hero-images', auth.requireAdmin, (req, res) => {
  const d = db.read();
  res.render('admin/hero-images', { settings: d.siteSettings, error: null, msg: req.query.msg || null, noindex: true });
});
app.post('/admin/hero-text', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  d.siteSettings.heroText = {
    showTitle:    req.body.showTitle    === '1',
    showSubtitle: req.body.showSubtitle === '1',
    showButtons:  req.body.showButtons  === '1',
    align:        ['left','center','right'].includes(req.body.align) ? req.body.align : 'left',
    customTitle:    d.siteSettings.heroText && d.siteSettings.heroText.customTitle || '',
    customSubtitle: d.siteSettings.heroText && d.siteSettings.heroText.customSubtitle || '',
  };
  db.write(d);
  res.redirect('/admin/hero-images?msg=text_saved');
});
app.post('/admin/hero-images', auth.requireAdmin, upload.single('heroImage'), csrf.protect, persistUploadedMedia, (req, res) => {
  const d = db.read();
  if (!req.file) return res.render('admin/hero-images', { settings: d.siteSettings, error: '请选择图片文件', msg: null, noindex: true });
  const finalUrl = req.file.url || req.body.assetUrl || `/uploads/${req.file.filename}`;
  const titleTexts = localizedTextMapFromBody(req.body, 'title', 120);
  const subtitleTexts = localizedTextMapFromBody(req.body, 'subtitle', 300);
  const note = (req.body.note || '').trim().slice(0, 200);
  d.siteSettings.heroImages.push({
    id: db.id(),
    url: finalUrl,
    titleTexts,
    subtitleTexts,
    note,
    alt: pickLocalizedText(titleTexts, 'zh') || note,
    createdAt: Date.now()
  });
  logAudit(d, req, 'hero.image.add', 'siteSettings', 'hero', pickLocalizedText(titleTexts, 'zh') || note, finalUrl);
  db.write(d);
  res.redirect('/admin/hero-images?msg=uploaded');
});
app.post('/admin/hero-images/:id/edit', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const img = d.siteSettings.heroImages.find((x) => x.id === req.params.id);
  if (img) {
    img.titleTexts = localizedTextMapFromBody(req.body, 'title', 120);
    img.subtitleTexts = localizedTextMapFromBody(req.body, 'subtitle', 300);
    img.note = (req.body.note || '').trim().slice(0, 200);
    img.alt = pickLocalizedText(img.titleTexts, 'zh') || img.note || '';
    img.updatedAt = Date.now();
    logAudit(d, req, 'hero.image.update', 'siteSettings', 'hero', img.alt || img.id, img.url);
    db.write(d);
  }
  res.redirect('/admin/hero-images?msg=saved');
});
app.post('/admin/hero-images/active', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const idx = parseInt(req.body.index, 10);
  if (!isNaN(idx) && idx >= 0 && idx < d.siteSettings.heroImages.length) {
    d.siteSettings.heroImageIndex = idx;
    db.write(d);
  }
  res.redirect('/admin/hero-images?msg=saved');
});
app.post('/admin/hero-images/:id/delete', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const img = d.siteSettings.heroImages.find((x) => x.id === req.params.id);
  if (img) {
    d.siteSettings.heroImages = d.siteSettings.heroImages.filter((x) => x.id !== req.params.id);
    if (d.siteSettings.heroImageIndex >= d.siteSettings.heroImages.length) d.siteSettings.heroImageIndex = 0;
    removeUploadedFile(img.url);
    logAudit(d, req, 'hero.image.delete', 'siteSettings', 'hero', img.alt || '', img.url);
    db.write(d);
  }
  res.redirect('/admin/hero-images');
});

app.get('/admin/notifications', auth.requireAdmin, (req, res) => {
  const mails = (db.read().mailLogs || []).slice(0, 200);
  res.render('admin/notifications', { mails, noindex: true });
});
app.get('/admin/logs', auth.requireAdmin, (req, res) => {
  const file = path.join(db.DATA_DIR, 'logs', 'app.log');
  let lines = [];
  if (fs.existsSync(file)) lines = fs.readFileSync(file, 'utf-8').trim().split('\n').slice(-200).reverse();
  res.render('admin/logs', { lines, noindex: true });
});
app.get('/admin/monitor', auth.requireAdmin, (req, res) => {
  res.render('admin/monitor', { health: appHealth(), noindex: true });
});
app.get('/admin/authors', auth.requireAdmin, (req, res) => {
  const d = db.read();
  const applications = (d.authorApplications || []).map((a) => ({
    ...a,
    user: d.users.find((u) => u.id === a.userId) || null
  }));
  res.render('admin/authors', { applications, noindex: true });
});
app.get('/admin/content-review', auth.requireAdmin, (req, res) => {
  const d = db.read();
  res.render('admin/content-review', { items: authorReviewWorks(d), noindex: true });
});
app.get('/admin/revisions', auth.requireAdmin, (req, res) => {
  const d = db.read();
  res.render('admin/revisions', { items: revisionReviewItems(d), noindex: true });
});
app.post('/admin/content-review/:id/approve', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.id && w.authorId);
  if (work) {
    work.status = 'serializing';
    work.reviewedAt = Date.now();
    work.reviewedBy = req.user.id;
    work.reviewNote = (req.body.reviewNote || '').trim();
    work.updatedAt = Date.now();
    logAudit(d, req, 'author.work.approve', 'work', work.id, work.title, work.authorId);
    db.write(d);
  }
  res.redirect('/admin/content-review');
});
app.post('/admin/revisions/:id/approve', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const revision = (d.contentRevisions || []).find((r) => r.id === req.params.id);
  if (revision && revision.status === 'pending') {
    const ch = d.chapters.find((c) => c.id === revision.chapterId);
    const work = d.works.find((w) => w.id === revision.workId);
    if (ch && work) {
      ch.title = revision.patch.title || ch.title;
      if (!isNaN(revision.patch.index)) ch.index = revision.patch.index;
      ch.variants = ch.variants || {};
      if (revision.patch.texts) ch.variants.texts = revision.patch.texts;
      ch.variants.text = revision.patch.text !== undefined ? revision.patch.text : ch.variants.text;
      ch.variants.audioUrl = revision.patch.audioUrl !== undefined ? revision.patch.audioUrl : ch.variants.audioUrl;
      if (revision.patch.audioUrls) ch.variants.audioUrls = revision.patch.audioUrls;
      ch.variants.videoUrl = revision.patch.videoUrl !== undefined ? revision.patch.videoUrl : ch.variants.videoUrl;
      ch.variants.imageUrls = Array.isArray(revision.patch.imageUrls) ? revision.patch.imageUrls : (ch.variants.imageUrls || []);
      ch.updatedAt = Date.now();
      work.updatedAt = Date.now();
      revision.status = 'approved';
      revision.reviewedAt = Date.now();
      revision.reviewedBy = req.user.id;
      revision.reviewNote = (req.body.reviewNote || '').trim();
      logAudit(d, req, 'author.revision.approve', 'contentRevision', revision.id, ch.title, `work=${work.title}`);
      db.write(d);
    }
  }
  res.redirect('/admin/revisions');
});
app.post('/admin/revisions/:id/reject', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const revision = (d.contentRevisions || []).find((r) => r.id === req.params.id);
  if (revision && revision.status === 'pending') {
    revision.status = 'rejected';
    revision.reviewedAt = Date.now();
    revision.reviewedBy = req.user.id;
    revision.reviewNote = (req.body.reviewNote || '').trim() || '改稿暂未通过审核。';
    logAudit(d, req, 'author.revision.reject', 'contentRevision', revision.id, revision.chapterId, revision.reviewNote);
    db.write(d);
  }
  res.redirect('/admin/revisions');
});
app.post('/admin/content-review/:id/reject', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.id && w.authorId);
  if (work) {
    work.status = 'draft';
    work.reviewedAt = Date.now();
    work.reviewedBy = req.user.id;
    work.reviewNote = (req.body.reviewNote || '').trim() || '内容暂未通过审核。';
    work.updatedAt = Date.now();
    logAudit(d, req, 'author.work.reject', 'work', work.id, work.title, work.reviewNote);
    db.write(d);
  }
  res.redirect('/admin/content-review');
});
app.post('/admin/work/:id/unlist', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.id);
  if (work) {
    if (['serializing', 'completed'].includes(work.status)) work.previousStatus = work.status;
    work.status = 'unlisted';
    work.unlistedAt = Date.now();
    work.unlistedBy = req.user.id;
    work.updatedAt = Date.now();
    logAudit(d, req, 'work.unlist', 'work', work.id, work.title, req.body.reason || '');
    db.write(d);
  }
  res.redirect('/admin');
});
app.post('/admin/work/:id/restore', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.id);
  if (work && work.status === 'unlisted') {
    work.status = ['serializing', 'completed'].includes(work.previousStatus) ? work.previousStatus : 'serializing';
    work.restoredAt = Date.now();
    work.restoredBy = req.user.id;
    work.updatedAt = Date.now();
    logAudit(d, req, 'work.restore', 'work', work.id, work.title, `status=${work.status}`);
    db.write(d);
  }
  res.redirect('/admin');
});
app.post('/admin/chapter/:id/hide', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const ch = d.chapters.find((c) => c.id === req.params.id);
  if (ch) {
    ch.hidden = true;
    ch.hiddenAt = Date.now();
    ch.hiddenBy = req.user.id;
    ch.updatedAt = Date.now();
    logAudit(d, req, 'chapter.hide', 'chapter', ch.id, ch.title, req.body.reason || '');
    db.write(d);
  }
  res.redirect('/admin');
});
app.post('/admin/chapter/:id/restore', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const ch = d.chapters.find((c) => c.id === req.params.id);
  if (ch && ch.hidden) {
    ch.hidden = false;
    ch.restoredAt = Date.now();
    ch.restoredBy = req.user.id;
    ch.updatedAt = Date.now();
    logAudit(d, req, 'chapter.restore', 'chapter', ch.id, ch.title, '');
    db.write(d);
  }
  res.redirect('/admin');
});
app.post('/admin/authors/:id/approve', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const appItem = (d.authorApplications || []).find((a) => a.id === req.params.id);
  if (appItem) {
    appItem.status = 'approved';
    appItem.reviewedAt = Date.now();
    appItem.reviewedBy = req.user.id;
    appItem.reviewNote = (req.body.reviewNote || '').trim();
    const u = d.users.find((x) => x.id === appItem.userId);
    if (u) {
      u.authorProfile = {
        ...(u.authorProfile || {}),
        status: 'approved',
        authorType: appItem.authorType,
        genres: appItem.genres || [],
        ageRange: appItem.ageRange || '',
        displayName: appItem.displayName,
        bio: appItem.bio,
        sampleUrl: appItem.sampleUrl,
        applicationId: appItem.id,
        approvedAt: Date.now(),
        updatedAt: Date.now(),
      };
    }
    logAudit(d, req, 'creator.approve', 'authorApplication', appItem.id, appItem.displayName, appItem.userEmail);
    db.write(d);
  }
  res.redirect('/admin/authors');
});
app.post('/admin/authors/:id/reject', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const appItem = (d.authorApplications || []).find((a) => a.id === req.params.id);
  if (appItem) {
    appItem.status = 'rejected';
    appItem.reviewedAt = Date.now();
    appItem.reviewedBy = req.user.id;
    appItem.reviewNote = (req.body.reviewNote || '').trim();
    const u = d.users.find((x) => x.id === appItem.userId);
    if (u) {
      u.authorProfile = {
        ...(u.authorProfile || {}),
        status: 'rejected',
        applicationId: appItem.id,
        updatedAt: Date.now(),
      };
    }
    logAudit(d, req, 'creator.reject', 'authorApplication', appItem.id, appItem.displayName, appItem.reviewNote);
    db.write(d);
  }
  res.redirect('/admin/authors');
});
app.get('/admin/work/new', auth.requireAdmin, (req, res) => res.render('admin/work-new', { error: null }));
app.post('/admin/work', auth.requireAdmin, upload.single('cover'), csrf.protect, persistUploadedMedia, (req, res) => {
  const d = db.read();
  const { slug, genre, status, authorId, authorName } = req.body;
  const trimSlug = (slug || '').trim();
  const newLang = ['zh', 'ja', 'en'].includes(req.body.lang) ? req.body.lang : 'ja';
  const localized = workLocalizedFieldsFromBody(req.body, newLang);
  const title = primaryWorkText(localized.titleTexts, newLang);
  const synopsis = primaryWorkText(localized.synopsisTexts, newLang);
  if (!title || !trimSlug) return res.render('admin/work-new', { error: '标题和 slug 必填' });
  if (!/^[a-z0-9][a-z0-9\-_]*$/.test(trimSlug)) return res.render('admin/work-new', { error: 'slug 只能含小写字母、数字、连字符' });
  if (d.works.some((w) => w.slug === trimSlug)) return res.render('admin/work-new', { error: 'slug 已被占用，请换一个' });
  const coverDirect = req.body.coverUrl || '';
  const work = {
    id: db.id(), slug: trimSlug, type: ['novel', 'video'].includes(req.body.type) ? req.body.type : 'novel',
    title, titleTexts: localized.titleTexts, genre: genre || '', synopsis, synopsisTexts: localized.synopsisTexts,
    lang: newLang,
    cover: req.file ? (req.file.url || mediaStorage.localUrl(req.file)) : coverDirect,
    status: ['draft', 'serializing', 'completed', 'unlisted'].includes(status) ? status : 'draft',
    authorId: typeof authorId === 'string' ? authorId.trim() : '',
    authorName: typeof authorName === 'string' ? authorName.trim() : '',
    createdAt: Date.now()
  };
  d.works.push(work);
  if (req.file) addAsset(d, req.file, `${title} 封面`, 'work', work.id);
  else if (coverDirect) addAssetUrl(d, 'image', coverDirect, `${title} 封面`, 'work', work.id);
  logAudit(d, req, 'work.create', 'work', work.id, work.title, `slug=${work.slug}`);
  db.write(d);
  res.redirect(req.body.returnTo === 'edit' ? `/admin/work/${work.id}/edit` : '/admin');
});

app.get('/admin/work/:id/chapter/new', auth.requireAdmin, (req, res) => {
  const work = findWork(req.params.id);
  if (!work) return res.status(404).send('作品不存在');
  res.render('admin/chapter-new', { work, error: null, nextIndex: nextChapterIndex(work.id) });
});
app.post('/admin/work/:id/chapter', auth.requireAdmin,
  upload.fields([...AUDIO_UPLOAD_FIELDS, { name: 'audio', maxCount: 1 }, { name: 'video', maxCount: 1 }, { name: 'images', maxCount: 8 }]),
  validateAudioUploadRequest,
  csrf.protect,
  persistUploadedMedia,
  (req, res) => {
    const d = db.read();
    const work = d.works.find((w) => w.id === req.params.id);
    if (!work) return res.status(404).send('作品不存在');
    const { title, index, access } = req.body;
    const files = req.files || {};
    const texts = textBodyFromRequest(req.body, work.lang);
    const text = primaryTextFromMap(texts, work.lang);
    const videoUrlDirect = req.body.videoUrl || '';
    const imageUrlsDirect = [].concat(req.body.imageUrls || []).filter(Boolean);
    const audioUrls = audioUrlsFromRequest(req);
    const chapter = {
      id: db.id(), workId: work.id,
      index: chapterIndexFromBody(index, work.id),
      title: title || '未命名章节',
      access: ['FREE', 'LOGIN', 'PAID'].includes(access) ? access : 'FREE',
      variants: {
        text,
        texts,
        audioUrl: primaryAudioUrl(audioUrls, work.lang),
        audioUrls,
        videoUrl: files.video ? (files.video[0].url || mediaStorage.localUrl(files.video[0])) : videoUrlDirect,
        imageUrls: files.images ? files.images.map((f) => f.url || mediaStorage.localUrl(f)) : imageUrlsDirect
      },
      createdAt: Date.now()
    };
    d.chapters.push(chapter);
    addAudioAssetsFromRequest(d, req, chapter.title, 'chapter', chapter.id);
    if (files.video) addAsset(d, files.video[0], `${chapter.title} 视频`, 'chapter', chapter.id);
    else if (videoUrlDirect) addAssetUrl(d, 'video', videoUrlDirect, `${chapter.title} 视频`, 'chapter', chapter.id);
    if (files.images) files.images.forEach((f, i) => addAsset(d, f, `${chapter.title} 配图 ${i + 1}`, 'chapter', chapter.id));
    else if (imageUrlsDirect.length) imageUrlsDirect.forEach((u, i) => addAssetUrl(d, 'image', u, `${chapter.title} 配图 ${i + 1}`, 'chapter', chapter.id));
    logAudit(d, req, 'chapter.create', 'chapter', chapter.id, chapter.title, `work=${work.title}`);
    db.write(d);
    res.redirect('/admin');
  });

// 删除章节
app.post('/admin/chapter/:id/delete', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const ch = d.chapters.find((c) => c.id === req.params.id);
  d.chapters = d.chapters.filter((c) => c.id !== req.params.id);
  if (ch) logAudit(d, req, 'chapter.delete', 'chapter', ch.id, ch.title, '');
  db.write(d); res.redirect('/admin');
});

// 编辑章节
app.get('/admin/chapter/:id/edit', auth.requireAdmin, (req, res) => {
  const d = db.read();
  const ch = d.chapters.find((c) => c.id === req.params.id);
  if (!ch) return res.status(404).send('章节不存在');
  const work = d.works.find((w) => w.id === ch.workId);
  res.render('admin/chapter-edit', { work, ch, audioUrls: audioMapForChapter(ch), error: null });
});

app.post('/admin/chapter/:id/edit', auth.requireAdmin,
  upload.fields([...AUDIO_UPLOAD_FIELDS, { name: 'audio', maxCount: 1 }, { name: 'video', maxCount: 1 }, { name: 'images', maxCount: 8 }]),
  validateAudioUploadRequest,
  csrf.protect,
  persistUploadedMedia,
  (req, res) => {
    const d = db.read();
    const ch = d.chapters.find((c) => c.id === req.params.id);
    if (!ch) return res.status(404).send('章节不存在');
    const work = d.works.find((w) => w.id === ch.workId);
    const { title, index, access, clearVideo, clearImages } = req.body;
    const files = req.files || {};
    if (!title) return res.render('admin/chapter-edit', { work, ch, error: '章节标题必填' });
    ch.title = title;
    const parsedIndex = parseInt(index, 10);
    if (!isNaN(parsedIndex)) ch.index = parsedIndex;
    if (['FREE', 'LOGIN', 'PAID'].includes(access)) ch.access = access;
    const texts = textBodyFromRequest(req.body, work && work.lang);
    ch.variants.texts = texts;
    ch.variants.text = primaryTextFromMap(texts, work && work.lang);
    ch.variants.audioUrls = audioUrlsFromRequest(req, audioMapForChapter(ch));
    ch.variants.audioUrl = primaryAudioUrl(ch.variants.audioUrls, work && work.lang);
    addAudioAssetsFromRequest(d, req, ch.title, 'chapter', ch.id);
    if (files.video) {
      ch.variants.videoUrl = files.video[0].url || mediaStorage.localUrl(files.video[0]);
      addAsset(d, files.video[0], `${ch.title} 视频`, 'chapter', ch.id);
    }
    else if (req.body.videoUrl) {
      ch.variants.videoUrl = req.body.videoUrl;
      addAssetUrl(d, 'video', req.body.videoUrl, `${ch.title} 视频`, 'chapter', ch.id);
    }
    else if (clearVideo === '1') ch.variants.videoUrl = '';
    if (!Array.isArray(ch.variants.imageUrls)) ch.variants.imageUrls = [];
    if (clearImages === '1') ch.variants.imageUrls = [];
    if (files.images && files.images.length) {
      const urls = files.images.map((f) => f.url || mediaStorage.localUrl(f));
      ch.variants.imageUrls = ch.variants.imageUrls.concat(urls);
      files.images.forEach((f, i) => addAsset(d, f, `${ch.title} 配图 ${i + 1}`, 'chapter', ch.id));
    }
    ch.updatedAt = Date.now();
    logAudit(d, req, 'chapter.update', 'chapter', ch.id, ch.title, `work=${work ? work.title : ch.workId}`);
    db.write(d);
    res.redirect('/admin');
  });

// 编辑作品
app.get('/admin/work/:id/edit', auth.requireAdmin, (req, res) => {
  const work = findWork(req.params.id);
  if (!work) return res.status(404).send('作品不存在');
  res.render('admin/work-edit', { work, error: null });
});

app.post('/admin/work/:id/edit', auth.requireAdmin, upload.single('cover'), csrf.protect, persistUploadedMedia, (req, res) => {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.id);
  if (!work) return res.status(404).send('作品不存在');
  const { slug, genre, status } = req.body;
  const trimSlug = (slug || '').trim();
  const newLang = ['zh', 'ja', 'en'].includes(req.body.lang) ? req.body.lang : (work.lang || 'ja');
  const localized = workLocalizedFieldsFromBody(req.body, newLang, work);
  const title = primaryWorkText(localized.titleTexts, newLang);
  const synopsis = primaryWorkText(localized.synopsisTexts, newLang);
  if (!title || !trimSlug) return res.render('admin/work-edit', { work, error: '标题和 slug 必填' });
  if (!/^[a-z0-9][a-z0-9\-_]*$/.test(trimSlug)) return res.render('admin/work-edit', { work, error: 'slug 只能含小写字母、数字、连字符' });
  if (d.works.some((w) => w.slug === trimSlug && w.id !== work.id)) {
    return res.render('admin/work-edit', { work, error: 'slug 已被其他作品占用' });
  }
  work.title = title;
  work.titleTexts = localized.titleTexts;
  work.slug = trimSlug;
  work.genre = genre || '';
  work.synopsis = synopsis;
  work.synopsisTexts = localized.synopsisTexts;
  if (['draft', 'pending_review', 'serializing', 'completed', 'unlisted'].includes(status)) work.status = status;
  if (['novel', 'video'].includes(req.body.type)) work.type = req.body.type;
  work.lang = newLang;
  if (req.file) {
    work.cover = req.file.url || mediaStorage.localUrl(req.file);
    addAsset(d, req.file, `${work.title} 封面`, 'work', work.id);
  } else if (req.body.coverUrl) {
    work.cover = req.body.coverUrl;
    addAssetUrl(d, 'image', req.body.coverUrl, `${work.title} 封面`, 'work', work.id);
  }
  work.updatedAt = Date.now();
  logAudit(d, req, 'work.update', 'work', work.id, work.title, `status=${work.status}`);
  db.write(d);
  res.redirect('/admin');
});

// 删除作品（级联删除章节/评价/书架/进度）
app.post('/admin/work/:id/delete', auth.requireAdmin, csrf.protect, (req, res) => {
  const d = db.read();
  const work = d.works.find((w) => w.id === req.params.id);
  if (!work) return res.redirect('/admin');
  const chapterIds = new Set(d.chapters.filter((c) => c.workId === work.id).map((c) => c.id));
  d.works = d.works.filter((w) => w.id !== work.id);
  d.chapters = d.chapters.filter((c) => c.workId !== work.id);
  d.reviews = d.reviews.filter((r) => r.workId !== work.id);
  d.library = d.library.filter((l) => l.workId !== work.id);
  d.progress = d.progress.filter((p) => !chapterIds.has(p.chapterId));
  logAudit(d, req, 'work.delete', 'work', work.id, work.title, `chapters=${chapterIds.size}`);
  db.write(d);
  res.redirect('/admin');
});

// 上传类错误（类型被拒 / 超出 limits / multipart 畸形）都是客户端错误：
// 统一转成 4xx，并只回固定文案，不回显堆栈或服务器内部路径。
const UPLOAD_ERROR_RESPONSES = {
  LIMIT_FILE_SIZE: [413, '文件超过大小限制。'],
  LIMIT_UNEXPECTED_FILE: [400, '不支持的上传字段。'],
  LIMIT_FILE_COUNT: [400, '上传文件数量超出限制。'],
  LIMIT_PART_COUNT: [400, '上传内容超出限制。'],
  LIMIT_FIELD_KEY: [400, '上传字段名过长。'],
  LIMIT_FIELD_VALUE: [400, '上传字段内容过长。'],
  LIMIT_FIELD_COUNT: [400, '上传字段数量超出限制。'],
  MISSING_FIELD_NAME: [400, '上传字段缺少名称。'],
};
function uploadErrorResponse(err) {
  if (err && err.uploadStatus && err.uploadClientMessage) {
    return [err.uploadStatus, err.uploadClientMessage];
  }
  const mapped = err && err.code ? UPLOAD_ERROR_RESPONSES[err.code] : null;
  if (mapped) return mapped;
  return [400, '上传请求无效，请检查文件类型与大小。'];
}
app.use((err, req, res, next) => {
  metrics.lastErrorAt = Date.now();
  metrics.lastErrorMessage = err.message;
  appLog('error', err.message, { method: req.method, url: req.originalUrl, stack: err.stack });
  if (res.headersSent) return next(err);
  if (err && err.isUploadError && !err.syscall) {
    const [status, message] = uploadErrorResponse(err);
    return res.status(status).type('text/plain').send(message);
  }
  res.status(500).render('404', { pageTitle: '服务器错误' });
});

app.use((req, res) => res.status(404).render('404'));

if (require.main === module) {
  if (!process.env.SESSION_SECRET) {
    console.warn('WARNING: using the default development SESSION_SECRET makes sessions insecure; set the SESSION_SECRET environment variable.');
  }
  db.ready.then(() => {
    app.listen(PORT, () => {
      console.log(`内容平台 MVP 运行中： http://localhost:${PORT}`);
      const mode = registrationMode(db.read());
      if (mode === 'closed') console.log('首次注册尚未启用：请配置 ADMIN_SETUP_TOKEN 后重启。');
      else if (mode !== 'regular') console.log('首次启动：访问 /register 创建管理员账号。');
      console.log(`存储：${db.USE_POSTGRES ? 'Postgres' : 'JSON 文件'}；媒体：${mediaStorage.R2_ENABLED ? 'Cloudflare R2（图片/音频）' : '本地上传目录'}`);
    });
  }).catch((err) => {
    console.error('启动失败：数据库初始化失败', err);
    process.exit(1);
  });
}

module.exports = app;
