'use strict';

// 必须在 require('../server') 之前设置，以便 db.js 读到正确路径
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-mvp-test-'));
process.env.DATA_DIR = testDir;
process.env.TEST_DB_FILE = path.join(testDir, 'db.json');
process.env.BASE_URL = 'https://platform.example';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const app = require('../server');

// ── 清理临时数据库 ──────────────────────────────────────────────
after(() => fs.rmSync(testDir, { recursive: true, force: true }));

// ── 辅助：从响应 set-cookie 提取 cookie 值 ──────────────────────
function cookieVal(res, name) {
  const cs = res.headers['set-cookie'] || [];
  const c  = cs.find(s => s.startsWith(name + '='));
  return c ? c.split('=')[1].split(';')[0] : '';
}

// ── 辅助：注册新用户并返回已登录的 agent + csrf token ───────────
let _seq = 0;
async function freshAgent(pw = 'pw-test-123') {
  const email = `u${++_seq}@mvptest.com`;
  const agent = request.agent(app);
  // 获取初始 CSRF token
  const r0 = await agent.get('/');
  const csrf0 = cookieVal(r0, 'csrf');
  // 注册（自动登录，同时刷新 csrf cookie）
  const r1 = await agent.post('/register').type('form')
    .send({ email, name: 'Tester', password: pw, next: '/', _csrf: csrf0 });
  // 取刷新后的 csrf（register 成功后 server 调用了 csrf.refresh）
  const csrf1 = cookieVal(r1, 'csrf') || csrf0;
  return { agent, email, pw, csrf: csrf1 };
}

async function freshAdminAgent() {
  const s = await freshAgent();
  const db = require('../lib/db');
  const data = db.read();
  const u = data.users.find((x) => x.email === s.email);
  u.role = 'admin';
  db.write(data);

  const r0 = await s.agent.get('/login');
  const csrf = cookieVal(r0, 'csrf') || s.csrf;
  const r1 = await s.agent.post('/login').type('form')
    .send({ email: s.email, password: s.pw, next: '/', _csrf: csrf });
  assert.equal(r1.status, 302);
  s.csrf = cookieVal(r1, 'csrf') || csrf;
  return s;
}

describe('语言切换', () => {
  it('保留本站页面及查询参数，拒绝站外或非本地返回地址', async () => {
    for (const [referrer, location] of [
      ['https://platform.example/audiobooks?page=2', '/audiobooks?page=2'],
      ['/shorts', '/shorts'],
      ['https://elsewhere.example/audiobooks', '/'],
      ['//elsewhere.example/audiobooks', '/'],
      ['/\\elsewhere.example/audiobooks', '/'],
      ['not a URL', '/'],
      [null, '/'],
    ]) {
      const req = request(app).get('/setlang/ja');
      if (referrer) req.set('Referer', referrer);
      const res = await req.expect(302).expect('Location', location);
      assert.equal(cookieVal(res, 'lang'), 'ja');
    }
  });
});

// ════════════════════════════════════════════════════════════════
// 1. 访问控制
// ════════════════════════════════════════════════════════════════
describe('访问控制', () => {
  it('FREE 章节 — 未登录可见正文', async () => {
    const res = await request(app).get('/chapter/c_prologue');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('id="reader-text"'), '应渲染 #reader-text 容器');
    assert.ok(!res.text.includes('paywall'),    '不应出现付费墙');
  });

  it('英语界面访问仅日语正文时显示语言回退提示', async () => {
    const res = await request(app).get('/chapter/c_prologue').set('Cookie', 'lang=en');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('There is no English text yet'), '应提示当前没有英语正文');
    assert.ok(res.text.includes('日本語'), '应提示当前显示的正文语言');
    assert.ok(!res.text.includes('contentLang='), '章节页不应提供独立正文语言切换');
  });

  it('LOGIN 章节 — 未登录显示登录提示', async () => {
    const res = await request(app).get('/chapter/c_ch1');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('paywall'),        '应出现付费墙');
    assert.ok(!res.text.includes('id="reader-text"'),   '不应渲染正文');
  });

  it('PAID 章节 — 未登录显示会员提示', async () => {
    const res = await request(app).get('/chapter/c_ch2');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('paywall'), '应出现付费墙');
  });

  it('LOGIN 章节 — 登录后可见正文', async () => {
    const { agent, email } = await freshAgent();
    const db = require('../lib/db');
    const data = db.read();
    const user = data.users.find((u) => u.email === email);
    user.emailVerified = true;
    user.emailVerifiedAt = Date.now();
    db.write(data);
    const res = await agent.get('/chapter/c_ch1');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('id="reader-text"'), '登录后应渲染正文');
    assert.ok(!res.text.includes('paywall'),    '不应出现付费墙');
  });
});

// ════════════════════════════════════════════════════════════════
// 2. 登录与安全
// ════════════════════════════════════════════════════════════════
describe('登录与安全', () => {
  it('无 CSRF token → 403', async () => {
    const res = await request(app).post('/login').type('form')
      .send({ email: 'a@a.com', password: '123' });
    assert.equal(res.status, 403);
  });

  it('错误密码 → 200 停留在登录页', async () => {
    const r0   = await request(app).get('/login');
    const csrf = cookieVal(r0, 'csrf');
    const res  = await request(app).post('/login')
      .set('Cookie', `csrf=${csrf}`).type('form')
      .send({ email: 'no@one.com', password: 'wrong', _csrf: csrf });
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('<form'), '应保留登录表单');
  });

  it('正确凭证 → 302 跳转首页', async () => {
    // 先注册一个账号
    const r0   = await request(app).get('/');
    const csrf0 = cookieVal(r0, 'csrf');
    await request(app).post('/register').set('Cookie', `csrf=${csrf0}`).type('form')
      .send({ email: 'ok@test.com', name: 'T', password: 'pass-ok', next: '/', _csrf: csrf0 });
    // 用正确凭证登录
    const r1   = await request(app).get('/login');
    const csrf1 = cookieVal(r1, 'csrf');
    const res  = await request(app).post('/login')
      .set('Cookie', `csrf=${csrf1}`).type('form')
      .send({ email: 'ok@test.com', password: 'pass-ok', next: '/', _csrf: csrf1 });
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, '/');
  });

  it('连续 5 次失败后第 6 次 → 429', async () => {
    const email = `rl-${Date.now()}@test.com`;
    let lastStatus;
    for (let i = 0; i < 6; i++) {
      const r0   = await request(app).get('/login');
      const csrf = cookieVal(r0, 'csrf');
      const res  = await request(app).post('/login')
        .set('Cookie', `csrf=${csrf}`).type('form')
        .send({ email, password: 'bad', _csrf: csrf });
      lastStatus = res.status;
    }
    assert.equal(lastStatus, 429, '第 6 次应触发限流');
  });
});

// ════════════════════════════════════════════════════════════════
// 3. 书架
// ════════════════════════════════════════════════════════════════
describe('书架', () => {
  let agent, csrf;

  before(async () => {
    const s = await freshAgent();
    const db = require('../lib/db');
    const data = db.read();
    const user = data.users.find((u) => u.email === s.email);
    user.emailVerified = true;
    user.emailVerifiedAt = Date.now();
    db.write(data);
    agent = s.agent;
    csrf  = s.csrf;
  });

  it('加入书架 → 302', async () => {
    const res = await agent.post('/library/w_honnoji').type('form').send({ _csrf: csrf });
    assert.equal(res.status, 302);
  });

  it('GET /library → 包含已收藏作品标题', async () => {
    const res = await agent.get('/library');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('本能寺'), '书架应显示已收藏作品');
  });

  it('移除书架 → 302', async () => {
    const res = await agent.post('/library/w_honnoji/remove').type('form').send({ _csrf: csrf });
    assert.equal(res.status, 302);
  });

  it('移除后 GET /library → 不含该作品链接', async () => {
    const res = await agent.get('/library');
    assert.equal(res.status, 200);
    assert.ok(!res.text.includes('href="/work/honnoji"'), '移除后不应在书架中看到该作品');
  });
});

