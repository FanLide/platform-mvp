'use strict';

const { marked } = require('marked');
const sanitizeHtml = require('sanitize-html');

const AUDIO_BLOCK_ID_RE = /^[a-f0-9]{12}(?:-\d+)?$/;
const TABLE_ALIGN_VALUES = new Set(['left', 'center', 'right']);
const CODE_LANG_CLASS_RE = /^language-[a-z0-9-]+$/i;

const ALLOWED_TAGS = [
  'p', 'br', 'hr', 'blockquote',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li',
  'strong', 'b', 'em', 'i', 'del', 's', 'sup', 'sub',
  'ruby', 'rt', 'rp',
  'a', 'img',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
  'pre', 'code',
];

const ALLOWED_LINK_SCHEMES = ['http', 'https', 'mailto'];
const ALLOWED_IMAGE_SCHEMES = ['https'];

const NON_TEXT_TAGS = [
  'style', 'script', 'textarea', 'option', 'noscript',
  'iframe', 'object', 'embed', 'svg', 'math', 'template',
];

function stripControlChars(value) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]+/g, '').trim();
}

function isSiteLocalPath(value) {
  // 允许单斜杠站内路径（如 /uploads/scene.webp、/work/honnoji），
  // 显式拒绝协议相对 //evil.example 与反斜杠归一化绕过 /\evil.example
  return /^\/(?![/\\])/.test(value);
}

function isSafeLinkHref(rawHref) {
  const href = stripControlChars(rawHref);
  if (!href) return false;
  if (href.startsWith('#')) return true;
  if (isSiteLocalPath(href)) return true;
  try {
    const parsed = new URL(href);
    const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
    return ALLOWED_LINK_SCHEMES.includes(scheme);
  } catch {
    return false;
  }
}

function isExternalHttpHref(rawHref) {
  const href = stripControlChars(rawHref);
  if (!href || href.startsWith('#') || isSiteLocalPath(href)) return false;
  try {
    const parsed = new URL(href);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isSafeImageSrc(rawSrc) {
  const src = stripControlChars(rawSrc);
  if (!src) return false;
  if (isSiteLocalPath(src)) return true;
  try {
    const parsed = new URL(src);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function buildSanitizeOptions(options = {}) {
  const allowAudioBlock = Boolean(options.allowAudioBlock);
  const allowedAudioBlockIds = options.allowedAudioBlockIds instanceof Set
    ? options.allowedAudioBlockIds
    : null;

  const allowedAttributes = {
    a: ['href', 'title', 'rel'],
    img: ['src', 'alt', 'title'],
    th: ['align'],
    td: ['align'],
    ol: ['start'],
    code: ['class'],
  };
  if (allowAudioBlock) {
    allowedAttributes.p = ['data-audio-block'];
  }

  return {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes,
    allowedClasses: {
      code: [CODE_LANG_CLASS_RE],
    },
    allowedSchemes: ALLOWED_LINK_SCHEMES,
    allowedSchemesByTag: {
      a: ALLOWED_LINK_SCHEMES,
      img: ALLOWED_IMAGE_SCHEMES,
    },
    allowedSchemesAppliedToAttributes: ['href', 'src'],
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    nonTextTags: NON_TEXT_TAGS,
    transformTags: {
      a(tagName, attribs) {
        const next = {};
        if (attribs.href !== undefined && isSafeLinkHref(attribs.href)) {
          const cleanedHref = stripControlChars(attribs.href);
          next.href = cleanedHref;
          if (attribs.title !== undefined) next.title = attribs.title;
          if (isExternalHttpHref(cleanedHref)) {
            next.rel = 'noopener noreferrer';
          }
        } else if (attribs.title !== undefined) {
          next.title = attribs.title;
        }
        return { tagName, attribs: next };
      },
      img(tagName, attribs) {
        const next = {};
        if (attribs.src !== undefined && isSafeImageSrc(attribs.src)) {
          next.src = stripControlChars(attribs.src);
        }
        if (attribs.alt !== undefined) next.alt = attribs.alt;
        if (attribs.title !== undefined) next.title = attribs.title;
        return { tagName, attribs: next };
      },
      th(tagName, attribs) {
        const next = {};
        if (attribs.align) {
          const normalized = String(attribs.align).trim().toLowerCase();
          if (TABLE_ALIGN_VALUES.has(normalized)) next.align = normalized;
        }
        return { tagName, attribs: next };
      },
      td(tagName, attribs) {
        const next = {};
        if (attribs.align) {
          const normalized = String(attribs.align).trim().toLowerCase();
          if (TABLE_ALIGN_VALUES.has(normalized)) next.align = normalized;
        }
        return { tagName, attribs: next };
      },
      ol(tagName, attribs) {
        const next = {};
        if (attribs.start !== undefined) {
          const start = String(attribs.start).trim();
          if (/^\d+$/.test(start)) next.start = start;
        }
        return { tagName, attribs: next };
      },
      p(tagName, attribs) {
        const next = {};
        if (allowAudioBlock && attribs['data-audio-block']) {
          const blockId = String(attribs['data-audio-block']).trim();
          const validFormat = AUDIO_BLOCK_ID_RE.test(blockId);
          const validSet = !allowedAudioBlockIds || allowedAudioBlockIds.has(blockId);
          if (validFormat && validSet) {
            next['data-audio-block'] = blockId;
          }
        }
        return { tagName, attribs: next };
      },
    },
    exclusiveFilter(frame) {
      // 无合法 src 的 <img> 直接丢弃，避免残留无效空图标签
      return frame.tag === 'img' && !frame.attribs.src;
    },
  };
}

function sanitizeChapterHtml(html, options = {}) {
  if (!html) return '';
  return sanitizeHtml(String(html), buildSanitizeOptions(options));
}

function renderSafeMarkdown(markdown) {
  if (!markdown) return '';
  return sanitizeChapterHtml(marked.parse(String(markdown)), { allowAudioBlock: false });
}

module.exports = {
  ALLOWED_TAGS,
  ALLOWED_LINK_SCHEMES,
  ALLOWED_IMAGE_SCHEMES,
  isSafeLinkHref,
  isSafeImageSrc,
  sanitizeChapterHtml,
  renderSafeMarkdown,
};
