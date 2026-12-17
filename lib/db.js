// 极简状态存储：默认 JSON 文件；配置 DATABASE_URL 后使用 Postgres JSONB。
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const DATA_DIR = process.env.TEST_DB_FILE
  ? path.dirname(process.env.TEST_DB_FILE)
  : (process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const DB_FILE = process.env.TEST_DB_FILE || path.join(DATA_DIR, 'db.json');
const USE_POSTGRES = !!process.env.DATABASE_URL && !process.env.TEST_DB_FILE;
const STATE_ID = process.env.DB_STATE_ID || 'main';
const DISABLE_DEMO_CONTENT = process.env.DISABLE_DEMO_CONTENT === 'true';
const DEMO_WORK_ID = 'w_honnoji';
const DEMO_CHAPTER_IDS = new Set(['c_prologue', 'c_ch1', 'c_ch2']);

let pgPool = null;
let pgState = null;
let pgWriteQueue = Promise.resolve();

if (USE_POSTGRES) {
  const { Pool } = require('pg');
  pgPool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
    max: Number(process.env.DATABASE_POOL_MAX || 3),
  });
}

function clone(data) {
  return JSON.parse(JSON.stringify(data));
}

function ensure() {
  if (USE_POSTGRES) {
    if (!pgState) throw new Error('Postgres storage is not ready. Await db.ready before handling requests.');
    return;
  }
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    writeJsonAtomic(DB_FILE, seed());
  }
}

// 写入同目录的临时文件，完成后再切换，读者不会读到半份 JSON。
function writeJsonAtomic(file, data) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  const json = JSON.stringify(data, null, 2);
  try {
    fs.writeFileSync(tmp, json, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    throw err;
  }
}

function read() {
  if (USE_POSTGRES) {
    ensure();
    return normalize(clone(pgState));
  }
  ensure();
  return normalize(JSON.parse(fs.readFileSync(DB_FILE, 'utf-8')));
}

function write(db) {
  normalize(db);
  if (USE_POSTGRES) {
    ensure();
    pgState = clone(db);
    pgWriteQueue = pgWriteQueue.then(() => pgPool.query(
      `insert into app_state (id, data, updated_at)
       values ($1, $2::jsonb, now())
       on conflict (id) do update set data = excluded.data, updated_at = now()`,
      [STATE_ID, JSON.stringify(pgState)]
    ));
    pgWriteQueue.catch((err) => {
      console.error('Postgres write failed:', err);
    });
    return;
  }
  writeJsonAtomic(DB_FILE, db);
}

async function ensureAsync() {
  if (!USE_POSTGRES) {
    ensure();
    if (DISABLE_DEMO_CONTENT) {
      const data = read();
      if (removeDemoContent(data)) writeJsonAtomic(DB_FILE, data);
    }
    return;
  }
  await pgPool.query(`
    create table if not exists app_state (
      id text primary key,
      data jsonb not null,
      updated_at timestamptz not null default now()
    )
  `);
  const inserted = await pgPool.query(
    `insert into app_state (id, data)
     values ($1, $2::jsonb)
     on conflict (id) do nothing`,
    [STATE_ID, JSON.stringify(seed())]
  );
  const result = await pgPool.query('select data from app_state where id = $1', [STATE_ID]);
  pgState = normalize(result.rows[0] ? result.rows[0].data : seed());
  if (DISABLE_DEMO_CONTENT) removeDemoContent(pgState);
  if (inserted.rowCount === 0) {
    await pgPool.query(
      'update app_state set data = $2::jsonb, updated_at = now() where id = $1',
      [STATE_ID, JSON.stringify(pgState)]
    );
  }
}

async function flush() {
  await pgWriteQueue;
}

