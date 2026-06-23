'use strict';

function cloudflareConfigured() {
  return !!(process.env.CLOUDFLARE_EMAIL_ACCOUNT_ID && process.env.CLOUDFLARE_EMAIL_API_TOKEN && process.env.MAIL_FROM);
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
  const mail = {
    id: db.id(),
    to: message.to,
    subject: message.subject,
    body: message.body,
    provider: cloudflareConfigured() ? 'cloudflare' : 'log',
    status: cloudflareConfigured() ? 'queued' : 'logged',
    createdAt: Date.now()
  };
  d.mailLogs.unshift(mail);
  d.mailLogs = d.mailLogs.slice(0, 500);
  if (cloudflareConfigured()) {
    sendCloudflare(message)
      .then((result) => {
        mail.status = 'sent';
        mail.providerMessage = JSON.stringify(result);
        mail.sentAt = Date.now();
        db.write(d);
      })
      .catch((err) => {
        mail.status = 'error';
        mail.error = err.message;
        mail.failedAt = Date.now();
        db.write(d);
      });
  }
  return mail;
}

module.exports = { sendMail, cloudflareConfigured };
