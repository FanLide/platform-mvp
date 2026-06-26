// 邮件模板分发器：按收件人语言选模板
// 三套模板 × 三种邮件 = 9 套内容
// 调用方拿到的 message 对象 { to, subject, body, html }，可直接喂给 notify.sendMail

const i18n = require('./i18n');

const SUPPORTED = i18n.SUPPORTED;

function pickLang(lang) {
  return SUPPORTED.includes(lang) ? lang : 'zh';
}

function renderHtml({ title, intro, buttonText, buttonUrl, details, footer }) {
  const detailHtml = String(details || '')
    .split('\n')
    .map((line) => line ? line : '&nbsp;')
    .join('<br>');
  return `<!doctype html>
<html lang="zh" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="x-apple-disable-message-reformatting">
  <title>${title}</title>
  <style>
    body, html { margin:0!important; padding:0!important; width:100%!important; background:#F5EFE6!important; }
    table { border-collapse:collapse; mso-table-lspace:0; mso-table-rspace:0; }
    img { border:0; max-width:100%; }
    @media only screen and (max-width:640px) {
      .email-card { border-radius:0!important; }
      .email-pad  { padding:28px 20px 24px!important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background:#F5EFE6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,'Hiragino Sans GB','Microsoft YaHei',sans-serif;">
  <!--[if mso]><table role="presentation" width="100%" style="background:#F5EFE6;"><tr><td><![endif]-->
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0"
         style="width:100%;min-width:100%;background:#F5EFE6;padding:36px 0;">
    <tr>
      <td align="center" style="padding:0 16px;">
        <table role="presentation" class="email-card" width="640" cellspacing="0" cellpadding="0"
               style="width:100%;max-width:640px;background:#1A1612;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="height:4px;background:linear-gradient(90deg,#C8922A,#E8B84B);font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td class="email-pad" style="padding:36px 40px 36px;">
              <p style="margin:0 0 20px;color:#7A6E64;font-size:13px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;">物語ライブラリ</p>
              <h1 style="margin:0 0 20px;color:#D6A033;font-size:24px;line-height:1.35;font-weight:700;">${title}</h1>
              <p style="margin:0 0 30px;color:#BEB4A8;font-size:15px;line-height:1.8;">${intro}</p>
              ${buttonUrl ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 0 30px;">
                <tr>
                  <td bgcolor="#C8922A" style="border-radius:9px;">
                    <a href="${buttonUrl}" style="display:inline-block;padding:14px 36px;color:#14100D;text-decoration:none;font-size:15px;font-weight:700;line-height:1.2;">${buttonText}</a>
                  </td>
                </tr>
              </table>` : ''}
              ${details ? `<p style="margin:0;color:#83796F;font-size:13px;line-height:1.75;word-break:break-word;overflow-wrap:anywhere;">${detailHtml}</p>` : ''}
              ${footer ? `<div style="height:1px;background:#2E2720;margin:30px 0;"></div>
              <p style="margin:0;color:#5C534A;font-size:12px;line-height:1.75;">${footer}</p>` : ''}
            </td>
          </tr>
        </table>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
          <tr><td style="height:24px;"></td></tr>
        </table>
      </td>
    </tr>
  </table>
  <!--[if mso]></td></tr></table><![endif]-->