function id() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function normalize(data) {
  data.users = data.users || [];
  data.works = data.works || [];
  data.chapters = data.chapters || [];
  data.progress = data.progress || [];
  data.library = data.library || [];
  data.workFollows = data.workFollows || [];
  data.authorFollows = data.authorFollows || [];
  data.reviews = data.reviews || [];
  data.auditLogs = data.auditLogs || [];
  data.assets = data.assets || [];
  data.mailLogs = data.mailLogs || [];
  data.resetTokens = data.resetTokens || [];
  data.emailVerificationTokens = data.emailVerificationTokens || [];
  data.authorApplications = data.authorApplications || [];
  data.contentRevisions = data.contentRevisions || [];
  data.siteSettings = data.siteSettings || {};
  data.siteSettings.heroImages = data.siteSettings.heroImages || [];
  if (data.siteSettings.heroImageIndex === undefined) data.siteSettings.heroImageIndex = 0;
  data.siteSettings.heroText = data.siteSettings.heroText || {
    showTitle: true,
    showSubtitle: true,
    showButtons: true,
    align: 'left',
    customTitle: '',
    customSubtitle: '',
  };
  data.siteSettings.heroImages.forEach((img) => {
    img.titleTexts = img.titleTexts || {};
    img.subtitleTexts = img.subtitleTexts || {};
    ['zh', 'ja', 'en'].forEach((lang) => {
      img.titleTexts[lang] = img.titleTexts[lang] || '';
      img.subtitleTexts[lang] = img.subtitleTexts[lang] || '';
    });
    if (!img.titleTexts.zh && data.siteSettings.heroText.customTitle) img.titleTexts.zh = data.siteSettings.heroText.customTitle;
    if (!img.subtitleTexts.zh && data.siteSettings.heroText.customSubtitle) img.subtitleTexts.zh = data.siteSettings.heroText.customSubtitle;
    img.note = img.note || img.alt || '';
    img.alt = img.alt || img.titleTexts.zh || img.titleTexts.ja || img.titleTexts.en || img.note || '';
  });
  data.users.forEach((u) => {
    if (u.emailVerified === undefined) u.emailVerified = true;
    u.emailVerifiedAt = u.emailVerifiedAt || (u.emailVerified ? u.createdAt || Date.now() : null);
    u.suspended = !!u.suspended;
    u.suspendedAt = u.suspendedAt || null;
    u.suspendedBy = u.suspendedBy || '';
    u.suspendReason = u.suspendReason || '';
    if (!u.inviteCode) u.inviteCode = ('U' + u.id).replace(/[^a-z0-9]/gi, '').slice(0, 10).toUpperCase();
    u.profile = u.profile || {};
    u.profile.handle = u.profile.handle || '';
    u.profile.signature = u.profile.signature || '';
    u.profile.bio = u.profile.bio || '';
    u.profile.avatarTone = u.profile.avatarTone || 'gold';
    u.profile.bannerTone = u.profile.bannerTone || 'library';
    u.profile.favoriteGenres = Array.isArray(u.profile.favoriteGenres) ? u.profile.favoriteGenres : [];
    u.profile.readingMode = u.profile.readingMode || '';
    u.profile.readingGoal = u.profile.readingGoal || '';
    u.authorProfile = u.authorProfile || { status: 'none', authorType: '', genres: [], ageRange: '' };
    u.authorProfile.status = u.authorProfile.status || 'none';
    u.authorProfile.authorType = u.authorProfile.authorType || '';
    u.authorProfile.genres = Array.isArray(u.authorProfile.genres) ? u.authorProfile.genres : [];
    u.authorProfile.ageRange = u.authorProfile.ageRange || '';
    u.authorProfile.displayName = u.authorProfile.displayName || '';
    u.authorProfile.bio = u.authorProfile.bio || '';
    u.authorProfile.sampleUrl = u.authorProfile.sampleUrl || '';
  });
  data.chapters.forEach((c) => {
    c.hidden = !!c.hidden;
    c.hiddenAt = c.hiddenAt || null;
    c.hiddenBy = c.hiddenBy || '';
    c.variants = c.variants || {};
    c.variants.texts = c.variants.texts || {};
    if (c.variants.text && !Object.keys(c.variants.texts).some((lang) => c.variants.texts[lang])) {
      const work = data.works.find((w) => w.id === c.workId);
      const lang = work && ['zh', 'ja', 'en'].includes(work.lang) ? work.lang : 'ja';
      c.variants.texts[lang] = c.variants.text;
    }
    ['zh', 'ja', 'en'].forEach((lang) => {
      c.variants.texts[lang] = c.variants.texts[lang] || '';
    });
    c.variants.audioUrls = c.variants.audioUrls || {};
    if (c.variants.audioUrl && !['zh', 'ja', 'en'].some((lang) => c.variants.audioUrls[lang])) {
      const work = data.works.find((w) => w.id === c.workId);
      const lang = c.variants.audioLang || (work && ['zh', 'ja', 'en'].includes(work.lang) ? work.lang : 'ja');
      c.variants.audioUrls[lang] = c.variants.audioUrl;
    }
    ['zh', 'ja', 'en'].forEach((lang) => {
      c.variants.audioUrls[lang] = c.variants.audioUrls[lang] || '';
    });
    c.variants.text = c.variants.text || c.variants.texts.ja || c.variants.texts.zh || c.variants.texts.en || '';
    c.variants.imageUrls = c.variants.imageUrls || [];
  });
  // 派生属性：按 workId 聚合章节的音视频情况（与 scripts/migrate-categories.js 语义一致）
  const audioByWork = new Set();
  const videoByWork = new Set();
  data.chapters.forEach((c) => {
    if (c.variants && (c.variants.audioUrl || Object.values(c.variants.audioUrls || {}).some(Boolean))) audioByWork.add(c.workId);
    if (c.variants && c.variants.videoUrl) videoByWork.add(c.workId);
  });
  data.works.forEach((w) => {
    w.authorId = w.authorId || '';
    w.authorName = w.authorName || '';
    w.titleTexts = w.titleTexts || {};
    w.synopsisTexts = w.synopsisTexts || {};
    const lang = ['zh', 'ja', 'en'].includes(w.lang) ? w.lang : 'ja';
    if (w.title && !['zh', 'ja', 'en'].some((l) => w.titleTexts[l])) w.titleTexts[lang] = w.title;
    if (w.synopsis && !['zh', 'ja', 'en'].some((l) => w.synopsisTexts[l])) w.synopsisTexts[lang] = w.synopsis;
    ['zh', 'ja', 'en'].forEach((l) => {
      w.titleTexts[l] = w.titleTexts[l] || '';
      w.synopsisTexts[l] = w.synopsisTexts[l] || '';
    });
    w.title = w.title || w.titleTexts[lang] || w.titleTexts.zh || w.titleTexts.ja || w.titleTexts.en || '';
    w.synopsis = w.synopsis || w.synopsisTexts[lang] || w.synopsisTexts.zh || w.synopsisTexts.ja || w.synopsisTexts.en || '';
    // 顶层大分类：缺失或非法值默认 'novel'
    if (w.type !== 'novel' && w.type !== 'video') w.type = 'novel';
    // 派生属性：有声/视频降级为小说的属性，不再是独立分类
    w.hasAudio = audioByWork.has(w.id);
    w.hasVideo = videoByWork.has(w.id);
  });
  return data;
}

