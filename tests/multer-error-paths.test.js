'use strict';

// 上传错误路径安全网（multer 2.x 升级前置）。
// 必须在 require('../server') 之前设置环境变量：
//   - DATA_DIR      → 上传目录落到仓库外的临时目录，不污染 public/uploads
//   - TEST_DB_FILE  → 数据库落到同一个临时目录
// 跑完整个临时目录被删除，不在工作树留下任何文件。
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-mvp-multer-'));
process.env.DATA_DIR = TMP_DIR;
process.env.TEST_DB_FILE = path.join(TMP_DIR, 'db.json');

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const http = require('node:http');

const app = require('../server');
const db = require('../lib/db');

const UPLOAD_DIR = path.join(TMP_DIR, 'uploads');
const REPO_ROOT = path.join(__dirname, '..');

// 全文件共用一个 HTTP server：supertest 的 request(app) 每次都会新建/关闭一个临时监听端口，
// 在 node --test 并行跑多个文件时容易出现 keep-alive 连接串到已关闭端口的偶发异常响应。
// 这里固定一个端口，所有请求带 Connection: close，不复用连接；请求路径与生产完全一致。
let SERVER = null;
let BASE_URL = '';

// ── 清理临时目录（不留残留文件） ────────────────────────────────
after(() => {
  if (SERVER) { try { SERVER.close(); } catch (_) {} }
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch (_) {}
});

// ── 会话辅助 ───────────────────────────────────────────────────
function cookieVal(res, name) {
  const cs = res.headers['set-cookie'] || [];
  const c = cs.find((s) => s.startsWith(name + '='));
  return c ? c.split('=')[1].split(';')[0] : '';
}

// 把响应里的指定 cookie 拼成 Cookie 头：错误路径测试用独立请求（不复用 keep-alive 连接），
// 避免被服务端中途断开的超大上传污染后续请求。
function cookieHeader(res, names) {
  const setCookies = res.headers['set-cookie'] || [];
  return names
    .map((name) => {
      const hit = setCookies.find((s) => s.startsWith(name + '='));
      return hit ? hit.split(';')[0] : null;
    })
    .filter(Boolean)
    .join('; ');
}

async function freshAgent() {
  const email = `multer${Date.now()}${Math.floor(Math.random() * 1000)}@mvptest.com`;
  const agent = request.agent(BASE_URL);
  const r0 = await agent.get('/');
  const csrf = cookieVal(r0, 'csrf');
  const r1 = await agent.post('/register').type('form')
    .send({ email, name: 'Multer Tester', password: 'pw-test-123', next: '/', _csrf: csrf });
  const token = cookieVal(r1, 'csrf') || csrf;
  return { agent, email, csrf: token, cookie: cookieHeader(r1, ['session', 'csrf']) };
}

async function freshAdminAgent() {
  const s = await freshAgent();
  const data = db.read();
  const u = data.users.find((x) => x.email === s.email);
  u.role = 'admin';
  db.write(data);
  const lr = await s.agent.get('/login');
  const csrf = cookieVal(lr, 'csrf') || s.csrf;
  const l1 = await s.agent.post('/login').type('form')
    .send({ email: s.email, password: 'pw-test-123', next: '/', _csrf: csrf });
  const token = cookieVal(l1, 'csrf') || csrf;
  return { ...s, csrf: token, cookie: cookieHeader(l1, ['session', 'csrf']) };
}

// 真实作者账号（/creator/apply → 管理员批准），用于覆盖作者工作台。
async function freshApprovedAuthor(admin) {
  const s = await freshAgent();
  const apply = await s.agent.post('/creator/apply').type('form').send({
    _csrf: s.csrf,
    displayName: '错误路径作者',
    authorType: 'both',
    genres: ['history'],
    ageRange: '25-34',
    bio: '上传错误路径测试用作者',
    sampleUrl: '',
  });
  assert.equal(apply.status, 302);

  const data = db.read();
  const appItem = data.authorApplications.find((a) => a.userEmail === s.email);
  assert.ok(appItem, '作者申请应已创建');
  const approved = await admin.agent.post('/admin/authors/' + appItem.id + '/approve').type('form')
    .send({ _csrf: admin.csrf, reviewNote: 'ok' });
  assert.equal(approved.status, 302);
  return s;
}