// ════════════════════════════════════════════════════════════════
// 4. 文字阅读进度
// ════════════════════════════════════════════════════════════════
describe('文字阅读进度', () => {
  let agent, csrf;

  before(async () => {
    const s = await freshAgent();
    agent = s.agent;
    csrf  = s.csrf;
  });

  it('POST /api/progress → { ok: true }', async () => {
    const res = await agent.post('/api/progress')
      .set('X-CSRF-Token', csrf)
      .send({ chapterId: 'c_prologue', variant: 'text', position: 42 });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });
  });

  it('再次 GET 章节 → HTML 包含 data-resume="42"', async () => {
    const res = await agent.get('/chapter/c_prologue');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('data-resume="42"'), '应恢复已保存的进度值 42');
  });
});

// ════════════════════════════════════════════════════════════════
// 5. 评分与评价
// ════════════════════════════════════════════════════════════════
describe('评分与评价', () => {
  let agent, csrf;

  before(async () => {
    const s = await freshAgent();
    agent = s.agent;
    csrf  = s.csrf;
  });

  it('POST /work/:id/review → 302 到 #reviews 锚点', async () => {
    const res = await agent.post('/work/w_honnoji/review').type('form')
      .send({ rating: '4', body: '测试好评内容', _csrf: csrf });
    assert.equal(res.status, 302);
    assert.ok(res.headers.location.includes('#reviews'), '应重定向到 #reviews');
  });

  it('GET /work/:slug → 包含评价内容和星级', async () => {
    const res = await agent.get('/work/honnoji');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('测试好评内容'), '应显示评价正文');
    assert.ok(res.text.includes('★'),           '应显示星级');
  });
});

// ════════════════════════════════════════════════════════════════
// 6. 找回密码 / 通知日志
// ════════════════════════════════════════════════════════════════
describe('找回密码', () => {
  it('注册后生成邮箱验证 token，打开链接后标记为已验证', async () => {
    const email = `verify-${Date.now()}@test.com`;
    const password = 'verify-pass-123';

    let r0 = await request(app).get('/register');
    assert.equal(r0.status, 200);
    let csrf0 = cookieVal(r0, 'csrf');
    const registered = await request(app).post('/register').set('Cookie', `csrf=${csrf0}`).type('form')
      .send({ email, name: 'Verify User', password, next: '/', _csrf: csrf0 });
    assert.equal(registered.status, 302);
    assert.ok(registered.headers.location.startsWith('/verify-email-sent'), '注册后应跳到验证提示页');

    let data = require('../lib/db').read();
    const user = data.users.find((u) => u.email === email);
    assert.equal(user.emailVerified, false);
    const token = data.emailVerificationTokens.find((x) => x.userId === user.id && !x.usedAt);
    assert.ok(token, '应生成邮箱验证 token');
    assert.ok(data.mailLogs.some((m) => m.to === email && m.body.includes(token.token)), '通知日志应包含验证链接');

    const verified = await request(app).get('/verify-email/' + token.token);
    assert.equal(verified.status, 200);
    assert.ok(verified.text.includes('邮箱已验证'));

    data = require('../lib/db').read();
    const updated = data.users.find((u) => u.email === email);
    assert.equal(updated.emailVerified, true);
  });

  it('未验证用户在受限内容页可重新发送验证邮件', async () => {
    const s = await freshAgent();

    const paywall = await s.agent.get('/chapter/c_ch1');
    assert.equal(paywall.status, 200);
    assert.ok(paywall.text.includes('action="/email-verification/resend"'), '受限内容页应提交到重发接口');
    assert.ok(paywall.text.includes('name="redirect" value="verify-email-sent"'), '应重定向回验证提示页');

    let data = require('../lib/db').read();
    const user = data.users.find((u) => u.email === s.email);
    const beforeActive = data.emailVerificationTokens.filter((x) => x.userId === user.id && !x.usedAt).length;
    const beforeMailCount = data.mailLogs.filter((m) => m.to === s.email).length;

    const res = await s.agent.post('/email-verification/resend').type('form')
      .send({ _csrf: s.csrf, next: '/chapter/c_ch1', redirect: 'verify-email-sent' });
    assert.equal(res.status, 302);
    assert.ok(res.headers.location.startsWith('/verify-email-sent?resent=1'), '重发后应回到验证提示页');

    data = require('../lib/db').read();
    const activeTokens = data.emailVerificationTokens.filter((x) => x.userId === user.id && !x.usedAt);
    assert.equal(activeTokens.length, 1, '重发后应只有一个有效验证 token');
    assert.equal(beforeActive, 1, '注册后应有一个有效验证 token');
    assert.equal(data.mailLogs.filter((m) => m.to === s.email).length, beforeMailCount + 1, '重发应新增一条邮件日志');
    assert.ok(data.mailLogs.some((m) => m.to === s.email && m.body.includes(activeTokens[0].token)), '新邮件应包含新的验证 token');
  });

  it('申请重置后可用通知日志中的 token 修改密码', async () => {
    const email = `reset-${Date.now()}@test.com`;
    const password = 'old-pass-123';

    let r0 = await request(app).get('/');
    let csrf0 = cookieVal(r0, 'csrf');
    await request(app).post('/register').set('Cookie', `csrf=${csrf0}`).type('form')
      .send({ email, name: 'Reset User', password, next: '/', _csrf: csrf0 });

    r0 = await request(app).get('/forgot-password');
    csrf0 = cookieVal(r0, 'csrf');
    const forgot = await request(app).post('/forgot-password')
      .set('Cookie', `csrf=${csrf0}`).type('form')
      .send({ email, _csrf: csrf0 });
    assert.equal(forgot.status, 200);

    const data = require('../lib/db').read();
    const token = data.resetTokens.find((x) => x.userId === data.users.find((u) => u.email === email).id);
    assert.ok(token, '应生成 reset token');
    assert.ok(data.mailLogs.some((m) => m.to === email && m.body.includes(token.token)), '通知日志应包含重置链接');

    r0 = await request(app).get('/reset-password/' + token.token);
    csrf0 = cookieVal(r0, 'csrf');
    const reset = await request(app).post('/reset-password/' + token.token)
      .set('Cookie', `csrf=${csrf0}`).type('form')
      .send({ password: 'new-pass-123', _csrf: csrf0 });
    assert.equal(reset.status, 302);

    const r1 = await request(app).get('/login');
    const csrf1 = cookieVal(r1, 'csrf');
    const login = await request(app).post('/login')
      .set('Cookie', `csrf=${csrf1}`).type('form')
      .send({ email, password: 'new-pass-123', next: '/', _csrf: csrf1 });
    assert.equal(login.status, 302);
  });
});