// 只清理仍为内置样例的作品；保留被运营修改、认领或新增章节的作品。
function removeDemoContent(data) {
  const work = data.works.find((w) => w.id === DEMO_WORK_ID);
  if (!work || work.slug !== 'honnoji' || work.updatedAt || work.authorId || work.authorName || work.cover) return false;
  const chapterIds = new Set();
  for (const chapter of data.chapters) {
    if (chapter.workId !== work.id) continue;
    if (!DEMO_CHAPTER_IDS.has(chapter.id) || chapter.updatedAt) return false;
    chapterIds.add(chapter.id);
  }

  data.works = data.works.filter((w) => w !== work);
  data.chapters = data.chapters.filter((chapter) => chapter.workId !== work.id);
  for (const key of ['library', 'reviews', 'workFollows', 'contentRevisions']) {
    data[key] = data[key].filter((entry) => entry.workId !== work.id);
  }
  data.progress = data.progress.filter((entry) => !chapterIds.has(entry.chapterId));
  return true;
}

function seed() {
  return {
    users: [], // {id,email,name,passHash,role,member:false,createdAt}
    ...(DISABLE_DEMO_CONTENT ? { works: [], chapters: [] } : demoContent()),
    // 进度：{userId, chapterId, variant, position, updatedAt}
    progress: [],
    // 书架：{userId, workId, createdAt}
    library: [],
    // 评分评价：{id, userId, userName, workId, rating(1-5), body, createdAt}
    reviews: [],
    // 后台审计日志：{id, actorId, actorName, action, targetType, targetId, targetLabel, details, createdAt}
    auditLogs: [],
    // 媒体库：{id,type,url,title,originalName,mime,size,linkedType,linkedId,createdAt}
    assets: [],
    // 本地通知/邮件日志：{id,to,subject,body,status,createdAt}
    mailLogs: [],
    // 找回密码 token：{token,userId,expiresAt,usedAt,createdAt}
    resetTokens: [],
    // 邮箱验证 token：{token,userId,email,expiresAt,usedAt,createdAt}
    emailVerificationTokens: []
  };
}

