'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { it, after } = require('node:test');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-mvp-dbwrite-'));
const filename = process.env.TEST_DB_FILE = path.join(dir, 'db.json');
const db = require('../lib/db');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

it('replaces the JSON atomically so an open reader still sees the complete previous state', () => {
  const data = db.read();
  const oldReader = fs.openSync(filename, 'r');
  try {
    data.users.push({ id: 'atomic-test', email: 'atomic@example.com' });
    db.write(data);
    const previous = JSON.parse(fs.readFileSync(oldReader, 'utf8'));
    assert.equal(previous.users.some((user) => user.id === 'atomic-test'), false);
    assert.equal(db.read().users.find((user) => user.id === 'atomic-test').email, 'atomic@example.com');
  } finally {
    fs.closeSync(oldReader);
  }
  assert.deepEqual(fs.readdirSync(dir), ['db.json']);
});

it('publishes each successive update without leaving temporary files', () => {
  for (const title of ['first', 'second', 'third']) {
    const data = db.read();
    data.siteSettings.heroText.customTitle = title;
    db.write(data);
    assert.equal(JSON.parse(fs.readFileSync(filename, 'utf8')).siteSettings.heroText.customTitle, title);
  }
  assert.deepEqual(fs.readdirSync(dir), ['db.json']);
});
