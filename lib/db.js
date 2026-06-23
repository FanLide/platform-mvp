// 极简 JSON 文件存储（MVP 用；生产迁 Postgres，见 ../02-技术架构.md）
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.TEST_DB_FILE
  ? path.dirname(process.env.TEST_DB_FILE)
  : (process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const DB_FILE = process.env.TEST_DB_FILE || path.join(DATA_DIR, 'db.json');

function ensure() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify(seed(), null, 2));
  }
}

function read() {
  ensure();
  return normalize(JSON.parse(fs.readFileSync(DB_FILE, 'utf-8')));
}

function write(db) {
  normalize(db);
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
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
  data.reviews = data.reviews || [];
  data.auditLogs = data.auditLogs || [];
  data.assets = data.assets || [];
  data.mailLogs = data.mailLogs || [];
  data.resetTokens = data.resetTokens || [];
  data.authorApplications = data.authorApplications || [];
  data.contentRevisions = data.contentRevisions || [];
  data.users.forEach((u) => {
    if (!u.inviteCode) u.inviteCode = ('U' + u.id).replace(/[^a-z0-9]/gi, '').slice(0, 10).toUpperCase();
    u.authorProfile = u.authorProfile || { status: 'none', authorType: '', genres: [], ageRange: '' };
    u.authorProfile.status = u.authorProfile.status || 'none';
    u.authorProfile.authorType = u.authorProfile.authorType || '';
    u.authorProfile.genres = Array.isArray(u.authorProfile.genres) ? u.authorProfile.genres : [];
    u.authorProfile.ageRange = u.authorProfile.ageRange || '';
  });
  data.chapters.forEach((c) => {
    c.variants = c.variants || {};
    c.variants.imageUrls = c.variants.imageUrls || [];
  });
  data.works.forEach((w) => {
    w.authorId = w.authorId || '';
    w.authorName = w.authorName || '';
  });
  return data;
}

// 初始种子：一部演示作品（对接故事B），含 免费/登录/付费 三种访问级别
function seed() {
  const workId = 'w_honnoji';
  return {
    users: [], // {id,email,name,passHash,role,member:false,createdAt}
    works: [
      {
        id: workId,
        slug: 'honnoji',
        title: '本能寺、化学で覆す',
        synopsis: '一个平庸理科生穿越成织田家打杂少年，用化学救下信长，改写国运。（演示作品）',
        cover: '', // /uploads/xxx 或留空走占位
        genre: '历史穿越',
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
    resetTokens: []
  };
}

module.exports = { read, write, id, ensure, DB_FILE, DATA_DIR };
