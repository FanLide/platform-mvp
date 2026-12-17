'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, it } = require('node:test');
const request = require('supertest');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-polish-'));
process.env.NODE_ENV = 'production';
process.env.DATA_DIR = dir;
process.env.TEST_DB_FILE = path.join(dir, 'app.json');
process.env.SESSION_SECRET = randomBytes(32).toString('hex');
const setupToken = process.env.ADMIN_SETUP_TOKEN = randomBytes(32).toString('hex');
const app = require('../server');
const db = require('../lib/db');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

function cookie(response, name) {
  return response.headers['set-cookie'].find((entry) => entry.startsWith(`${name}=`)).split(';', 1)[0];
}

it('protects the first registration, guides the admin to setup, and then accepts only ordinary registrations', async () => {
  const page = await request(app).get('/register').expect(200);
  assert.match(page.text, /<h1>首次设置：创建管理员账号<\/h1>/);
  assert.match(page.text, /name="adminSetupToken"/);
  assert.equal(page.text.includes(setupToken), false);
  const csrf = cookie(page, 'csrf');
  const register = (fields) => request(app).post('/register').set('Cookie', csrf).type('form')
    .send({ _csrf: csrf.slice('csrf='.length), password: 'test-user-password', ...fields });
  const first = { firstAdmin: '1', email: 'owner@example.test' };
  await register(first).expect(403);
  const rejected = await register({ ...first, adminSetupToken: 'incorrect' }).expect(403);
  assert.equal(rejected.text.includes('incorrect'), false);
  assert.equal(db.read().users.length, 0);

  const created = await register({ ...first, adminSetupToken: setupToken }).expect(302)
    .expect('Location', '/verify-email-sent?next=%2Fadmin');
  const adminSession = cookie(created, 'session');
  const next = await request(app).get(created.headers.location).set('Cookie', adminSession).expect(200);
  assert.match(next.text, /class="btn primary" href="\/admin"/);

  const admin = db.read().users.find((user) => user.email === first.email);
  const verification = db.read().emailVerificationTokens.find((token) => token.userId === admin.id);
  const verified = await request(app).get(`/verify-email/${verification.token}`).expect(200);
  assert.match(verified.text, /class="btn primary" href="\/admin"/);
  await request(app).get('/admin').set('Cookie', cookie(verified, 'session')).expect(200);

  const normalPage = await request(app).get('/register').expect(200);
  assert.doesNotMatch(normalPage.text, /name="adminSetupToken"|首次设置：创建管理员账号/);
  await register({ ...first, email: 'stale@example.test', adminSetupToken: setupToken }).expect(409);
  const reader = await register({ email: 'reader@example.test', role: 'admin' }).expect(302);
  await request(app).get('/admin').set('Cookie', cookie(reader, 'session')).expect(403);
  assert.deepEqual(db.read().users.map(({ email, role }) => [email, role]), [
    ['owner@example.test', 'admin'], ['reader@example.test', 'user'],
  ]);
});

function runFreshProcess(code, env) {
  execFileSync(process.execPath, ['-e', code], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, ...env },
    timeout: 5000,
  });
}

it('does not allow an anonymous visitor to bootstrap an unconfigured production database', () => {
  runFreshProcess(`
    const assert = require('node:assert/strict');
    const request = require('supertest');
    const app = require('./server');
    (async () => {
      const page = await request(app).get('/register').expect(503);
      assert.doesNotMatch(page.text, /action="\\/register"/);
      const csrf = page.headers['set-cookie'].find((entry) => entry.startsWith('csrf=')).split(';')[0];
      await request(app).post('/register').set('Cookie', csrf).type('form')
        .send({ email: 'visitor@example.test', password: 'test-user-password', _csrf: csrf.slice(5) }).expect(503);
      assert.equal(require('./lib/db').read().users.length, 0);
    })().catch((err) => { console.error(err); process.exitCode = 1; });
  `, { ADMIN_SETUP_TOKEN: '', TEST_DB_FILE: path.join(dir, 'locked.json') });
});

it('starts without a demo when requested and targets only the built-in demo on restart', () => {
  const filename = path.join(dir, 'demo.json');
  const start = (disabled) => {
    runFreshProcess("require('./lib/db').ready.catch((err) => { console.error(err); process.exitCode = 1; });", {
      DISABLE_DEMO_CONTENT: String(disabled), TEST_DB_FILE: filename,
    });
    return JSON.parse(fs.readFileSync(filename, 'utf8'));
  };
  const empty = start(true);
  assert.deepEqual([empty.works, empty.chapters], [[], []]);
  fs.unlinkSync(filename);
  const seeded = start(false);
  const [demo] = seeded.works;
  const [demoChapter] = seeded.chapters;
  assert.equal(demo.slug, 'honnoji');

  const owner = { id: 'owner', email: 'owner@example.test' };
  const realWork = { id: 'operator-work', slug: 'operator-work' };
  const realChapter = { id: 'operator-chapter', workId: realWork.id };
  const fixture = { ...seeded, users: [owner], works: [demo, realWork], chapters: [...seeded.chapters, realChapter] };
  for (const key of ['library', 'reviews', 'workFollows']) {
    fixture[key] = [{ userId: owner.id, workId: demo.id }, { userId: owner.id, workId: realWork.id }];
  }
  fixture.progress = [{ userId: owner.id, chapterId: demoChapter.id }, { userId: owner.id, chapterId: realChapter.id }];
  fs.writeFileSync(filename, JSON.stringify(fixture));

  const cleaned = start(true);
  assert.deepEqual(cleaned.works.map((work) => work.id), [realWork.id]);
  assert.deepEqual(cleaned.chapters.map((chapter) => chapter.id), [realChapter.id]);
  assert.equal(cleaned.users[0].email, owner.email);
  for (const key of ['library', 'reviews', 'workFollows']) {
    assert.deepEqual(cleaned[key], [{ userId: owner.id, workId: realWork.id }]);
  }
  assert.deepEqual(cleaned.progress, [{ userId: owner.id, chapterId: realChapter.id }]);
  assert.deepEqual(start(false).works, cleaned.works);

  // A work extended by the operator must not be mistaken for disposable demo data.
  const newChapter = { id: 'new-chapter', workId: demo.id };
  fs.writeFileSync(filename, JSON.stringify({ ...fixture, chapters: [...fixture.chapters, newChapter] }));
  assert.ok(start(true).chapters.some((chapter) => chapter.id === newChapter.id));

  // A separately created work using the old demo's slug is not the built-in work.
  fs.writeFileSync(filename, JSON.stringify({ ...cleaned, works: [{ ...realWork, slug: demo.slug }] }));
  assert.equal(start(true).works[0].id, realWork.id);
});

it('links to three distinct legal drafts that are public but not indexed', async () => {
  const home = await request(app).get('/').set('Cookie', 'lang=ja').expect(200);
  for (const [slug, title, section] of [
    ['tokushoho', '特定商取引法に基づく表記', '事業者情報'],
    ['terms', '利用規約', '投稿・知的財産権'],
    ['privacy', 'プライバシーポリシー', '取得する情報と利用目的'],
  ]) {
    const url = `/legal/${slug}`;
    assert.ok(home.text.includes(`href="${url}"`));
    const page = await request(app).get(url).set('Cookie', 'lang=ja').expect(200);
    assert.ok(page.text.includes(`<h1 lang="ja">${title}</h1>`));
    assert.ok(page.text.includes(`<h2>${section}</h2>`));
    assert.match(page.text, /審査前の草案/);
    assert.match(page.text, /name="robots" content="noindex,follow"/);
  }
});
