// scripts/lib/auth.mjs
// Auth helpers: login, fetch CSRF token, and look up user.id by email.

import { CookieJar, httpRequest, postForm, getText } from './http.mjs';

export async function login(baseUrl, email, password) {
  const jar = new CookieJar();
  const csrfToken = await getCsrfToken(baseUrl, jar, '/login');

  const loginRes = await postForm(`${baseUrl}/api/auth/login`, {
    email,
    password,
    next: '/admin',
    _csrf: csrfToken,
  }, { jar });

  if (loginRes.status === 302 || loginRes.status === 303) {
    const loc = loginRes.location || '';
    if (loc.includes('error=')) {
      throw new Error(`Login failed: ${loc.split('error=')[1] || 'unknown'}`);
    }
  } else if (loginRes.status >= 400) {
    throw new Error(`Login HTTP ${loginRes.status}`);
  }

  return jar;
}

const CSRF_RE = /<input[^>]*name=["']_csrf["'][^>]*value=["']([^"']+)["']/i;
const HIDDEN_CSRF_RE = /<meta[^>]*name=["']csrf-token["'][^>]*content=["']([^"']+)["']/i;

export async function getCsrfToken(baseUrl, jar, path = '/admin') {
  const { text } = await getText(`${baseUrl}${path}`, { jar });
  let m = text.match(CSRF_RE);
  if (!m) m = text.match(HIDDEN_CSRF_RE);
  if (!m) {
    throw new Error(`CSRF token not found on ${path} (login session may be invalid)`);
  }
  return m[1];
}

export async function getUserIdByEmail(baseUrl, jar, email) {
  const url = `${baseUrl}/admin/users?q=${encodeURIComponent(email)}`;
  const { text } = await getText(url, { jar });

  const emailEsc = email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const reAfter = new RegExp(`ID:\\s*([a-z0-9]{8,32})[\\s\\S]{0,300}?${emailEsc}`, 'i');
  let m = text.match(reAfter);
  if (!m) {
    m = text.match(new RegExp(`${emailEsc}[\\s\\S]{0,300}?ID:\\s*([a-z0-9]{8,32})`, 'i'));
  }
  if (!m) {
    const allIds = [...text.matchAll(/ID:\s*([a-z0-9]{8,32})/gi)];
    if (allIds.length === 0) {
      throw new Error(`No user ID found in /admin/users?q=${email}`);
    }
    if (allIds.length > 1) {
      throw new Error(`Multiple user IDs found in /admin/users?q=${email}; please narrow the query`);
    }
    m = allIds[0];
  }
  return m[1];
}
