'use strict';

const { Resend } = require('resend');

function resendConfigured() {
  return !!(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
}

function cloudflareConfigured() {
  return !!(process.env.CLOUDFLARE_EMAIL_ACCOUNT_ID && process.env.CLOUDFLARE_EMAIL_API_TOKEN && process.env.MAIL_FROM);
}

function deliveryDisabled() {
  return process.env.MAIL_DELIVERY_MODE === 'log' || !!process.env.TEST_DB_FILE;
}

function selectProvider() {
  if (deliveryDisabled()) return 'log';
  return resendConfigured() ? 'resend' : cloudflareConfigured() ? 'cloudflare' : 'log';
}

async function sendResend(message) {
  const client = new Resend(process.env.RESEND_API_KEY);
  const { data, error } = await client.emails.send({
    from: message.from || process.env.MAIL_FROM,
    to: message.to,
    subject: message.subject,
    html: message.html,
    text: message.body,
  });
  if (error) throw new Error(error.message || 'Resend request failed');
  return data;
}

async function sendCloudflare(message) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_EMAIL_ACCOUNT_ID}/email/sending/send`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.CLOUDFLARE_EMAIL_API_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      to: message.to,
      from: message.from || process.env.MAIL_FROM,
      subject: message.subject,
      html: message.html,
      text: message.body,
    }),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || payload.success === false) {
    const detail = payload.errors && payload.errors.length ? payload.errors.map((e) => e.message || e.code).join('; ') : res.statusText;
    throw new Error(detail || 'Cloudflare Email Service request failed');
  }
  return payload.result || {};
}

function sendMail(d, db, message) {
  if (!d.mailLogs) d.mailLogs = [];
  const provider = selectProvider();
  const mail = {
    id: db.id(),
    to: message.to,
    subject: message.subject,
    body: message.body,
    provider,
    status: provider === 'log' ? 'logged' : 'queued',
    createdAt: Date.now(),
  };
  d.mailLogs.unshift(mail);
  d.mailLogs = d.mailLogs.slice(0, 500);

  const send = provider === 'resend' ? sendResend : provider === 'cloudflare' ? sendCloudflare : null;
  if (send) {
    send(message).then(
      (result) => updateDelivery(db, mail.id, { status: 'sent', providerMessage: JSON.stringify(result), sentAt: Date.now() }),
      (err) => updateDelivery(db, mail.id, { status: 'error', error: err.message, failedAt: Date.now() }),
    ).catch((err) => console.error('Failed to record mail delivery status:', err));
  }
  return mail;
}

function updateDelivery(db, id, patch) {
  const latest = db.read();
  const mail = latest.mailLogs.find((entry) => entry.id === id);
  if (!mail) return;
  Object.assign(mail, patch);
  db.write(latest);
}

module.exports = { sendMail, resendConfigured, cloudflareConfigured, selectProvider };
