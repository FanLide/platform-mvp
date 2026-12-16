// CSRF 保护：双提交 Cookie 模式（无需 session）
// cookie `csrf` 用 SameSite=Strict + HttpOnly=false（表单需读取值）
// 每次 POST 验证 req.body._csrf 或 X-CSRF-Token header 与 cookie 是否一致
const crypto = require('crypto');

const COOKIE = 'csrf';
const COOKIE_OPTS = {
  sameSite: 'strict',
  httpOnly: false,
  secure: process.env.NODE_ENV === 'production',
  maxAge: 7 * 24 * 3600 * 1000
};

function generate() {
  return crypto.randomBytes(32).toString('hex');
}

function middleware() {
  return (req, res, next) => {
    let token = req.cookies && req.cookies[COOKIE];
    if (!token || token.length < 32) {
      token = generate();
      res.cookie(COOKIE, token, COOKIE_OPTS);
    }
    res.locals.csrfToken = token;
    next();
  };
}

// 重新生成 token（登录/登出时调用，防 token 固定攻击）
function refresh(res) {
  const token = generate();
  res.cookie(COOKIE, token, COOKIE_OPTS);
  res.locals.csrfToken = token;
  return token;
}

function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b || a.length !== b.length) return false;
  const left = Buffer.from(a, 'utf16le');
  const right = Buffer.from(b, 'utf16le');
  return crypto.timingSafeEqual(left, right);
}

// 验证 CSRF token（挂在需要保护的 POST 路由上）
function protect(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const fromBody  = req.body && req.body._csrf;
  const fromHeader = req.headers['x-csrf-token'];
  const fromCookie = req.cookies && req.cookies[COOKIE];
  const bodyMatches = sameToken(fromBody, fromCookie);
  const headerMatches = sameToken(fromHeader, fromCookie);
  if (bodyMatches || headerMatches) return next();
  if (process.env.CSRF_DEBUG === '1') {
    console.error('[csrf-debug] ' + JSON.stringify({
      timestamp: new Date().toISOString(),
      method: req.method,
      path: req.path,
      cookiePresent: !!fromCookie,
      cookieLength: typeof fromCookie === 'string' ? fromCookie.length : null,
      bodyTokenPresent: fromBody !== undefined && fromBody !== null && fromBody !== '',
      bodyTokenLength: typeof fromBody === 'string' ? fromBody.length : null,
      headerTokenPresent: fromHeader !== undefined && fromHeader !== null && fromHeader !== '',
      headerTokenLength: typeof fromHeader === 'string' ? fromHeader.length : null,
      bodyMatches,
      headerMatches
    }));
  }
  return res.status(403).send('リクエストが無効です (CSRF)');
}

module.exports = { middleware, protect, refresh };