// ── 文件样本 ───────────────────────────────────────────────────
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);
const TXT = Buffer.from('plain text, not an image');
const AUDIO_MP3 = Buffer.from('ID3fake');
const VIDEO_MP4 = Buffer.from('ftypfake');

const IMAGE_PNG = { filename: 'cover.png', contentType: 'image/png', body: PNG };
const TEXT_PLAIN = { filename: 'notes.txt', contentType: 'text/plain', body: TXT };
const AUDIO_FILE = { filename: 'chapter.mp3', contentType: 'audio/mpeg', body: AUDIO_MP3 };
const VIDEO_FILE = { filename: 'clip.mp4', contentType: 'video/mp4', body: VIDEO_MP4 };

// 超过 multer limits.fileSize（500MB）的稀疏文件：用 ftruncate 创建，避免占用磁盘。
let BIG_FILE = null;
function bigFile() {
  if (!BIG_FILE) {
    const p = path.join(TMP_DIR, 'big.bin');
    const fd = fs.openSync(p, 'w');
    fs.ftruncateSync(fd, 500 * 1024 * 1024 + 1024);
    fs.closeSync(fd);
    BIG_FILE = p;
  }
  return BIG_FILE;
}

// ── 请求辅助 ───────────────────────────────────────────────────
// supertest 的 request(app) 每次调用都会新建/关闭一个临时监听端口；本文件统一走固定端口，
// 避免并行跑多个测试文件时出现 keep-alive 连接串到已关闭端口的偶发异常响应。
// 每次请求都带 Connection: close，不复用连接。
function post(session, url) {
  return request(BASE_URL).post(url).set('Cookie', session.cookie).set('Connection', 'close');
}

// 超大文件上传：服务端在 limits.fileSize 处拒绝并主动断开会话，客户端写 body 时会收到 EPIPE。
// 这里用裸 HTTP 手动发送 multipart：先写出足够多的字节触发上限，再从响应侧读取状态码，
// 忽略客户端侧的写错误（服务端已明确拒绝，连接被关闭是预期行为）。
function rawOversizePost(session, url, { field, filename, contentType, filePath, boundary }) {
  return new Promise((resolve, reject) => {
    const target = new URL(url, BASE_URL);
    const req = http.request({
      host: target.hostname,
      port: target.port,
      method: 'POST',
      path: target.pathname + target.search,
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Cookie': session.cookie,
        Connection: 'close',
      },
    });
    let settled = false;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      try { stream.destroy(); } catch (_) {}
      try { req.destroy(); } catch (_) {}
      fn(arg);
    };
    req.on('error', (err) => finish(reject, err)); // 未收到响应就失败
    req.on('response', (res) => {
      // 响应头一到就停止继续推送文件字节（服务端已判定超限并关闭连接）。
      try { stream.destroy(); } catch (_) {}
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => finish(resolve, { status: res.statusCode, text: body }));
      res.on('error', () => finish(resolve, { status: res.statusCode, text: body }));
    });
    // 手动拼 multipart：一个字段 + 一个超大文件
    req.write(`--${boundary}\r\n`);
    req.write(`Content-Disposition: form-data; name="_csrf"\r\n\r\n${session.csrf}\r\n`);
    req.write(`--${boundary}\r\n`);
    req.write(`Content-Disposition: form-data; name="${field}"; filename="${filename}"\r\n`);
    req.write(`Content-Type: ${contentType}\r\n\r\n`);
    const stream = fs.createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 });
    stream.on('error', () => { /* 服务端断开导致读错误，忽略 */ });
    stream.pipe(req, { end: false });
    stream.on('end', () => { try { req.end(`\r\n--${boundary}--\r\n`); } catch (_) {} });
  });
}

