// 从 cookie 读取 CSRF token（供 AJAX 使用）
function _getCsrf() {
  return (document.cookie.split('; ').find(function (c) { return c.startsWith('csrf='); }) || '').split('=')[1] || '';
}

// 客户端 i18n：使用模板渲染到 window.__I18N__ 的字典
// 调用方式：__i18n.t('md_toolbar_bold') 或 __i18n.t('upload_progress', { pct: 30 })
(function () {
  var dict = window.__I18N__ || {};
  window.__i18n = {
    t: function (key, vars) {
      var s = dict[key];
      if (s == null) return key;
      if (vars) {
        Object.keys(vars).forEach(function (k) {
          s = s.replace('{' + k + '}', vars[k]);
        });
      }
      return s;
    },
    has: function (key) { return dict[key] != null; }
  };
})();

// 音频/视频进度记忆：恢复 + 定时上报
(function () {
  document.querySelectorAll('[data-progress]').forEach(function (el) {
    var chapterId = el.getAttribute('data-chapter');
    var variant = el.getAttribute('data-variant');
    var resume = parseFloat(el.getAttribute('data-resume') || '0');

    el.addEventListener('loadedmetadata', function () {
      if (resume > 0 && resume < el.duration) el.currentTime = resume;
    });

    var last = 0;
    el.addEventListener('timeupdate', function () {
      var now = Date.now();
      if (now - last < 5000) return; // 每5秒上报一次
      last = now;
      fetch('/api/progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': _getCsrf() },
        body: JSON.stringify({ chapterId: chapterId, variant: variant, position: Math.floor(el.currentTime) })
      }).catch(function () {});
    });
  });
})();

// 文字阅读进度：恢复滚动位置 + 滚动时定时上报百分比
(function () {
  var reader = document.getElementById('reader-text');
  if (!reader) return;
  var chapterId = reader.getAttribute('data-chapter');
  var resume = parseFloat(reader.getAttribute('data-resume') || '0');

  function saveProgress() {
    var scrollTop = window.scrollY || document.documentElement.scrollTop;
    var docH = document.body.scrollHeight - window.innerHeight;
    if (docH <= 0) return;
    var pct = Math.min(100, Math.round(scrollTop / docH * 100));
    fetch('/api/progress', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': _getCsrf() },
      body: JSON.stringify({ chapterId: chapterId, variant: 'text', position: pct })
    }).catch(function () {});
  }

  // 恢复滚动位置（等页面完全渲染后）
  if (resume > 0) {
    window.addEventListener('load', function () {
      var docH = document.body.scrollHeight - window.innerHeight;
      if (docH > 0) window.scrollTo({ top: docH * resume / 100, behavior: 'smooth' });
    });
  }

  // 滚动停止 3 秒后上报
  var scrollTimer = null;
  window.addEventListener('scroll', function () {
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(saveProgress, 3000);
  });

  // 离页时立即上报
  window.addEventListener('pagehide', saveProgress);
})();

// 阅读页：无声阅读 / 有声播放切换
(function () {
  var tabs = document.querySelectorAll('[data-reader-tab]');
  if (!tabs.length) return;
  tabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      var key = tab.getAttribute('data-reader-tab');
      document.querySelectorAll('[data-reader-tab]').forEach(function (x) {
        x.classList.toggle('active', x === tab);
      });
      document.querySelectorAll('[data-reader-pane]').forEach(function (pane) {
        pane.classList.toggle('active', pane.getAttribute('data-reader-pane') === key);
      });
    });
  });
})();

// 移动端导航抽屉
(function () {
  var open = document.querySelector('[data-drawer-open]');
  var closeButtons = document.querySelectorAll('[data-drawer-close]');
  if (!open) return;
  function setOpen(on) {
    document.body.classList.toggle('drawer-open', on);
  }
  open.addEventListener('click', function () { setOpen(true); });
  closeButtons.forEach(function (btn) {
    btn.addEventListener('click', function () { setOpen(false); });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') setOpen(false);
  });
})();

// Hero 后台文案语言切换：同一时间只编辑一个语种
(function () {
  document.querySelectorAll('[data-hero-lang-tabs]').forEach(function (tabs) {
    var root = tabs.parentElement;
    if (!root) return;
    function activate(lang) {
      root.querySelectorAll('[data-hero-lang-tab]').forEach(function (btn) {
        btn.classList.toggle('active', btn.getAttribute('data-hero-lang-tab') === lang);
      });
      root.querySelectorAll('[data-hero-lang-panel]').forEach(function (panel) {
        panel.classList.toggle('active', panel.getAttribute('data-hero-lang-panel') === lang);
      });
    }
    tabs.querySelectorAll('[data-hero-lang-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        activate(btn.getAttribute('data-hero-lang-tab'));
      });
    });
    var initial = tabs.querySelector('[data-hero-lang-tab].active') || tabs.querySelector('[data-hero-lang-tab]');
    if (initial) activate(initial.getAttribute('data-hero-lang-tab'));
  });
})();