</body>
</html>`;
}

// ---------- 模板内容（按语种） ----------
const templates = {
  verifyEmail: {
    zh: {
      subject: '请验证邮箱',
      body: (url) => `请在 24 小时内打开以下链接完成邮箱验证：\n${url}\n\n如果你没有注册账号，请忽略此邮件。`,
      buildHtml: (url) => ({
        title: '请验证邮箱',
        intro: '请在 24 小时内点击下方按钮完成邮箱验证。',
        buttonText: '验证邮箱',
        buttonUrl: url,
        details: `如果按钮无法打开，请复制以下链接到浏览器：\n${url}`,
        footer: '如果你没有注册账号，请忽略此邮件。'
      })
    },
    ja: {
      subject: 'メールアドレスをご確認ください',
      body: (url) => `24時間以内に以下のリンクを開いてメールアドレス確認を完了してください：\n${url}\n\nお心当たりがない場合は、このメールを無視してください。`,
      buildHtml: (url) => ({
        title: 'メールアドレスをご確認ください',
        intro: '24時間以内に下のボタンをクリックしてメールアドレス確認を完了してください。',
        buttonText: 'メールアドレスを確認',
        buttonUrl: url,
        details: `ボタンが開けない場合は、以下のリンクをブラウザにコピーしてください：\n${url}`,
        footer: 'お心当たりがない場合は、このメールを無視してください。'
      })
    },
    en: {
      subject: 'Verify your email',
      body: (url) => `Please open the link below within 24 hours to verify your email:\n${url}\n\nIf you didn't sign up, you can safely ignore this email.`,
      buildHtml: (url) => ({
        title: 'Verify your email',
        intro: 'Please click the button below within 24 hours to verify your email.',
        buttonText: 'Verify email',
        buttonUrl: url,
        details: `If the button doesn't work, copy this link into your browser:\n${url}`,
        footer: "If you didn't sign up, you can safely ignore this email."
      })
    }
  },
  resetPassword: {
    zh: {
      subject: '密码重置',
      body: (url) => `请在 1 小时内打开以下链接重置密码：\n${url}\n\n如果你没有申请重置密码，请忽略此邮件。`,
      buildHtml: (url) => ({
        title: '密码重置',
        intro: '请在 1 小时内点击下方按钮重置密码。',
        buttonText: '重置密码',
        buttonUrl: url,
        details: `如果按钮无法打开，请复制以下链接到浏览器：\n${url}`,
        footer: '如果你没有申请重置密码，请忽略此邮件。'
      })
    },
    ja: {
      subject: 'パスワード再設定',
      body: (url) => `1時間以内に以下のリンクからパスワードを再設定してください：\n${url}\n\nお心当たりがない場合は、このメールを無視してください。`,
      buildHtml: (url) => ({
        title: 'パスワード再設定',
        intro: '1時間以内に下のボタンをクリックしてパスワードを再設定してください。',
        buttonText: 'パスワードを再設定',
        buttonUrl: url,
        details: `ボタンが開けない場合は、以下のリンクをブラウザにコピーしてください：\n${url}`,
        footer: 'お心当たりがない場合は、このメールを無視してください。'
      })
    },
    en: {
      subject: 'Reset your password',
      body: (url) => `Open the link below within 1 hour to reset your password:\n${url}\n\nIf you didn't request a password reset, you can ignore this email.`,
      buildHtml: (url) => ({
        title: 'Reset your password',
        intro: 'Click the button below within 1 hour to reset your password.',
        buttonText: 'Reset password',
        buttonUrl: url,
        details: `If the button doesn't work, copy this link into your browser:\n${url}`,
        footer: "If you didn't request a password reset, you can ignore this email."
      })
    }
  },
  passwordChanged: {
    zh: {
      subject: '密码已重置',
      body: () => '你的账号密码已成功更新。如果不是本人操作，请尽快联系管理员。',
      buildHtml: (forgotUrl) => ({
        title: '密码已重置',
        intro: '你的账号密码已成功更新。',
        buttonText: '重新设置密码',
        buttonUrl: forgotUrl,
        details: '',
        footer: '如果这不是本人操作，请立即重新设置密码或联系管理员。'
      })
    },
    ja: {
      subject: 'パスワードが変更されました',
      body: () => 'アカウントのパスワードが正常に更新されました。お心当たりがない場合は、速やかに管理者までご連絡ください。',
      buildHtml: (forgotUrl) => ({
        title: 'パスワードが変更されました',
        intro: 'アカウントのパスワードが正常に更新されました。',
        buttonText: 'パスワードを再設定',
        buttonUrl: forgotUrl,
        details: '',
        footer: 'お心当たりがない場合は、すぐにパスワードを再設定するか、管理者までご連絡ください。'
      })
    },
    en: {
      subject: 'Your password has been changed',
      body: () => "Your account password has been updated. If this wasn't you, please contact an administrator immediately.",
      buildHtml: (forgotUrl) => ({
        title: 'Your password has been changed',
        intro: 'Your account password has been successfully updated.',
        buttonText: 'Reset password again',
        buttonUrl: forgotUrl,
        details: '',
        footer: "If this wasn't you, please reset your password immediately or contact an administrator."
      })
    }
  }
};

// ---------- 构造邮件 message（与 notify.sendMail 兼容） ----------
function buildVerifyEmailMail(lang, to, verifyUrl) {
  const L = templates.verifyEmail[pickLang(lang)];
  return {
    to,
    subject: L.subject,
    body: L.body(verifyUrl),
    html: renderHtml(L.buildHtml(verifyUrl))
  };
}

function buildResetPasswordMail(lang, to, resetUrl) {
  const L = templates.resetPassword[pickLang(lang)];
  return {
    to,
    subject: L.subject,
    body: L.body(resetUrl),
    html: renderHtml(L.buildHtml(resetUrl))
  };
}

function buildPasswordChangedMail(lang, to, forgotUrl) {
  const L = templates.passwordChanged[pickLang(lang)];
  return {
    to,
    subject: L.subject,
    body: L.body(),
    html: renderHtml(L.buildHtml(forgotUrl))
  };
}

// 从用户对象里挑语言：用户自己的 lang > fallback > zh
function pickUserLang(user, fallbackLang) {
  if (user && user.lang && SUPPORTED.includes(user.lang)) return user.lang;
  return fallbackLang || 'zh';
}

module.exports = {
  buildVerifyEmailMail,
  buildResetPasswordMail,
  buildPasswordChangedMail,
  pickUserLang
};