// ── 断言 ───────────────────────────────────────────────────────
function assertNoLeak(res, label) {
  const body = String(res.text || '');
  assert.ok(!/\bat\s+\S+\s+\([^)]*:\d+:\d+\)/.test(body), `${label}：响应体不应包含堆栈`);
  assert.ok(!body.includes(REPO_ROOT), `${label}：响应体不应包含仓库绝对路径`);
  assert.ok(!body.includes(TMP_DIR), `${label}：响应体不应包含服务器临时目录路径`);
  assert.ok(!body.includes('node_modules'), `${label}：响应体不应包含依赖路径`);
  assert.ok(!/\/(Users|Volumes|home)\//.test(body), `${label}：响应体不应包含服务器绝对路径`);
}

function uploadDirListing() {
  try { return fs.readdirSync(UPLOAD_DIR).sort(); } catch (_) { return []; }
}

// 错误请求之后，服务器必须仍然可用（不崩溃、不挂起）。
async function assertServerAlive(label) {
  const res = await request(BASE_URL).get('/healthz').set('Connection', 'close');
  assert.equal(res.status, 200, `${label}：错误请求之后 /healthz 仍应可用`);
}

// ── 上传端点清单 ───────────────────────────────────────────────
// typeFilter: 该字段是否受 fileFilter 类型限制（false = 字段不在 ALLOWED_TYPES 中，类型过滤不适用）。
// missingFile: 缺少文件字段时该端点的预期行为。
//   'optional'  → 文件可选，正常成功（302/200）
//   'required'  → 文件必填，页面回显错误提示（当前实现是 200 表单回显，见报告）
const CASES = [
  {
    name: 'POST /admin/media（后台媒体库，asset 单文件）',
    url: '/admin/media',
    role: 'admin',
    form: () => ({ title: '错误路径测试' }),
    fileField: 'asset',
    typeFilter: true,
    good: IMAGE_PNG,
    bad: TEXT_PLAIN,
    oversize: { field: 'asset', filename: 'big.png', contentType: 'image/png' },
    missingFile: 'required',
    missingFileContains: '请选择文件',
    happyCoveredElsewhere: true,
  },
  {
    name: 'POST /admin/hero-images（后台 Hero 图，heroImage 单文件）',
    url: '/admin/hero-images',
    role: 'admin',
    form: () => ({ title_zh: '错误路径测试' }),
    fileField: 'heroImage',
    typeFilter: false, // heroImage 不在 ALLOWED_TYPES → 不过滤类型
    good: IMAGE_PNG,
    bad: TEXT_PLAIN,
    oversize: { field: 'heroImage', filename: 'big.png', contentType: 'image/png' },
    missingFile: 'required',
    missingFileContains: '请选择图片文件',
    happyCoveredElsewhere: true,
  },
  {
    name: 'POST /admin/work（后台新建作品，cover 单文件）',
    url: '/admin/work',
    role: 'admin',
    form: (i) => ({ title: '错误路径作品', slug: `multer-err-work-${Date.now()}-${i}`, lang: 'zh', type: 'novel', status: 'draft', returnTo: 'edit' }),
    fileField: 'cover',
    typeFilter: true,
    good: IMAGE_PNG,
    bad: TEXT_PLAIN,
    oversize: { field: 'cover', filename: 'big.png', contentType: 'image/png' },
    missingFile: 'optional',
    happyCoveredElsewhere: true,
  },
  {
    name: 'POST /admin/work/:id/edit（后台编辑作品，cover 单文件）',
    url: '/admin/work/w_honnoji/edit',
    role: 'admin',
    form: () => ({ title: '本能寺、化学で覆す', slug: 'honnoji', lang: 'ja', type: 'novel', status: 'serializing' }),
    fileField: 'cover',
    typeFilter: true,
    good: IMAGE_PNG,
    bad: TEXT_PLAIN,
    oversize: { field: 'cover', filename: 'big.png', contentType: 'image/png' },
    missingFile: 'optional',
  },
  {
    name: 'POST /admin/work/:id/chapter（后台新建章节，images/audio/video 多字段）',
    url: '/admin/work/w_honnoji/chapter',
    role: 'admin',
    form: (i) => ({ title: `错误路径章节 ${i}`, index: String(8 + (i % 2)), access: 'FREE' }),
    fileField: 'video',
    typeFilter: true,
    good: VIDEO_FILE,
    bad: TEXT_PLAIN,
    oversize: { field: 'video', filename: 'big.mp4', contentType: 'video/mp4' },
    missingFile: 'optional',
  },
  {
    name: 'POST /admin/chapter/:id/edit（后台编辑章节，多字段）',
    url: '/admin/chapter/c_prologue/edit',
    role: 'admin',
    form: () => ({ title: '序章　誰にも見えなかった少年', index: '0', access: 'FREE' }),
    fileField: 'video',
    typeFilter: true,
    good: VIDEO_FILE,
    bad: TEXT_PLAIN,
    oversize: { field: 'video', filename: 'big.mp4', contentType: 'video/mp4' },
    missingFile: 'optional',
  },
  {
    name: 'POST /author/work（作者工作台新建作品，cover 单文件）',
    url: '/author/work',
    role: 'admin', // 管理员同样通过 requireApprovedAuthor
    form: (i) => ({ title: '作者错误路径作品', slug: `multer-err-author-work-${Date.now()}-${i}`, lang: 'zh', type: 'novel', genre: 'history' }),
    fileField: 'cover',
    typeFilter: true,
    good: IMAGE_PNG,
    bad: TEXT_PLAIN,
    oversize: { field: 'cover', filename: 'big.png', contentType: 'image/png' },
    missingFile: 'optional',
  },
  {
    name: 'POST /author/work/:id/edit（作者工作台编辑作品，cover 单文件）',
    url: '/author/work/w_honnoji/edit',
    role: 'admin',
    form: () => ({ title: '本能寺、化学で覆す', slug: 'honnoji', lang: 'ja', type: 'novel', genre: 'history-time-travel' }),
    fileField: 'cover',
    typeFilter: true,
    good: IMAGE_PNG,
    bad: TEXT_PLAIN,
    oversize: { field: 'cover', filename: 'big.png', contentType: 'image/png' },
    missingFile: 'optional',
  },
  {
    name: 'POST /author/work/:id/chapter（作者工作台新建章节，多字段）',
    url: '/author/work/w_honnoji/chapter',
    role: 'admin',
    form: (i) => ({ title: `作者错误路径章节 ${i}`, index: String(6 + (i % 2)), text: '作者正文' }),
    fileField: 'video',
    typeFilter: true,
    good: VIDEO_FILE,
    bad: TEXT_PLAIN,
    oversize: { field: 'video', filename: 'big.mp4', contentType: 'video/mp4' },
    missingFile: 'optional',
  },
  {
    name: 'POST /author/chapter/:id/edit（作者工作台编辑章节，多字段）',
    url: '/author/chapter/c_prologue/edit',
    role: 'admin',
    form: () => ({ title: '序章　誰にも見えなかった少年', index: '0' }),
    fileField: 'video',
    typeFilter: true,
    good: VIDEO_FILE,
    bad: TEXT_PLAIN,
    oversize: { field: 'video', filename: 'big.mp4', contentType: 'video/mp4' },
    missingFile: 'optional',
  },
  {
    name: 'POST /author/chapter/:id/revision（作者工作台提交改稿，多字段）',
    url: '/author/chapter/c_prologue/revision',
    role: 'admin',
    form: () => ({ title: '序章　誰にも見えなかった少年', index: '0', note: '改稿测试' }),
    fileField: 'video',
    typeFilter: true,
    good: VIDEO_FILE,
    bad: TEXT_PLAIN,
    oversize: { field: 'video', filename: 'big.mp4', contentType: 'video/mp4' },
    missingFile: 'optional',
  },
  {
    name: 'POST /profile/details（用户资料，avatar/banner 多字段）',
    url: '/profile/details',
    role: 'user',
    form: (i) => ({ name: 'Multer Tester', handle: `multer-tester-${Date.now()}-${i}` }),
    fileField: 'avatar',
    typeFilter: true,
    good: IMAGE_PNG,
    bad: TEXT_PLAIN,
    oversize: { field: 'avatar', filename: 'big.png', contentType: 'image/png' },
    missingFile: 'optional',
  },
];

