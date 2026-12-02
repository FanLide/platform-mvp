'use strict';

// P1-2 端到端集成回归：
//   1. Express 章节页渲染（常规正文 + 有声跟读）自动消毒 XSS 并保留 ruby/表格/代码/data-audio-block
//   2. POST /api/markdown/preview（EasyMDE 预览端）权限、CSRF 与消毒
//   3. Astro 端（web/src/lib/data.ts 与 web/src/pages/chapter/[id].astro）统一走共享消毒 + isPublic 校验
//   4. 客户端 public/app.js EasyMDE 接入服务端预览与防御性 sanitizerFunction

const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.TEST_DB_FILE = path.join(os.tmpdir(), 'platform-mvp-sanitize-test-' + Date.now() + '.json');

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const app = require('../server');
const db = require('../lib/db');
const content = require('../services/content');
const audioTimeline = require('../services/audio-timeline');

after(() => {
  try { fs.unlinkSync(process.env.TEST_DB_FILE); } catch (_) {}
});

function cookieVal(res, name) {
  const cs = res.headers['set-cookie'] || [];
  const c = cs.find((s) => s.startsWith(name + '='));
  return c ? c.split('=')[1].split(';')[0] : '';
}

let seq = 0;
async function registerUser({ role = 'user', authorStatus } = {}) {
  const email = `sanitize-u${++seq}@test.local`;
  const password = 'pw-sanitize-123';
  const agent = request.agent(app);
  const r0 = await agent.get('/');
  const csrf0 = cookieVal(r0, 'csrf');
  const r1 = await agent.post('/register').type('form')
    .send({ email, name: `User${seq}`, password, next: '/', _csrf: csrf0 });
  let csrf = cookieVal(r1, 'csrf') || csrf0;

  const data = db.read();
  const u = data.users.find((x) => x.email === email);
  const needsUpdate = u.role !== role || Boolean(authorStatus);
  if (needsUpdate) {
    u.role = role;
    if (authorStatus) {
      u.authorProfile = { status: authorStatus, authorType: 'novel' };
    }
    db.write(data);

    const rLoginPage = await agent.get('/login');
    const loginCsrf = cookieVal(rLoginPage, 'csrf') || csrf;
    const rLogin = await agent.post('/login').type('form')
      .send({ email, password, next: '/', _csrf: loginCsrf });
    csrf = cookieVal(rLogin, 'csrf') || loginCsrf;
  }
  return { agent, email, csrf };
}

describe('Express 章节渲染消毒与 API 预览回归', () => {
  it('GET /chapter/:id 清理章节中的 XSS 载荷并保留 ruby、表格、代码块与安全插图', async () => {
    const data = db.read();
    const chId = 'c_sanitize_xss_test';
    const md = [
      '<script>alert("xss")</script>',
      '正文 <img src=x onerror="alert(2)"> <a href="javascript:alert(3)" onclick="alert(4)">坏链</a>',
      '',
      '保留 <ruby>信長<rp>(</rp><rt>のぶなが</rt><rp>)</rp></ruby> 与 ![安全图](https://cdn.example.com/ok.png) ![站内图](/uploads/ok.webp) ![http图](http://bad.example/no.png)',
      '',
      '| 列1 | 列2 |',
      '| --- | --- |',
      '| 值1 | `code` |',
    ].join('\n');

    data.chapters.push({
      id: chId,
      workId: 'w_honnoji',
      index: 99,
      title: '消毒测试章',
      access: 'FREE',
      hidden: false,
      variants: {
        texts: { zh: md, ja: '', en: '' },
        text: md,
        audioUrls: {},
        audioCues: {},
      },
    });
    db.write(data);

    const res = await request(app).get(`/chapter/${chId}`).set('Cookie', 'lang=zh');
    assert.equal(res.status, 200);
    assert.ok(!res.text.includes('<script>alert("xss")</script>'));
    assert.ok(!res.text.includes('onerror='));
    assert.ok(!res.text.includes('javascript:alert(3)'));
    assert.ok(!res.text.includes('onclick='));
    assert.ok(!res.text.includes('http://bad.example/no.png'));
    assert.ok(res.text.includes('<ruby>信長<rp>(</rp><rt>のぶなが</rt><rp>)</rp></ruby>'));
    assert.ok(res.text.includes('https://cdn.example.com/ok.png'));
    assert.ok(res.text.includes('/uploads/ok.webp'));
    assert.ok(res.text.includes('<table>'));
    assert.ok(res.text.includes('<code>code</code>'));
  });

  it('GET /chapter/:id 有声跟读路径同步消毒且保留 data-audio-block', async () => {
    const data = db.read();
    const chId = 'c_sanitize_audio_test';
    const md = '第一段 <img src=x onerror=alert(9)> <ruby>炎<rt>ほのお</rt></ruby>\n\n第二段 [坏](javascript:alert(1))';
    const blocks = audioTimeline.markdownBlocks(md);
    const cues = blocks.map((b, i) => ({ blockId: b.blockId, start: i * 5, end: (i + 1) * 5 }));

    data.chapters.push({
      id: chId,
      workId: 'w_honnoji',
      index: 100,
      title: '有声消毒测试章',
      access: 'FREE',
      hidden: false,
      variants: {
        texts: { zh: md, ja: '', en: '' },
        text: md,
        audioUrls: { zh: '/uploads/test.mp3' },
        audioCues: {
          zh: {
            sourceTextHash: audioTimeline.hashText(md),
            audioUrl: '/uploads/test.mp3',
            cues,
          },
        },
      },
    });
    db.write(data);

    const res = await request(app).get(`/chapter/${chId}`).set('Cookie', 'lang=zh');
    assert.equal(res.status, 200);
    assert.ok(res.text.includes(`data-audio-block="${blocks[0].blockId}"`));
    assert.ok(res.text.includes(`data-audio-block="${blocks[1].blockId}"`));
    assert.ok(res.text.includes('<ruby>炎<rt>ほのお</rt></ruby>'));
    assert.ok(!res.text.includes('onerror='));
    assert.ok(!res.text.includes('javascript:alert(1)'));
  });

  it('POST /api/markdown/preview 校验作者/管理员权限与 CSRF，并返回消毒后 HTML', async () => {
    // 1. 未登录应拒绝（重定向登录）
    const anonRes = await request(app).post('/api/markdown/preview').send({ text: 'hi' });
    assert.equal(anonRes.status, 302);

    // 2. 普通非作者用户返回 403
    const regular = await registerUser();
    const regularRes = await regular.agent
      .post('/api/markdown/preview')
      .set('X-CSRF-Token', regular.csrf)
      .send({ text: 'hi' });
    assert.equal(regularRes.status, 403);

    // 3. 已过审作者缺少 CSRF 返回 403
    const author = await registerUser({ authorStatus: 'approved' });
    const noCsrfRes = await author.agent
      .post('/api/markdown/preview')
      .send({ text: 'hi' });
    assert.equal(noCsrfRes.status, 403);

    // 4. 已过审作者携带有效 CSRF 正常返回消毒 HTML
    const okRes = await author.agent
      .post('/api/markdown/preview')
      .set('X-CSRF-Token', author.csrf)
      .send({
        text: [
          '<script>alert(1)</script>',
          '',
          '<ruby>星<rt>ほし</rt></ruby> [x](javascript:alert(1)) ![](http://bad.example/a.png) ![](https://cdn.example.com/a.png)',
        ].join('\n'),
      });
    assert.equal(okRes.status, 200);
    assert.ok(!okRes.body.html.includes('<script'));
    assert.ok(!okRes.body.html.includes('javascript:'));
    assert.ok(!okRes.body.html.includes('http://bad.example'));
    assert.ok(okRes.body.html.includes('<ruby>星<rt>ほし</rt></ruby>'));
    assert.match(okRes.body.html, /<img src="https:\/\/cdn\.example\.com\/a\.png"/);
  });
});