// ════════════════════════════════════════════════════════════════
// 7. 基础监控
// ════════════════════════════════════════════════════════════════
describe('基础监控', () => {
  it('GET /healthz → 返回健康状态和数据规模', async () => {
    const res = await request(app).get('/healthz');
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(typeof res.body.uptimeSec, 'number');
    assert.equal(typeof res.body.storage.works, 'number');
    assert.equal(typeof res.body.storage.chapters, 'number');
  });

  it('GET /admin/monitor → 管理员可查看监控页', async () => {
    const { agent } = await freshAdminAgent();
    const res = await agent.get('/admin/monitor');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('后台 · 基础监控'));
    assert.ok(res.text.includes('请求统计'));
    assert.ok(res.text.includes('数据规模'));
  });
});

describe('后台用户管理', () => {
  it('管理员可搜索用户、晋升 admin、封禁并解封账号', async () => {
    const admin = await freshAdminAgent();
    const target = await freshAgent('managed-pass-123');

    let res = await admin.agent.get('/admin/users?q=' + encodeURIComponent(target.email));
    assert.equal(res.status, 200);
    assert.ok(res.text.includes(target.email));
    assert.ok(res.text.includes('用户管理'));

    res = await admin.agent.post('/admin/users/' + require('../lib/db').read().users.find((u) => u.email === target.email).id + '/role').type('form')
      .send({ role: 'admin', q: target.email, _csrf: admin.csrf });
    assert.equal(res.status, 302);

    let data = require('../lib/db').read();
    let targetUser = data.users.find((u) => u.email === target.email);
    assert.equal(targetUser.role, 'admin');

    res = await admin.agent.post('/admin/users/' + targetUser.id + '/suspend').type('form')
      .send({ reason: 'abuse check', q: target.email, _csrf: admin.csrf });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    targetUser = data.users.find((u) => u.email === target.email);
    assert.equal(targetUser.suspended, true);
    assert.equal(targetUser.suspendReason, 'abuse check');
    assert.ok(data.auditLogs.some((log) => log.action === 'user.suspend' && log.targetId === targetUser.id));

    res = await target.agent.get('/profile');
    assert.equal(res.status, 302);
    assert.ok(res.headers.location.startsWith('/login?next='));

    const loginPage = await request(app).get('/login');
    const csrf = cookieVal(loginPage, 'csrf');
    res = await request(app).post('/login').set('Cookie', `csrf=${csrf}`).type('form')
      .send({ email: target.email, password: 'managed-pass-123', next: '/', _csrf: csrf });
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('账号已被封禁'));

    res = await admin.agent.post('/admin/users/' + targetUser.id + '/unsuspend').type('form')
      .send({ q: target.email, _csrf: admin.csrf });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    targetUser = data.users.find((u) => u.email === target.email);
    assert.equal(targetUser.suspended, false);
  });

  it('不能降级或封禁最后一个有效管理员', async () => {
    const admin = await freshAdminAgent();
    const db = require('../lib/db');
    const data = db.read();
    data.users.forEach((u) => {
      u.role = u.email === admin.email ? 'admin' : 'user';
      u.suspended = false;
    });
    db.write(data);

    const adminUser = db.read().users.find((u) => u.email === admin.email);
    let res = await admin.agent.post('/admin/users/' + adminUser.id + '/role').type('form')
      .send({ role: 'user', _csrf: admin.csrf });
    assert.equal(res.status, 302);
    assert.ok(res.headers.location.includes('last_admin_role'));
    assert.equal(db.read().users.find((u) => u.id === adminUser.id).role, 'admin');

    res = await admin.agent.post('/admin/users/' + adminUser.id + '/suspend').type('form')
      .send({ reason: 'last admin', _csrf: admin.csrf });
    assert.equal(res.status, 302);
    assert.ok(res.headers.location.includes('last_admin_suspend'));
    assert.equal(db.read().users.find((u) => u.id === adminUser.id).suspended, false);
  });
});

describe('内容下架', () => {
  it('管理员可下架/恢复已发布作品，前台不可见', async () => {
    const admin = await freshAdminAgent();
    const db = require('../lib/db');
    let data = db.read();
    const work = data.works.find((w) => w.id === 'w_honnoji');
    work.status = 'completed';
    db.write(data);

    let res = await request(app).get('/work/' + work.slug);
    assert.equal(res.status, 200);

    res = await admin.agent.post('/admin/work/' + work.id + '/unlist').type('form')
      .send({ reason: 'temporary takedown', _csrf: admin.csrf });
    assert.equal(res.status, 302);

    data = db.read();
    const unlisted = data.works.find((w) => w.id === work.id);
    assert.equal(unlisted.status, 'unlisted');
    assert.equal(unlisted.previousStatus, 'completed');
    assert.ok(data.auditLogs.some((log) => log.action === 'work.unlist' && log.targetId === work.id));

    res = await request(app).get('/work/' + work.slug);
    assert.equal(res.status, 404);
    res = await request(app).get('/');
    assert.equal(res.status, 200);
    assert.ok(!res.text.includes('/work/' + work.slug));

    res = await admin.agent.post('/admin/work/' + work.id + '/restore').type('form')
      .send({ _csrf: admin.csrf });
    assert.equal(res.status, 302);
    assert.equal(db.read().works.find((w) => w.id === work.id).status, 'completed');

    res = await request(app).get('/work/' + work.slug);
    assert.equal(res.status, 200);
  });

  it('管理员可隐藏/恢复章节，前台章节与作品目录不可见', async () => {
    const admin = await freshAdminAgent();
    const db = require('../lib/db');
    let data = db.read();
    const work = data.works.find((w) => w.id === 'w_honnoji');
    work.status = 'serializing';
    const ch = data.chapters.find((c) => c.id === 'c_prologue');
    ch.hidden = false;
    db.write(data);

    let res = await request(app).get('/chapter/' + ch.id);
    assert.equal(res.status, 200);

    res = await admin.agent.post('/admin/chapter/' + ch.id + '/hide').type('form')
      .send({ reason: 'content issue', _csrf: admin.csrf });
    assert.equal(res.status, 302);

    data = db.read();
    assert.equal(data.chapters.find((c) => c.id === ch.id).hidden, true);
    assert.ok(data.auditLogs.some((log) => log.action === 'chapter.hide' && log.targetId === ch.id));

    res = await request(app).get('/chapter/' + ch.id);
    assert.equal(res.status, 404);
    res = await request(app).get('/work/' + work.slug);
    assert.equal(res.status, 200);
    assert.ok(!res.text.includes('/chapter/' + ch.id));

    res = await admin.agent.get('/admin');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('已隐藏'));

    res = await admin.agent.post('/admin/chapter/' + ch.id + '/restore').type('form')
      .send({ _csrf: admin.csrf });
    assert.equal(res.status, 302);
    assert.equal(db.read().chapters.find((c) => c.id === ch.id).hidden, false);

    res = await request(app).get('/chapter/' + ch.id);
    assert.equal(res.status, 200);
  });
});

