'use strict';

function sendMail(d, db, message) {
  if (!d.mailLogs) d.mailLogs = [];
  const mail = {
    id: db.id(),
    to: message.to,
    subject: message.subject,
    body: message.body,
    status: process.env.SMTP_URL ? 'queued' : 'logged',
    createdAt: Date.now()
  };
  d.mailLogs.unshift(mail);
  d.mailLogs = d.mailLogs.slice(0, 500);
  return mail;
}

module.exports = { sendMail };
