// scripts/lib/http.mjs
// Minimal fetch wrapper with cookie jar and FormData support.
// Pure Node ≥ 18 (uses built-in fetch, FormData, Blob).

export class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  ingest(setCookieHeaders) {
    if (!setCookieHeaders) return;
    const arr = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
    for (const raw of arr) {
      const pair = raw.split(';')[0];
      const eq = pair.indexOf('=');
      if (eq < 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      this.cookies.set(name, value);
    }
  }

  header() {
    if (this.cookies.size === 0) return '';
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

function appendFormData(fd, obj, prefix = '') {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) {
      v.forEach((item, i) => appendFormData(fd, { [`${i}`]: item }, key));
    } else if (typeof v === 'object') {
      appendFormData(fd, v, key);
    } else {
      fd.append(k, String(v));
    }
  }
}

export async function httpRequest(url, { method = 'GET', jar, body, headers = {}, redirect = 'manual' } = {}) {
  const finalHeaders = { ...headers };
  const cookieHeader = jar ? jar.header() : '';
  if (cookieHeader) finalHeaders['Cookie'] = cookieHeader;

  let finalBody = body;
  if (body && typeof body === 'object' && !(body instanceof FormData) && !(body instanceof URLSearchParams) && !(body instanceof Blob) && !globalThis.Buffer?.isBuffer?.(body)) {
    if (body.__formData) {
      const fd = new FormData();
      appendFormData(fd, body.fields || {});
      finalBody = fd;
    } else {
      const usp = new URLSearchParams();
      for (const [k, v] of Object.entries(body)) {
        if (v === undefined || v === null) continue;
        if (Array.isArray(v)) v.forEach((x) => usp.append(k, String(x)));
        else usp.append(k, String(v));
      }
      finalBody = usp.toString();
      finalHeaders['Content-Type'] = finalHeaders['Content-Type'] || 'application/x-www-form-urlencoded';
    }
  }

  const res = await fetch(url, { method, headers: finalHeaders, body: finalBody, redirect });

  if (jar) {
    const setCookie = res.headers.getSetCookie?.() || res.headers.get('set-cookie');
    if (setCookie) jar.ingest(setCookie);
  }

  return res;
}

export async function getText(url, { jar, ...rest } = {}) {
  const res = await httpRequest(url, { jar, ...rest });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

export async function postForm(url, fields, { jar, csrfField = '_csrf', csrfToken } = {}) {
  const payload = { ...fields };
  if (csrfToken) payload[csrfField] = csrfToken;

  const res = await httpRequest(url, {
    method: 'POST',
    jar,
    body: payload,
    redirect: 'manual',
  });

  const location = res.headers.get('location') || '';
  return {
    status: res.status,
    location,
    text: await res.text(),
    redirected: res.status >= 300 && res.status < 400,
  };
}

export async function postMultipart(url, fields, files = {}, { jar } = {}) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields || {})) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) value.forEach((item) => body.append(key, String(item)));
    else body.append(key, String(value));
  }
  for (const [key, fileOrFiles] of Object.entries(files || {})) {
    const list = Array.isArray(fileOrFiles) ? fileOrFiles : [fileOrFiles];
    for (const file of list) {
      if (!file) continue;
      body.append(key, file.blob, file.name);
    }
  }

  const res = await httpRequest(url, { method: 'POST', jar, body, redirect: 'manual' });
  return {
    status: res.status,
    location: res.headers.get('location') || '',
    text: await res.text(),
    redirected: res.status >= 300 && res.status < 400,
  };
}