// ════════════════════════════════════════════════════════════════
// 8. 媒体库
// ════════════════════════════════════════════════════════════════
describe('媒体库', () => {
  it('拒绝公开旧的 SVG/HTML 并以受限响应头继续提供图片和音频', async () => {
    const uploadDir = path.join(testDir, 'uploads');
    for (const name of ['legacy.SVG', 'legacy.html', 'legacy.xhtml', 'cover.png', 'clip.mp3']) {
      fs.writeFileSync(path.join(uploadDir, name), 'test bytes');
    }

    for (const name of ['legacy.SVG', 'legacy%2Ehtml', 'legacy.xhtml']) {
      await request(app).get(`/uploads/${name}`).expect(404);
    }
    await request(app).get('/uploads/cover.png')
      .expect(200).expect('Content-Type', 'image/png').expect('X-Content-Type-Options', 'nosniff')
      .expect('Content-Security-Policy', /(?:^|; )sandbox(?:;|$)/);
    await request(app).get('/uploads/clip.mp3').set('Range', 'bytes=0-3')
      .expect(206).expect('Content-Type', 'audio/mpeg').expect('Content-Range', 'bytes 0-3/10');

    await request(app).get('/static/styles.css').expect(200)
      .expect('X-Content-Type-Options', 'nosniff').expect('X-Frame-Options', 'DENY')
      .expect('Referrer-Policy', 'strict-origin-when-cross-origin')
      .expect('Content-Security-Policy', /frame-ancestors 'none'/);
  });

  it('拒绝章节配图、Hero、头像及直传中的活动文档和错误类型', async () => {
    const admin = await freshAdminAgent();
    const reader = await freshAgent();
    const files = [
      [admin, '/admin/work/w_honnoji/chapter', 'images', 'notes.html', 'text/html'],
      [admin, '/admin/work/w_honnoji/chapter', 'images', 'clip.mp4', 'video/mp4'],
      [admin, '/admin/hero-images', 'heroImage', 'notes.html', 'image/png'],
      [reader, '/profile/details', 'avatar', 'icon.svg', 'image/svg+xml'],
    ];
    const uploadDir = path.join(testDir, 'uploads');
    const before = fs.readdirSync(uploadDir).sort();
    for (const [{ agent, csrf }, url, field, filename, contentType] of files) {
      const res = await agent.post(url).field('_csrf', csrf)
        .attach(field, Buffer.from('test bytes'), { filename, contentType })
        .expect(400);
      assert.match(res.text, /不支持的文件类型/);
    }
    assert.deepEqual(fs.readdirSync(uploadDir).sort(), before);
    await admin.agent.post('/api/uploads/presign').set('X-CSRF-Token', admin.csrf)
      .send({ kind: 'images', contentType: 'image/svg+xml', originalName: 'image.svg' }).expect(400);
    await admin.agent.post('/api/uploads/presign').set('X-CSRF-Token', admin.csrf)
      .send({ kind: 'images', contentType: 'image/png', originalName: 'image.png' }).expect(200);
  });

  it('管理员可上传并删除媒体资产', async () => {
    const { agent, csrf } = await freshAdminAgent();
    const file = path.join(os.tmpdir(), 'platform-mvp-media-test.png');
    fs.writeFileSync(file, Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
      0x89, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
      0x44, 0xae, 0x42, 0x60, 0x82
    ]));

    const upload = await agent.post('/admin/media')
      .field('_csrf', csrf)
      .field('title', '测试媒体')
      .attach('asset', file);
    assert.equal(upload.status, 302);

    const db = require('../lib/db');
    let data = db.read();
    const asset = data.assets.find((a) => a.title === '测试媒体');
    assert.ok(asset, '应创建媒体资产记录');

    const del = await agent.post('/admin/media/' + asset.id + '/delete').type('form').send({ _csrf: csrf });
    assert.equal(del.status, 302);

    data = db.read();
    assert.ok(!data.assets.some((a) => a.id === asset.id), '删除后不应保留媒体资产记录');
    try { fs.unlinkSync(file); } catch (_) {}
  });
});

describe('批量入库接口', () => {
  it('脚本登录会先取得 CSRF，再建立管理员会话', async () => {
    const admin = await freshAdminAgent();
    const server = app.listen(0);
    try {
      await new Promise((resolve) => server.once('listening', resolve));
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      const [{ login }, { getText }] = await Promise.all([
        import('../scripts/lib/auth.mjs'),
        import('../scripts/lib/http.mjs'),
      ]);
      const jar = await login(baseUrl, admin.email, admin.pw);
      const dashboard = await getText(`${baseUrl}/admin`, { jar });
      assert.equal(dashboard.status, 200);
      assert.match(dashboard.text, /后台 · 内容管理/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('管理员可带封面创建新作品，重复 slug 不覆盖', async () => {
    const admin = await freshAdminAgent();
    const slug = `seed-cover-${Date.now()}`;
    const coverSource = path.join(__dirname, '..', 'public', 'favicon.png');

    const created = await admin.agent.post('/admin/work')
      .field('_csrf', admin.csrf)
      .field('title', 'Seed Cover Test')
      .field('slug', slug)
      .field('type', 'novel')
      .field('lang', 'zh')
      .field('status', 'draft')
      .field('returnTo', 'edit')
      .attach('cover', coverSource);
    assert.equal(created.status, 302);
    assert.match(created.headers.location, /^\/admin\/work\/[^/]+\/edit$/);

    const db = require('../lib/db');
    let data = db.read();
    const work = data.works.find((w) => w.slug === slug);
    assert.ok(work, '应创建新作品');
    assert.ok(work.cover.startsWith('/uploads/'), '封面应保存为上传 URL');
    const uploadRoot = process.env.DATA_DIR
      ? path.resolve(__dirname, '..', process.env.DATA_DIR)
      : path.join(__dirname, '..', 'public');
    const uploadedPath = path.join(uploadRoot, work.cover);
    assert.ok(fs.existsSync(uploadedPath), '封面文件应存在');

    const duplicate = await admin.agent.post('/admin/work')
      .type('form')
      .send({ _csrf: admin.csrf, title: 'Should Not Replace', slug, type: 'novel', lang: 'zh' });
    assert.equal(duplicate.status, 200);
    assert.match(duplicate.text, /slug 已被占用/);
    data = db.read();
    assert.equal(data.works.filter((w) => w.slug === slug).length, 1);
    assert.equal(data.works.find((w) => w.slug === slug).title, 'Seed Cover Test');

    fs.unlinkSync(uploadedPath);
  });
});

// ════════════════════════════════════════════════════════════════
// 9. 富文本编辑器
// ════════════════════════════════════════════════════════════════
describe('富文本编辑器', () => {
  it('EasyMDE 本地资源可访问', async () => {
    const js = await request(app).get('/vendor/easymde/easymde.min.js');
    assert.equal(js.status, 200);
    assert.ok(js.text.includes('EasyMDE'));

    const css = await request(app).get('/vendor/easymde/easymde.min.css');
    assert.equal(css.status, 200);
    assert.ok(css.text.includes('CodeMirror'));
  });

  it('后台章节表单加载 EasyMDE 资源', async () => {
    const { agent } = await freshAdminAgent();
    const res = await agent.get('/admin/work/w_honnoji/chapter/new');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('/vendor/easymde/easymde.min.css'));
    assert.ok(res.text.includes('/vendor/easymde/easymde.min.js'));
    assert.ok(res.text.includes('class="markdown-editor"'));
  });
});

// ════════════════════════════════════════════════════════════════
// 10. Hero 图片配置
// ════════════════════════════════════════════════════════════════
describe('Hero 图片配置', () => {
  it('管理员可为每张 Hero 图配置三语标题和文字', async () => {
    const { agent, csrf } = await freshAdminAgent();
    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
      0x89, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
      0x44, 0xae, 0x42, 0x60, 0x82
    ]);

    let res = await agent.post('/admin/hero-images')
      .field('_csrf', csrf)
      .field('title_zh', '中文 Hero 标题')
      .field('subtitle_zh', '中文 Hero 文字')
      .field('title_ja', '日本語 Hero タイトル')
      .field('subtitle_ja', '日本語 Hero テキスト')
      .field('title_en', 'English Hero Title')
      .field('subtitle_en', 'English Hero Copy')
      .field('note', '内部备注')
      .attach('heroImage', png, { filename: 'hero.png', contentType: 'image/png' });
    assert.equal(res.status, 302);

    const db = require('../lib/db');
    let data = db.read();
    const img = data.siteSettings.heroImages.find((x) => x.titleTexts && x.titleTexts.zh === '中文 Hero 标题');
    assert.ok(img);
    assert.equal(img.subtitleTexts.ja, '日本語 Hero テキスト');
    assert.equal(img.note, '内部备注');

    res = await request(app).get('/').set('Cookie', 'lang=ja');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('日本語 Hero タイトル'));
    assert.ok(res.text.includes('日本語 Hero テキスト'));

    res = await agent.post('/admin/hero-images/' + img.id + '/edit').type('form')
      .send({
        _csrf: csrf,
        title_zh: '中文 Hero 标题修订',
        subtitle_zh: '中文 Hero 文字修订',
        title_ja: '日本語 Hero タイトル',
        subtitle_ja: '日本語 Hero テキスト',
        title_en: 'English Hero Title',
        subtitle_en: 'English Hero Copy',
        note: '内部备注修订'
      });
    assert.equal(res.status, 302);

    data = db.read();
    const updated = data.siteSettings.heroImages.find((x) => x.id === img.id);
    assert.equal(updated.titleTexts.zh, '中文 Hero 标题修订');
    assert.equal(updated.note, '内部备注修订');
  });
});

