'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setImmediate: settle } = require('node:timers/promises');
const { it, after } = require('node:test');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-mvp-notify-'));
process.env.DATA_DIR = dir;
process.env.DATABASE_URL = '';
delete process.env.TEST_DB_FILE;
process.env.MAIL_DELIVERY_MODE = 'send';
process.env.RESEND_API_KEY = '';
process.env.CLOUDFLARE_EMAIL_ACCOUNT_ID = 'test-account';
process.env.CLOUDFLARE_EMAIL_API_TOKEN = 'test-token';
process.env.MAIL_FROM = 'sender@example.com';
const db = require('../lib/db');
const { sendMail } = require('../lib/notify');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const message = { to: 'reader@example.com', subject: 'Test notification', body: 'Message' };

for (const status of ['sent', 'error', 'evicted']) {
  it(`does not overwrite intervening database changes on mail ${status}`, async (t) => {
    let release;
    const providerRequest = new Promise((resolve) => { release = resolve; });
    t.mock.method(globalThis, 'fetch', () => providerRequest);

    const original = db.read();
    const mail = sendMail(original, db, message);
    db.write(original);

    const intervening = db.read();
    intervening.siteSettings.heroText.customTitle = `Concurrent edit: ${status}`;
    intervening.mailLogs.unshift({ id: `new-mail-${status}`, status: 'logged' });
    if (status === 'evicted') intervening.mailLogs = intervening.mailLogs.filter((entry) => entry.id !== mail.id);
    db.write(intervening);

    release(status === 'error'
      ? new Response(JSON.stringify({ success: false, errors: [{ message: 'Address rejected' }] }), { status: 400 })
      : new Response(JSON.stringify({ success: true, result: { id: 'provider-id' } })));
    await settle();

    const latest = db.read();
    const updated = latest.mailLogs.find((entry) => entry.id === mail.id);
    assert.equal(latest.siteSettings.heroText.customTitle, `Concurrent edit: ${status}`);
    assert.equal(latest.mailLogs[0].id, `new-mail-${status}`);
    if (status === 'evicted') {
      assert.equal(updated, undefined);
    } else if (status === 'sent') {
      assert.equal(updated.status, 'sent');
      assert.deepEqual(JSON.parse(updated.providerMessage), { id: 'provider-id' });
    } else {
      assert.equal(updated.status, 'error');
      assert.equal(updated.error, 'Address rejected');
    }
  });
}
