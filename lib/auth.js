// 鉴权：bcrypt 密码 + 签名 cookie（MVP；生产可换 Auth.js/Clerk，见 02 文档）
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const SECRET = process.env.SESSION_SECRET || 'dev-secret-change-me';
const COOKIE = 'session';

function hashPassword(pw) {
  return bcrypt.hashSync(pw, 10);
}
function verifyPassword(pw, hash) {
  return bcrypt.compareSync(pw, hash);
}

function signToken(user) {
  return jwt.sign(
    { uid: user.id, role: user.role, name: user.name },
    SECRET,
    { expiresIn: '30d' }
  );
}

function setSession(res, user) {
  res.cookie(COOKIE, signToken(user), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 30 * 24 * 3600 * 1000
  });
}
function clearSession(res) {
  res.clearCookie(COOKIE);
}

// 中间件：把当前用户挂到 req.user（含数据库最新信息）
// 由 session token 解析当前用户（纯函数，供 Express 与 Astro 共用）。
// 返回与 req.user 相同的精简结构；token 失效/用户不存在时返回 null。
function userFromToken(db, token) {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, SECRET);
    const u = db.read().users.find((x) => x.id === payload.uid);
    if (!u) return null;
    if (u.suspended) return null;
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      member: !!u.member,
      emailVerified: !!u.emailVerified,
      authorStatus: u.authorProfile && u.authorProfile.status,
      authorType: u.authorProfile && u.authorProfile.authorType
    };
  } catch (e) {
    return null; // 失效忽略
  }
}

function attachUser(db) {
  return (req, res, next) => {
    req.user = userFromToken(db, req.cookies && req.cookies[COOKIE]);
    res.locals.currentUser = req.user;
    next();
  };
}

function requireLogin(req, res, next) {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  next();
}
// 需要登录 + 邮箱已验证（LOGIN 章节、领券等）
function requireVerified(req, res, next) {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  if (!req.user.emailVerified) return res.redirect('/verify-email-sent?next=' + encodeURIComponent(req.originalUrl));
  next();
}
function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') return res.status(403).send('需要管理员权限');
  next();
}
function requireApprovedAuthor(req, res, next) {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  if (req.user.role === 'admin' || req.user.authorStatus === 'approved') return next();
  return res.status(403).send('需要已审核通过的作者权限');
}

module.exports = {
  hashPassword, verifyPassword, signToken, setSession, clearSession,
  userFromToken, attachUser, requireLogin, requireVerified, requireAdmin, requireApprovedAuthor, COOKIE
};