// ════════════════════════════════════════════════════════════════
// 11. 用户端专区 / 邀请 / 作者申请
// ════════════════════════════════════════════════════════════════
describe('用户端专区与创作者入口', () => {
  it('有声书区、短视频区和章节切换入口可访问', async () => {
    const db = require('../lib/db');
    const data = db.read();
    const ch = data.chapters.find((x) => x.id === 'c_prologue');
    ch.variants.audioUrl = '/uploads/demo-audio.mp3';
    ch.variants.videoUrl = '/uploads/demo-video.mp4';
    ch.variants.imageUrls = ['/uploads/demo-image.jpg'];
    db.write(data);

    let res = await request(app).get('/audiobooks');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('有声书区'));
    assert.ok(res.text.includes('honnoji'));

    res = await request(app).get('/shorts');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('短视频区'));
    assert.ok(res.text.includes('/short/c_prologue'));

    res = await request(app).get('/chapter/c_prologue');
    assert.equal(res.status, 200);
    assert.ok(!res.text.includes('data-reader-tab="text"'));
    assert.ok(!res.text.includes('data-reader-tab="audio"'));
    assert.ok(res.text.includes('id="audio-native"'));
    assert.ok(res.text.includes('id="reader-text"'));
    assert.ok(res.text.includes('/uploads/demo-image.jpg'));
    assert.ok(res.text.includes('/short/c_prologue'));

    res = await request(app).get('/short/c_prologue');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('/uploads/demo-video.mp4'));
  });

  it('邀请码注册会记录邀请关系', async () => {
    const inviter = await freshAgent();
    let data = require('../lib/db').read();
    const inviterUser = data.users.find((u) => u.email === inviter.email);
    assert.ok(inviterUser.inviteCode);

    const r0 = await request(app).get('/register?invite=' + inviterUser.inviteCode);
    const csrf = cookieVal(r0, 'csrf');
    const email = `invited-${Date.now()}@test.com`;
    const res = await request(app).post('/register').set('Cookie', `csrf=${csrf}`).type('form')
      .send({ email, name: 'Invited', password: 'invite-pass-123', inviteCode: inviterUser.inviteCode, next: '/', _csrf: csrf });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    const invited = data.users.find((u) => u.email === email);
    assert.equal(invited.invitedByUserId, inviterUser.id);
    assert.equal(invited.invitedByCode, inviterUser.inviteCode);
  });

  it('登录用户可更新读者资料字段', async () => {
    const s = await freshAgent();
    const r0 = await s.agent.get('/profile');
    const csrf = cookieVal(r0, 'csrf') || s.csrf;
    const res = await s.agent.post('/profile/details').type('form')
      .send({
        name: 'Reader Name',
        handle: '@reader-handle',
        signature: '今晚读完下一章',
        bio: '偏好历史、悬疑和有声阅读。',
        avatarTone: 'green',
        bannerTone: 'night',
        favoriteGenres: ['history', 'mystery', 'horror', 'business'],
        readingMode: 'audio',
        readingGoal: '每周 3 章',
        _csrf: csrf
      });
    assert.equal(res.status, 302);

    const data = require('../lib/db').read();
    const user = data.users.find((u) => u.email === s.email);
    assert.equal(user.name, 'Reader Name');
    assert.equal(user.profile.handle, 'reader-handle');
    assert.equal(user.profile.signature, '今晚读完下一章');
    assert.deepEqual(user.profile.favoriteGenres, ['history', 'mystery', 'horror', 'business']);
    assert.equal(user.profile.readingMode, 'audio');
    assert.equal(user.profile.avatarTone, 'green');
    assert.equal(user.profile.bannerTone, 'night');

    const other = await freshAgent();
    const r1 = await other.agent.get('/profile');
    const csrf2 = cookieVal(r1, 'csrf') || other.csrf;
    const duplicate = await other.agent.post('/profile/details').type('form')
      .send({
        name: 'Other Reader',
        handle: 'reader-handle',
        signature: '',
        bio: '',
        avatarTone: 'gold',
        bannerTone: 'library',
        _csrf: csrf2
      });
    assert.equal(duplicate.status, 302);
    assert.ok(duplicate.headers.location.includes('err_handle_taken'));
  });

  it('注册时可保存作者意向、题材和年龄段', async () => {
    const r0 = await request(app).get('/register');
    assert.equal(r0.status, 200);
    const csrf = cookieVal(r0, 'csrf');
    const email = `author-intent-${Date.now()}@test.com`;
    const res = await request(app).post('/register').set('Cookie', `csrf=${csrf}`).type('form')
      .send({
        email,
        name: 'Author Intent',
        password: 'author-pass-123',
        wantsAuthor: '1',
        authorDisplayName: 'Test Pen Name',
        authorBio: 'This is my short bio.',
        authorSampleUrl: 'https://example.com/sample',
        authorType: 'both',
        genres: ['history', 'sci-fi'],
        ageRange: '25-34',
        next: '/',
        _csrf: csrf
      });
    assert.equal(res.status, 302);

    const data = require('../lib/db').read();
    const user = data.users.find((u) => u.email === email);
    assert.equal(user.authorProfile.status, 'pending');
    assert.equal(user.authorProfile.displayName, 'Test Pen Name');
    assert.equal(user.authorProfile.bio, 'This is my short bio.');
    assert.equal(user.authorProfile.sampleUrl, 'https://example.com/sample');
    assert.equal(user.authorProfile.authorType, 'both');
    assert.deepEqual(user.authorProfile.genres, ['history', 'sci-fi']);
    assert.equal(user.authorProfile.ageRange, '25-34');

    const appItem = data.authorApplications.find((a) => a.userId === user.id);
    assert.ok(appItem);
    assert.equal(appItem.status, 'pending');
    assert.equal(appItem.displayName, 'Test Pen Name');
    assert.equal(appItem.bio, 'This is my short bio.');
  });

  it('登录用户可提交作者申请', async () => {
    const { agent, csrf, email } = await freshAgent();
    const res = await agent.post('/creator/apply').type('form')
      .send({
        _csrf: csrf,
        displayName: '测试作者',
        authorType: 'video',
        genres: ['history', 'mystery'],
        ageRange: '18-24',
        bio: '有声书和短视频创作者',
        sampleUrl: 'https://example.com/sample'
      });
    assert.equal(res.status, 302);

    const data = require('../lib/db').read();
    const appItem = data.authorApplications.find((a) => a.userEmail === email);
    assert.ok(appItem);
    assert.equal(appItem.status, 'pending');
    assert.equal(appItem.displayName, '测试作者');
    assert.equal(appItem.authorType, 'video');
    assert.deepEqual(appItem.genres, ['history', 'mystery']);
    assert.equal(appItem.ageRange, '18-24');

    const user = data.users.find((u) => u.email === email);
    assert.equal(user.authorProfile.status, 'pending');
    assert.equal(user.authorProfile.authorType, 'video');
  });

  it('管理员批准作者后，作者可进入工作台并上传作品内容', async () => {
    const author = await freshAgent();
    let res = await author.agent.post('/creator/apply').type('form')
      .send({
        _csrf: author.csrf,
        displayName: '批准作者',
        authorType: 'both',
        genres: ['history'],
        ageRange: '25-34',
        bio: '可以上传小说和短视频',
        sampleUrl: ''
      });
    assert.equal(res.status, 302);

    res = await author.agent.get('/author');
    assert.equal(res.status, 403);

    let data = require('../lib/db').read();
    const appItem = data.authorApplications.find((a) => a.userEmail === author.email);
    assert.ok(appItem);

    const admin = await freshAdminAgent();
    res = await admin.agent.post('/admin/authors/' + appItem.id + '/approve').type('form')
      .send({ _csrf: admin.csrf, reviewNote: 'ok' });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    const approvedUser = data.users.find((u) => u.email === author.email);
    assert.equal(approvedUser.authorProfile.status, 'approved');

    res = await author.agent.get('/author');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('作者工作台'));

    const slug = 'author-work-' + Date.now();
    res = await author.agent.post('/author/work').type('form')
      .send({ _csrf: author.csrf, title: '作者上传作品', slug, genre: '历史', lang: 'zh', synopsis: '作者自己的作品' });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    const work = data.works.find((w) => w.slug === slug);
    assert.ok(work);
    assert.equal(work.authorId, approvedUser.id);

    await author.agent.get('/setlang/ja');
    res = await author.agent.get('/author/work/' + work.id + '/chapter/new');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('data-chapter-language-controller'));
    assert.ok(res.text.includes('data-chapter-language-option checked'));
    assert.ok(res.text.includes('value="ja" data-chapter-language-option checked'));
    assert.ok(res.text.includes('data-audio-language-upload'));
    assert.ok(res.text.includes('<option value="ja" selected'));
    assert.ok(res.text.includes('data-max-bytes="104857600"'));
    assert.ok(res.text.includes('accept=".mp3,.m4a,audio/mpeg,audio/mp4,audio/x-m4a"'));
    assert.match(res.text, /name="index" type="number" value="0"/);

    res = await author.agent.post('/api/uploads/presign')
      .set('X-CSRF-Token', author.csrf)
      .send({ kind: 'audio', contentType: 'audio/wav', originalName: 'bad.wav', size: 1000 });
    assert.equal(res.status, 400);

    res = await author.agent.post('/api/uploads/presign')
      .set('X-CSRF-Token', author.csrf)
      .send({ kind: 'audio', contentType: 'audio/mpeg', originalName: 'too-big.mp3', size: 101 * 1024 * 1024 });
    assert.equal(res.status, 400);

    res = await author.agent.post('/author/work/' + work.id + '/chapter').type('form')
      .send({ _csrf: author.csrf, title: '第一章', index: '0', text: '作者正文', audioUrl_zh: 'https://media.example.com/author-chapter-zh.mp3' });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    const ch = data.chapters.find((c) => c.workId === work.id && c.title === '第一章');
    assert.ok(ch);
    assert.equal(ch.index, 0);
    assert.equal(ch.authorId, approvedUser.id);
    assert.equal(ch.variants.text, '作者正文');
    assert.equal(ch.variants.texts.zh, '作者正文');
    assert.equal(ch.variants.audioUrls.zh, 'https://media.example.com/author-chapter-zh.mp3');

    res = await author.agent.get('/author/chapter/' + ch.id + '/audio-timeline?lang=zh');
    assert.equal(res.status, 200);
    assert.match(res.text, /段落音频时间轴|段落別音声タイムライン/);
    const blockId = res.text.match(/data-block-id="([^"]+)"/)[1];

    res = await author.agent.post('/author/chapter/' + ch.id + '/audio-timeline').type('form')
      .send({
        _csrf: author.csrf,
        lang: 'zh',
        cuesJson: JSON.stringify([{ blockId, start: 0, end: 5.5 }]),
      });
    assert.equal(res.status, 302);
    data = require('../lib/db').read();
    assert.equal(data.chapters.find((c) => c.id === ch.id).variants.audioCues.zh.cues[0].end, 5.5);

    res = await author.agent.post('/author/work/' + work.id + '/chapter').type('form')
      .send({ _csrf: author.csrf, title: '日语章', index: '2', contentLang: 'ja', text: '日本語本文' });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    const jaCh = data.chapters.find((c) => c.workId === work.id && c.title === '日语章');
    assert.ok(jaCh);
    assert.equal(jaCh.variants.texts.ja, '日本語本文');
    assert.equal(jaCh.variants.texts.zh, '');

    res = await author.agent.get('/author/work/' + work.id + '/chapter/new');
    assert.equal(res.status, 200);
    assert.match(res.text, /name="index" type="number" value="3"/);

    res = await request(app).get('/audiobooks');
    assert.equal(res.status, 200);
    assert.ok(!res.text.includes(slug), '草稿不应公开出现在有声书区');

    res = await author.agent.post('/author/work/' + work.id + '/submit').type('form')
      .send({ _csrf: author.csrf });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    assert.equal(data.works.find((w) => w.id === work.id).status, 'pending_review');

    res = await admin.agent.get('/admin/content-review');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('作者上传作品'));

    res = await admin.agent.post('/admin/content-review/' + work.id + '/approve').type('form')
      .send({ _csrf: admin.csrf, reviewNote: '发布' });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    assert.equal(data.works.find((w) => w.id === work.id).status, 'serializing');

    res = await request(app).get('/audiobooks');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes(slug), '审核通过后应公开出现在有声书区');

    res = await request(app).get('/chapter/' + ch.id);
    assert.equal(res.status, 200);
    assert.ok(!res.text.includes('contentLang='));
    assert.ok(!res.text.includes('data-reader-tab="audio"'));
    assert.ok(res.text.includes('id="audio-native"'));
    assert.ok(res.text.includes('id="reader-text"'));
    assert.match(res.text, /data-audio-transcript/);
    assert.match(res.text, new RegExp(`data-audio-block="${blockId}"`));

    res = await request(app).get('/chapter/' + jaCh.id);
    assert.equal(res.status, 200);
    assert.ok(!res.text.includes('contentLang='));
    assert.ok(!res.text.includes('id="audio-native"'), '无音频章节不应显示播放器');
    assert.ok(res.text.includes('id="reader-text"'));

    res = await author.agent.get('/author/work/' + work.id + '/edit');
    assert.equal(res.status, 200, '已发布作品应允许作者直接编辑');
  });

  it('作者可编辑和删除自己的草稿作品与章节', async () => {
    const author = await freshAgent();
    await author.agent.post('/creator/apply').type('form')
      .send({
        _csrf: author.csrf,
        displayName: '草稿作者',
        authorType: 'both',
        genres: ['fantasy'],
        ageRange: '35-44',
        bio: '维护草稿内容',
        sampleUrl: ''
      });
    let data = require('../lib/db').read();
    const appItem = data.authorApplications.find((a) => a.userEmail === author.email);
    const admin = await freshAdminAgent();
    await admin.agent.post('/admin/authors/' + appItem.id + '/approve').type('form')
      .send({ _csrf: admin.csrf });

    const slug = 'draft-edit-' + Date.now();
    let res = await author.agent.post('/author/work').type('form')
      .send({ _csrf: author.csrf, title: '草稿作品', slug, genre: '奇幻', lang: 'zh', synopsis: '初版简介' });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    let work = data.works.find((w) => w.slug === slug);
    assert.ok(work);

    res = await author.agent.get('/author/work/' + work.id + '/edit');
    assert.equal(res.status, 200);
    assert.match(res.text, /name="title_zh"/);
    assert.match(res.text, /name="title_ja"/);
    assert.match(res.text, /1200 × 1600px/);

    res = await author.agent.post('/author/work/' + work.id + '/edit').type('form')
      .send({
        _csrf: author.csrf,
        title_zh: '草稿作品修订',
        title_ja: '下書き作品・改訂版',
        title_en: 'Revised draft work',
        synopsis_zh: '新版简介',
        synopsis_ja: '改訂版の紹介',
        synopsis_en: 'Revised synopsis',
        slug,
        genre: '奇幻',
        lang: 'zh'
      });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    work = data.works.find((w) => w.id === work.id);
    assert.equal(work.title, '草稿作品修订');
    assert.equal(work.synopsis, '新版简介');
    assert.equal(work.titleTexts.ja, '下書き作品・改訂版');
    assert.equal(work.titleTexts.en, 'Revised draft work');
    assert.equal(work.synopsisTexts.en, 'Revised synopsis');

    res = await author.agent.post('/author/work/' + work.id + '/edit').type('form')
      .send({ _csrf: author.csrf, title: '脚本兼容修订', slug, genre: '奇幻', lang: 'zh', synopsis: '脚本兼容简介' });
    assert.equal(res.status, 302);
    data = require('../lib/db').read();
    work = data.works.find((w) => w.id === work.id);
    assert.equal(work.titleTexts.zh, '脚本兼容修订');
    assert.equal(work.titleTexts.ja, '下書き作品・改訂版', '旧脚本更新不应清空日语标题');
    assert.equal(work.titleTexts.en, 'Revised draft work', '旧脚本更新不应清空英语标题');

    res = await author.agent.post('/author/work/' + work.id + '/chapter').type('form')
      .send({ _csrf: author.csrf, title: '草稿章', index: '1', text: '初稿正文' });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    let ch = data.chapters.find((c) => c.workId === work.id && c.title === '草稿章');
    assert.ok(ch);

    res = await author.agent.post('/author/chapter/' + ch.id + '/edit').type('form')
      .send({ _csrf: author.csrf, title: '草稿章修订', index: '2', text: '修订正文' });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    ch = data.chapters.find((c) => c.id === ch.id);
    assert.equal(ch.title, '草稿章修订');
    assert.equal(ch.index, 2);
    assert.equal(ch.variants.text, '修订正文');

    await author.agent.post('/author/work/' + work.id + '/submit').type('form').send({ _csrf: author.csrf });
    data = require('../lib/db').read();
    assert.equal(data.works.find((w) => w.id === work.id).status, 'pending_review');

    res = await author.agent.post('/author/chapter/' + ch.id + '/delete').type('form')
      .send({ _csrf: author.csrf });
    assert.equal(res.status, 302);
    data = require('../lib/db').read();
    assert.equal(data.works.find((w) => w.id === work.id).status, 'draft');
    assert.ok(!data.chapters.some((c) => c.id === ch.id));

    res = await author.agent.post('/author/work/' + work.id + '/delete').type('form')
      .send({ _csrf: author.csrf });
    assert.equal(res.status, 302);
    data = require('../lib/db').read();
    assert.ok(!data.works.some((w) => w.id === work.id));
  });

  it('作者可对已发布章节提交改稿，管理员通过后才替换线上内容', async () => {
    const author = await freshAgent();
    await author.agent.post('/creator/apply').type('form')
      .send({
        _csrf: author.csrf,
        displayName: '改稿作者',
        authorType: 'both',
        genres: ['history'],
        ageRange: '25-34',
        bio: '提交已发布内容改稿',
        sampleUrl: ''
      });
    let data = require('../lib/db').read();
    const appItem = data.authorApplications.find((a) => a.userEmail === author.email);
    const admin = await freshAdminAgent();
    await admin.agent.post('/admin/authors/' + appItem.id + '/approve').type('form')
      .send({ _csrf: admin.csrf });

    const slug = 'revision-work-' + Date.now();
    await author.agent.post('/author/work').type('form')
      .send({ _csrf: author.csrf, title: '改稿作品', slug, genre: '历史', lang: 'zh', synopsis: '改稿测试' });
    data = require('../lib/db').read();
    const work = data.works.find((w) => w.slug === slug);
    await author.agent.post('/author/work/' + work.id + '/chapter').type('form')
      .send({ _csrf: author.csrf, title: '原章节', index: '1', text: '原正文' });
    data = require('../lib/db').read();
    let ch = data.chapters.find((c) => c.workId === work.id);
    await author.agent.post('/author/work/' + work.id + '/submit').type('form').send({ _csrf: author.csrf });
    await admin.agent.post('/admin/content-review/' + work.id + '/approve').type('form')
      .send({ _csrf: admin.csrf });

    let res = await author.agent.post('/author/chapter/' + ch.id + '/revision').type('form')
      .send({ _csrf: author.csrf, title: '新章节标题', index: '2', text: '新正文', note: '修正标题和正文' });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    ch = data.chapters.find((c) => c.id === ch.id);
    assert.equal(ch.title, '原章节');
    assert.equal(ch.variants.text, '原正文');
    const revision = data.contentRevisions.find((r) => r.chapterId === ch.id && r.status === 'pending');
    assert.ok(revision);
    assert.equal(revision.patch.title, '新章节标题');

    res = await admin.agent.get('/admin/revisions');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('新章节标题'));

    res = await admin.agent.post('/admin/revisions/' + revision.id + '/approve').type('form')
      .send({ _csrf: admin.csrf, reviewNote: 'ok' });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    ch = data.chapters.find((c) => c.id === ch.id);
    assert.equal(ch.title, '新章节标题');
    assert.equal(ch.index, 2);
    assert.equal(ch.variants.text, '新正文');
    assert.equal(data.contentRevisions.find((r) => r.id === revision.id).status, 'approved');
  });

  it('作者编辑已发布章节会自动提交改稿，审核通过后才替换线上内容', async () => {
    const author = await freshAgent();
    await author.agent.post('/creator/apply').type('form')
      .send({
        _csrf: author.csrf,
        displayName: '发布作者',
        authorType: 'both',
        genres: ['fantasy'],
        ageRange: '25-34',
        bio: '维护已发布内容',
        sampleUrl: ''
      });
    let data = require('../lib/db').read();
    const appItem = data.authorApplications.find((a) => a.userEmail === author.email);
    const admin = await freshAdminAgent();
    await admin.agent.post('/admin/authors/' + appItem.id + '/approve').type('form')
      .send({ _csrf: admin.csrf });

    const slug = 'pub-edit-' + Date.now();
    // 1. 创建作品
    let res = await author.agent.post('/author/work').type('form')
      .send({ _csrf: author.csrf, title: '已发布作品', slug, genre: '奇幻', lang: 'zh', synopsis: '初版简介' });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    const work = data.works.find((w) => w.slug === slug);
    
    // 2. 创建章节
    res = await author.agent.post('/author/work/' + work.id + '/chapter').type('form')
      .send({ _csrf: author.csrf, title: '发布章', index: '1', text: '发布正文' });
    assert.equal(res.status, 302);

    // 3. 提交审核并批准，使其变为已发布状态 (serializing)
    await author.agent.post('/author/work/' + work.id + '/submit').type('form').send({ _csrf: author.csrf });
    await admin.agent.post('/admin/content-review/' + work.id + '/approve').type('form')
      .send({ _csrf: admin.csrf });

    data = require('../lib/db').read();
    let updatedWork = data.works.find((w) => w.id === work.id);
    assert.equal(updatedWork.status, 'serializing'); // 确认已发布

    // 4. 作者直接修改已发布作品的信息
    res = await author.agent.post('/author/work/' + work.id + '/edit').type('form')
      .send({ _csrf: author.csrf, title: '已发布作品(修改后)', slug, genre: '科幻', lang: 'zh', synopsis: '新版简介' });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    updatedWork = data.works.find((w) => w.id === work.id);
    assert.equal(updatedWork.title, '已发布作品(修改后)');
    assert.equal(updatedWork.status, 'serializing'); // 状态保持已发布

    // 5. 作者在已发布作品中直接新增章节
    res = await author.agent.post('/author/work/' + work.id + '/chapter').type('form')
      .send({ _csrf: author.csrf, title: '新增发布章', index: '2', text: '新增内容' });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    assert.equal(data.chapters.filter((c) => c.workId === work.id).length, 2);

    // 6. 作者编辑已发布章节：保存后只生成待审核改稿，线上章节不变
    let ch = data.chapters.find((c) => c.workId === work.id && c.title === '发布章');
    res = await author.agent.post('/author/chapter/' + ch.id + '/edit').type('form')
      .send({ _csrf: author.csrf, title: '发布章(已修改)', index: '1', text: '修改后的正文' });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    ch = data.chapters.find((c) => c.id === ch.id);
    assert.equal(ch.title, '发布章');
    assert.equal(ch.variants.text, '发布正文');
    const pendingRevision = data.contentRevisions.find((r) => r.chapterId === ch.id && r.status === 'pending');
    assert.ok(pendingRevision);
    assert.equal(pendingRevision.patch.title, '发布章(已修改)');
    assert.equal(pendingRevision.patch.text, '修改后的正文');

    res = await author.agent.get('/author');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('改稿待审核'));

    res = await author.agent.get('/author/chapter/' + ch.id + '/revision/new');
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, '/author/chapter/' + ch.id + '/edit');

    res = await admin.agent.post('/admin/revisions/' + pendingRevision.id + '/approve').type('form')
      .send({ _csrf: admin.csrf, reviewNote: 'ok' });
    assert.equal(res.status, 302);
    data = require('../lib/db').read();
    ch = data.chapters.find((c) => c.id === ch.id);
    assert.equal(ch.title, '发布章(已修改)');
    assert.equal(ch.variants.text, '修改后的正文');

    // 7. 作者直接删除章节
    res = await author.agent.post('/author/chapter/' + ch.id + '/delete').type('form')
      .send({ _csrf: author.csrf });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    assert.ok(!data.chapters.some((c) => c.id === ch.id));

    // 8. 作者直接删除作品
    res = await author.agent.post('/author/work/' + work.id + '/delete').type('form')
      .send({ _csrf: author.csrf });
    assert.equal(res.status, 302);

    data = require('../lib/db').read();
    assert.ok(!data.works.some((w) => w.id === work.id));
  });

  it('读者可关注作品和作者，个人中心与作者工作台展示统计', async () => {
    const author = await freshAgent();
    const reader = await freshAgent();
    const db = require('../lib/db');
    let data = db.read();
    const authorUser = data.users.find((u) => u.email === author.email);
    const readerUser = data.users.find((u) => u.email === reader.email);
    authorUser.authorProfile = {
      status: 'approved',
      displayName: '关注测试作者',
      authorType: 'novel',
      genres: ['history'],
      ageRange: '25-34',
      bio: '关注统计测试作者',
      updatedAt: Date.now()
    };
    const work = {
      id: 'w_follow_' + Date.now(),
      slug: 'follow-work-' + Date.now(),
      title: '关注测试作品',
      genre: '历史',
      lang: 'zh',
      synopsis: '用于测试作品关注和作者关注',
      cover: '',
      priceType: 'free',
      status: 'serializing',
      authorId: authorUser.id,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    const chapter = {
      id: 'c_follow_' + Date.now(),
      workId: work.id,
      title: '第一章',
      index: 1,
      access: 'free',
      authorId: authorUser.id,
      variants: { text: '关注测试正文', texts: { zh: '关注测试正文', ja: '', en: '' }, audioUrl: '', videoUrl: '', imageUrls: [] },
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    data.works.push(work);
    data.chapters.push(chapter);
    db.write(data);

    let res = await reader.agent.get('/work/' + work.slug);
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('关注测试作者'));
    assert.ok(res.text.includes('关注作品'));
    assert.ok(res.text.includes('关注作者'));

    res = await reader.agent.post('/work/' + work.id + '/follow').type('form').send({ _csrf: reader.csrf });
    assert.equal(res.status, 302);
    res = await reader.agent.post('/authors/' + authorUser.id + '/follow').type('form').send({ _csrf: reader.csrf });
    assert.equal(res.status, 302);
    res = await reader.agent.post('/library/' + work.id).type('form').send({ _csrf: reader.csrf });
    assert.equal(res.status, 302);
    res = await reader.agent.post('/work/' + work.id + '/review').type('form').send({ _csrf: reader.csrf, rating: '5', body: '值得关注' });
    assert.equal(res.status, 302);
    res = await reader.agent.post('/api/progress')
      .set('X-CSRF-Token', reader.csrf)
      .send({ chapterId: chapter.id, variant: 'text', position: 24 });
    assert.equal(res.status, 200);

    data = db.read();
    assert.ok(data.workFollows.some((f) => f.userId === readerUser.id && f.workId === work.id));
    assert.ok(data.authorFollows.some((f) => f.userId === readerUser.id && f.authorId === authorUser.id));

    res = await reader.agent.get('/profile');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('关注作品'));
    assert.ok(res.text.includes('关注测试作品'));
    assert.ok(res.text.includes('关注作者'));
    assert.ok(res.text.includes('关注测试作者'));
    assert.ok(res.text.includes('我的评价'));
    assert.ok(res.text.includes('值得关注'));

    res = await author.agent.get('/author');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes('作者关注者'));
    assert.ok(res.text.includes('作品关注'));
    assert.ok(res.text.includes('触达读者'));
    assert.ok(res.text.includes('关注测试作品'));
    assert.ok(res.text.includes('均分'));

    res = await reader.agent.post('/work/' + work.id + '/follow/remove').type('form').send({ _csrf: reader.csrf });
    assert.equal(res.status, 302);
    res = await reader.agent.post('/authors/' + authorUser.id + '/follow/remove').type('form').send({ _csrf: reader.csrf });
    assert.equal(res.status, 302);
    data = db.read();
    assert.ok(!data.workFollows.some((f) => f.userId === readerUser.id && f.workId === work.id));
    assert.ok(!data.authorFollows.some((f) => f.userId === readerUser.id && f.authorId === authorUser.id));
  });
});