describe('multer 上传错误路径', () => {
  let admin;
  let user;
  let counter = 0;
  const nextIndex = () => (counter += 1);

  before(async () => {
    SERVER = app.listen(0);
    await new Promise((resolve, reject) => {
      SERVER.once('listening', resolve);
      SERVER.once('error', reject);
    });
    BASE_URL = `http://127.0.0.1:${SERVER.address().port}`;
    admin = await freshAdminAgent();
    user = await freshAgent();
  });

  for (const c of CASES) {
    describe(c.name, () => {
      const session = () => (c.role === 'admin' ? admin : user);

      it(c.typeFilter
        ? '不允许的文件类型被干净拒绝（4xx，不 500）'
        : '字段不在 ALLOWED_TYPES 内：类型过滤不适用，请求正常处理且不 5xx', async () => {
        const s = session();
        const before = uploadDirListing();
        const res = await post(s, c.url)
          .field('_csrf', s.csrf)
          .field('title', '类型处理')
          .attach(c.fileField, c.bad.body, { filename: c.bad.filename, contentType: c.bad.contentType });

        if (c.typeFilter) {
          assert.ok(res.status >= 400 && res.status < 500, `期望 4xx，实际 ${res.status}`);
          assertNoLeak(res, '类型被拒');
          assert.deepEqual(uploadDirListing(), before, '被拒的上传不应留下文件');
        } else {
          assert.ok(res.status < 500, `不应 5xx，实际 ${res.status}`);
          assertNoLeak(res, '类型过滤不适用');
        }
        await assertServerAlive('类型处理');
      });

      it('未声明的字段名被干净拒绝（4xx，不 500）', async () => {
        const s = session();
        const before = uploadDirListing();
        const res = await post(s, c.url)
          .field('_csrf', s.csrf)
          .attach('unexpected_field_name', c.good.body, { filename: c.good.filename, contentType: c.good.contentType });

        assert.ok(res.status >= 400 && res.status < 500, `期望 4xx，实际 ${res.status}`);
        assertNoLeak(res, '未声明字段');
        assert.deepEqual(uploadDirListing(), before, '被拒的上传不应留下文件');
        await assertServerAlive('未声明字段');
      });

      it('畸形 multipart 请求体被干净拒绝（4xx，不 500）', async () => {
        const s = session();
        const before = uploadDirListing();
        const res = await post(s, c.url)
          .set('Content-Type', 'multipart/form-data; boundary=----MulterBoundary')
          .send('--MulterBoundary\r\nContent-Disposition: form-data; name="asset"; filename="a.png"\r\n\r\nbroken');

        assert.ok(res.status >= 400 && res.status < 500, `期望 4xx，实际 ${res.status}`);
        assertNoLeak(res, '畸形 multipart');
        assert.deepEqual(uploadDirListing(), before, '畸形请求不应留下文件');
        await assertServerAlive('畸形 multipart');
      });

      it('空 multipart 请求体被干净拒绝（4xx，不 500）', async () => {
        const s = session();
        const before = uploadDirListing();
        const res = await post(s, c.url)
          .set('Content-Type', 'multipart/form-data; boundary=----MulterBoundary')
          .send('');

        assert.ok(res.status >= 400 && res.status < 500, `期望 4xx，实际 ${res.status}`);
        assertNoLeak(res, '空 multipart');
        assert.deepEqual(uploadDirListing(), before, '空请求不应留下文件');
        await assertServerAlive('空 multipart');
      });

      it('缺少文件字段时不崩溃、不 5xx', async () => {
        const s = session();
        const before = uploadDirListing();
        const req = post(s, c.url).field('_csrf', s.csrf);
        for (const [k, v] of Object.entries(c.form(nextIndex()))) req.field(k, v);
        const res = await req;

        assert.ok(res.status < 500, `缺少文件字段不应 5xx，实际 ${res.status}`);
        if (c.missingFile === 'required') {
          assert.equal(res.status, 200, '文件必填端点当前回显表单提示');
          assert.ok(res.text.includes(c.missingFileContains), `应包含错误提示「${c.missingFileContains}」`);
        } else {
          assert.ok(res.status < 400, `文件可选端点缺少文件应正常处理，实际 ${res.status}`);
        }
        assertNoLeak(res, '缺少文件字段');
        assert.deepEqual(uploadDirListing(), before, '缺少文件字段不应留下文件');
        await assertServerAlive('缺少文件字段');
      });

      it('超大文件（超过 limits.fileSize）被干净拒绝（4xx，不 500，不留残file）', async () => {
        const s = session();
        const before = uploadDirListing();
        const res = await rawOversizePost(s, c.url, {
          field: c.oversize.field,
          filename: c.oversize.filename,
          contentType: c.oversize.contentType,
          filePath: bigFile(),
          boundary: '----MulterBigBoundary',
        });

        assert.ok(res.status >= 400 && res.status < 500, `期望 4xx，实际 ${res.status}`);
        assertNoLeak(res, '超大文件');
        assert.deepEqual(uploadDirListing(), before, '超大文件被拒不应留下文件');
        await assertServerAlive('超大文件');
      });
    });
  }

  // fileFilter 的两条额外规则：音频必须同时满足 mime 白名单与 .mp3/.m4a 扩展名。
  describe('音频文件规则（fileFilter 细项）', () => {
    it('扩展名不是 mp3/m4a 的音频被干净拒绝（4xx，不 500）', async () => {
      const before = uploadDirListing();
      const res = await post(admin, '/admin/work/w_honnoji/chapter')
        .field('_csrf', admin.csrf)
        .field('title', '音频扩展名错误测试')
        .field('index', '3')
        .field('access', 'FREE')
        .attach('audio_zh', Buffer.from('RIFFfake'), { filename: 'chapter.wav', contentType: 'audio/wav' });

      assert.ok(res.status >= 400 && res.status < 500, `期望 4xx，实际 ${res.status}`);
      assertNoLeak(res, '音频扩展名错误');
      assert.deepEqual(uploadDirListing(), before, '被拒的音频不应留下文件');
      await assertServerAlive('音频扩展名错误');
    });

    it('mime 不在白名单但扩展名正确（mp3）的音频被干净拒绝（4xx，不 500）', async () => {
      const before = uploadDirListing();
      const res = await post(admin, '/admin/work/w_honnoji/chapter')
        .field('_csrf', admin.csrf)
        .field('title', '音频 mime 错误测试')
        .field('index', '3')
        .field('access', 'FREE')
        .attach('audio_zh', Buffer.from('ID3fake'), { filename: 'chapter.mp3', contentType: 'application/octet-stream' });

      assert.ok(res.status >= 400 && res.status < 500, `期望 4xx，实际 ${res.status}`);
      assertNoLeak(res, '音频 mime 错误');
      assert.deepEqual(uploadDirListing(), before, '被拒的音频不应留下文件');
      await assertServerAlive('音频 mime 错误');
    });
  });

  // multer limits：同一字段超出 maxCount（audio_zh maxCount=1）。
  describe('超出 maxCount 的多文件上传', () => {
    it('同一字段上传两个音频被干净拒绝（4xx，不 500，不留残file）', async () => {
      const before = uploadDirListing();
      const res = await post(admin, '/admin/work/w_honnoji/chapter')
        .field('_csrf', admin.csrf)
        .field('title', '多文件上限测试')
        .field('index', '2')
        .field('access', 'FREE')
        .attach('audio_zh', AUDIO_FILE.body, { filename: 'a.mp3', contentType: AUDIO_FILE.contentType })
        .attach('audio_zh', AUDIO_FILE.body, { filename: 'b.mp3', contentType: AUDIO_FILE.contentType });

      assert.ok(res.status >= 400 && res.status < 500, `期望 4xx，实际 ${res.status}`);
      assertNoLeak(res, '多文件上限');
      assert.deepEqual(uploadDirListing(), before, '超出上限不应留下文件');
      await assertServerAlive('多文件上限');
    });
  });

  // 成功路径对照：每个被测端点至少一条 happy-path 上传仍然成功。
  describe('成功路径对照（上传仍然可用）', () => {
    for (const c of CASES) {
      if (c.happyCoveredElsewhere) continue; // tests/mvp.test.js 已覆盖 /admin/media、/admin/hero-images、/admin/work
      it(`${c.name}：合法文件上传成功`, async () => {
        const s = c.role === 'admin' ? admin : user;
        const req = post(s, c.url).field('_csrf', s.csrf);
        for (const [k, v] of Object.entries(c.form(nextIndex()))) req.field(k, v);
        req.attach(c.fileField, c.good.body, { filename: c.good.filename, contentType: c.good.contentType });
        const res = await req;

        assert.ok(res.status < 400, `合法上传应成功，实际 ${res.status}`);
        assertNoLeak(res, '成功上传');
      });
    }

    it('POST /profile/details：合法头像上传成功', async () => {
      const res = await post(user, '/profile/details')
        .field('_csrf', user.csrf)
        .field('name', 'Multer Tester')
        .field('handle', `multer-tester-ok-${Date.now()}`)
        .attach('avatar', PNG, { filename: 'avatar.png', contentType: 'image/png' });
      assert.ok(res.status < 400, `合法上传应成功，实际 ${res.status}`);
      assertNoLeak(res, '头像上传');
    });

    it('作者工作台：真实作者账号上传封面成功', async () => {
      const author = await freshApprovedAuthor(admin);
      const slug = `multer-err-author-${Date.now()}`;
      const res = await author.agent.post('/author/work')
        .field('_csrf', author.csrf)
        .field('title', '作者封面测试')
        .field('slug', slug)
        .field('lang', 'zh')
        .field('type', 'novel')
        .field('genre', 'history')
        .attach('cover', PNG, { filename: 'cover.png', contentType: 'image/png' });
      assert.equal(res.status, 302);

      const data = db.read();
      const work = data.works.find((w) => w.slug === slug);
      assert.ok(work, '作者应能创建作品');
      assert.ok(work.cover.startsWith('/uploads/'), '封面应保存为上传 URL');
    });

    it('章节端点：合法配图上传成功（images 字段）', async () => {
      const res = await post(admin, '/admin/work/w_honnoji/chapter')
        .field('_csrf', admin.csrf)
        .field('title', '配图上传成功测试')
        .field('index', '5')
        .field('access', 'FREE')
        .attach('images', PNG, { filename: 'scene.png', contentType: 'image/png' });
      assert.ok(res.status < 400, `合法上传应成功，实际 ${res.status}`);
    });

    it('章节端点：合法音频上传成功（audio_zh 字段，仅 mp3/m4a）', async () => {
      const res = await post(admin, '/admin/work/w_honnoji/chapter')
        .field('_csrf', admin.csrf)
        .field('title', '音频上传成功测试')
        .field('index', '4')
        .field('access', 'FREE')
        .attach('audio_zh', AUDIO_FILE.body, { filename: AUDIO_FILE.filename, contentType: AUDIO_FILE.contentType });
      assert.ok(res.status < 400, `合法上传应成功，实际 ${res.status}`);
    });
  });

  // 错误响应不得泄露内部信息（堆栈 / 服务器路径）。
  describe('错误响应不泄露内部信息', () => {
    it('类型被拒的响应体不含堆栈与服务器路径', async () => {
      const res = await post(admin, '/admin/media')
        .field('_csrf', admin.csrf)
        .attach('asset', TXT, { filename: 'notes.txt', contentType: 'text/plain' });
      assert.ok(res.status >= 400 && res.status < 500);
      assertNoLeak(res, '泄露检查');
    });

    it('畸形 multipart 的响应体不含堆栈与服务器路径', async () => {
      const res = await post(admin, '/admin/media')
        .set('Content-Type', 'multipart/form-data; boundary=----MulterBoundary')
        .send('--MulterBoundary\r\nContent-Disposition: form-data; name="asset"; filename="a.png"\r\n\r\nbroken');
      assert.ok(res.status >= 400 && res.status < 500);
      assertNoLeak(res, '泄露检查');
    });
  });
});