describe('Astro 侧与客户端编辑器的安全接线检查', () => {
  it('web/src/lib/data.ts 走共享 services/markdown.js 并导出 isPublic 校验', () => {
    const dataTs = fs.readFileSync(path.join(__dirname, '..', 'web', 'src', 'lib', 'data.ts'), 'utf8');
    assert.ok(dataTs.includes("path.join(repoRoot, 'services', 'markdown.js')"));
    assert.ok(dataTs.includes('markdown.renderSafeMarkdown'));
    assert.ok(!dataTs.includes("require(path.join(repoRoot, 'node_modules', 'marked'))"));
    assert.ok(dataTs.includes('export function isPublicWork'));
    assert.ok(dataTs.includes('export function isPublicChapter'));
  });

  it('web/src/pages/chapter/[id].astro 对未公开章节与未公开作品返回 404（与 Express 对齐）', () => {
    const astroPage = fs.readFileSync(
      path.join(__dirname, '..', 'web', 'src', 'pages', 'chapter', '[id].astro'),
      'utf8'
    );
    assert.ok(astroPage.includes('isPublicChapter'));
    assert.ok(astroPage.includes('isPublicWork'));
    assert.match(astroPage, /if\s*\(\s*!chapter\s*\|\|\s*!isPublicChapter\(chapter\)\s*\)/);
    assert.match(astroPage, /if\s*\(\s*!work\s*\|\|\s*!isPublicWork\(work\)\s*\)/);

    // 同步核实底层 services/content.js 判定语义
    assert.equal(content.isPublicChapter({ id: 'c1', hidden: false }), true);
    assert.equal(content.isPublicChapter({ id: 'c2', hidden: true }), false);
    assert.equal(content.isPublicChapter(null), false);
    assert.equal(content.isPublicWork({ id: 'w1', status: 'serializing' }), true);
    assert.equal(content.isPublicWork({ id: 'w2', status: 'completed' }), true);
    assert.equal(content.isPublicWork({ id: 'w3', status: 'draft' }), false);
    assert.equal(content.isPublicWork({ id: 'w4', status: 'pending_review' }), false);
    assert.equal(content.isPublicWork({ id: 'w5', status: 'hidden' }), false);
  });

  it('public/app.js EasyMDE 接入 /api/markdown/preview 并配置防御性 sanitizerFunction', () => {
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    assert.ok(appJs.includes("fetch('/api/markdown/preview'"));
    assert.ok(appJs.includes('previewRender: renderRemotePreview'));
    assert.ok(appJs.includes('sanitizerFunction: escapeHtml'));
  });
});