// 初始演示作品（故事 B）
function demoContent() {
  const workId = DEMO_WORK_ID;
  return {
    works: [
      {
        id: workId,
        slug: 'honnoji',
        title: '本能寺、化学で覆す',
        synopsis: '一个平庸理科生穿越成织田家打杂少年，用化学救下信长，改写国运。（演示作品）',
        cover: '', // /uploads/xxx 或留空走占位
        genre: 'history-time-travel',
        lang: 'ja',
        status: 'serializing',
        createdAt: Date.now()
      }
    ],
    chapters: [
      {
        id: 'c_prologue', workId, index: 0,
        title: '序章　誰にも見えなかった少年',
        access: 'FREE',
        variants: {
          text: '> 化学が好きで、歴史が好きで、星が好きだった。——只是这样，他就被叫做“变人”。\n\n小林拓真十八岁，又穷、又弱、又不起眼。\n\n全国「化学グランプリ」他拿了地区入选，全校第一个——可公告栏前没有一句真心祝贺。\n\n父亲嗜赌酗酒、早早去世；母亲打三份工，深夜冒雨归家累得说不出话。他最大的心愿，是让母亲不必再这么累，可十八岁的他什么都给不了。\n\n那一夜，他读到本能寺之变，对着流星轻声许愿：“如果能回到那时，救下织田信长就好了。”\n\n一觉醒来，耳边是战国营地的喧哗，有人喊他——“小竹弥七”。',
          audioUrl: '',
          videoUrl: ''
        },
        createdAt: Date.now()
      },
      {
        id: 'c_ch1', workId, index: 1,
        title: '第一章　本能寺が燃えるまで、あと七日',
        access: 'LOGIN',
        variants: {
          text: '（登录可见）量筒摔碎的脆响，是他听到的最后一个现代声音。\n\n再睁眼，是漏风的木屋、马粪与硝烟，和一双瘦小、满是火药灼痕的手。\n\n“上様这几日要入京……”“明智的人马往西去了……”\n\n他的血一下子凉了——天正十年六月二日，本能寺之变。还有七天。',
          audioUrl: '',
          videoUrl: ''
        },
        createdAt: Date.now()
      },
      {
        id: 'c_ch2', workId, index: 2,
        title: '第二章　水と灰から、火薬を作ってみせた',
        access: 'PAID',
        variants: {
          text: '（会员专属）“给我一天，我能从旧屋床下土里，把已经积出来的硝取出来。”满座哗然……',
          audioUrl: '',
          videoUrl: ''
        },
        createdAt: Date.now()
      }
    ],
  };
}

module.exports = {
  read,
  write,
  id,
  ensure,
  ensureAsync,
  flush,
  ready: ensureAsync(),
  DB_FILE: USE_POSTGRES ? 'postgres:app_state' : DB_FILE,
  DATA_DIR,
  USE_POSTGRES,
};