// 后台 Markdown 编辑增强：常用格式按钮 + 本地预览
(function () {
  if (window.EasyMDE) {
    document.querySelectorAll('textarea.markdown-editor').forEach(function (textarea) {
      if (textarea.dataset.richTextReady) return;
      textarea.dataset.richTextReady = '1';
      var editor = new EasyMDE({
        element: textarea,
        autofocus: false,
        spellChecker: false,
        status: ['lines', 'words', 'cursor'],
        minHeight: '420px',
        placeholder: textarea.getAttribute('placeholder') || '',
        renderingConfig: {
          singleLineBreaks: false,
          codeSyntaxHighlighting: false
        },
        toolbar: [
          'bold', 'italic', 'heading', '|',
          'quote', 'unordered-list', 'ordered-list', '|',
          'link', 'image', 'table', 'horizontal-rule', '|',
          'preview', 'side-by-side', 'fullscreen', '|',
          'guide'
        ]
      });
      textarea.form && textarea.form.addEventListener('submit', function () {
        editor.codemirror.save();
      });
    });
    return;
  }

  document.querySelectorAll('textarea.markdown-editor').forEach(function (textarea) {
    var wrap = document.createElement('div');
    wrap.className = 'markdown-tools';
    wrap.innerHTML =
      '<button type="button" data-md="# ">' + __i18n.t('md_toolbar_heading') + '</button>' +
      '<button type="button" data-md="****">' + __i18n.t('md_toolbar_bold') + '</button>' +
      '<button type="button" data-md="> ">' + __i18n.t('md_toolbar_quote') + '</button>' +
      '<button type="button" data-md="---\n">' + __i18n.t('md_toolbar_hr') + '</button>' +
      '<button type="button" data-preview="1">' + __i18n.t('md_toolbar_preview') + '</button>';
    textarea.parentNode.insertBefore(wrap, textarea);

    var preview = document.createElement('div');
    preview.className = 'markdown-preview';
    preview.style.display = 'none';
    textarea.parentNode.insertBefore(preview, textarea.nextSibling);

    function escapeHtml(s) {
      return String(s).replace(/[&<>"']/g, function (ch) {
        return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
      });
    }
    function renderPreview(src) {
      return escapeHtml(src)
        .replace(/^### (.*)$/gm, '<h3>$1</h3>')
        .replace(/^## (.*)$/gm, '<h2>$1</h2>')
        .replace(/^# (.*)$/gm, '<h1>$1</h1>')
        .replace(/^&gt; (.*)$/gm, '<blockquote>$1</blockquote>')
        .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
        .replace(/^---$/gm, '<hr>')
        .split(/\n{2,}/).map(function (block) {
          if (/^\s*<(h1|h2|h3|blockquote|hr)/.test(block)) return block;
          return '<p>' + block.replace(/\n/g, '<br>') + '</p>';
        }).join('');
    }
    function insertText(snippet) {
      var start = textarea.selectionStart || 0;
      var end = textarea.selectionEnd || 0;
      var before = textarea.value.slice(0, start);
      var after = textarea.value.slice(end);
      textarea.value = before + snippet + after;
      textarea.focus();
      textarea.selectionStart = textarea.selectionEnd = start + snippet.length;
    }
    wrap.addEventListener('click', function (e) {
      var btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.preview) {
        var visible = preview.style.display !== 'none';
        preview.style.display = visible ? 'none' : 'block';
        if (!visible) preview.innerHTML = renderPreview(textarea.value || '');
      } else {
        insertText(btn.dataset.md || '');
      }
    });
    textarea.addEventListener('input', function () {
      if (preview.style.display !== 'none') preview.innerHTML = renderPreview(textarea.value || '');
    });
  });
})();

// 多语言正文编辑：选择一个语种，只显示对应正文编辑器。
(function () {
  document.querySelectorAll('[data-multilingual-editor]').forEach(function (root) {
    var select = root.querySelector('[data-content-lang-select]');
    if (!select) return;
    function sync() {
      var active = select.value;
      root.querySelectorAll('[data-content-lang-panel]').forEach(function (panel) {
        var on = panel.getAttribute('data-content-lang-panel') === active;
        panel.style.display = on ? '' : 'none';
      });
    }
    select.addEventListener('change', sync);
    sync();
  });
})();
