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

// 有声阅读：按段落时间轴高亮并跟随正文。
(function () {
  var audio = document.getElementById('audio-native');
  var transcript = document.querySelector('[data-audio-transcript]');
  var data = document.querySelector('[data-audio-timeline]');
  if (!audio || !transcript || !data) return;

  var cues;
  try { cues = JSON.parse(data.textContent || '[]'); } catch (_) { return; }
  if (!Array.isArray(cues) || !cues.length) return;

  var follow = true;
  var activeId = '';
  var autoScrollUntil = 0;
  var resume = document.querySelector('[data-resume-audio-follow]');
  var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function cueAt(time) {
    for (var i = 0; i < cues.length; i++) {
      if (time >= cues[i].start && time < cues[i].end) return cues[i];
    }
    return null;
  }

  audio.addEventListener('timeupdate', function () {
    var cue = cueAt(audio.currentTime);
    var nextId = cue ? cue.blockId : '';
    if (nextId === activeId) return;
    activeId = nextId;
    transcript.querySelectorAll('[data-audio-block]').forEach(function (block) {
      var on = block.getAttribute('data-audio-block') === activeId;
      block.classList.toggle('audio-follow-active', on);
      if (on) block.setAttribute('aria-current', 'true');
      else block.removeAttribute('aria-current');
    });
    if (!follow || !activeId) return;
    var target = transcript.querySelector('[data-audio-block="' + activeId + '"]');
    if (target) {
      autoScrollUntil = Date.now() + 1000;
      target.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
    }
  });

  window.addEventListener('scroll', function () {
    if (!audio.paused && Date.now() > autoScrollUntil && follow) {
      follow = false;
      if (resume) resume.hidden = false;
    }
  }, { passive: true });

  if (resume) resume.addEventListener('click', function () {
    follow = true;
    resume.hidden = true;
    activeId = '';
    audio.dispatchEvent(new Event('timeupdate'));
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

// 后台 Markdown 编辑增强：常用格式按钮 + 安全预览
(function () {
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (ch) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
    });
  }

  if (window.EasyMDE) {
    document.querySelectorAll('textarea.markdown-editor').forEach(function (textarea) {
      if (textarea.dataset.richTextReady) return;
      textarea.dataset.richTextReady = '1';
      var previewSeq = 0;
      var previewTimer = null;

      function renderRemotePreview(plainText, preview) {
        var reqId = ++previewSeq;
        if (previewTimer) clearTimeout(previewTimer);
        previewTimer = setTimeout(function () {
          fetch('/api/markdown/preview', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-CSRF-Token': _getCsrf()
            },
            body: JSON.stringify({ text: plainText || '' })
          })
            .then(function (res) {
              if (!res.ok) throw new Error('preview_failed');
              return res.json();
            })
            .then(function (data) {
              if (reqId === previewSeq) {
                preview.innerHTML = (data && typeof data.html === 'string') ? data.html : '';
              }
            })
            .catch(function () {
              if (reqId === previewSeq) {
                preview.textContent = plainText || '';
              }
            });
        }, 120);
        return null;
      }

      var editor = new EasyMDE({
        element: textarea,
        autofocus: false,
        spellChecker: false,
        status: ['lines', 'words', 'cursor'],
        minHeight: '420px',
        placeholder: textarea.getAttribute('placeholder') || '',
        previewRender: renderRemotePreview,
        renderingConfig: {
          singleLineBreaks: false,
          codeSyntaxHighlighting: false,
          sanitizerFunction: escapeHtml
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

// 章节上传/编辑：顶部语言主控件同步正文和音频模块。
(function () {
  var storageKey = 'platformMvp.chapterEditorLanguage';
  function readRememberedLanguage() {
    try {
      var value = window.localStorage && window.localStorage.getItem(storageKey);
      return ['zh', 'ja', 'en'].indexOf(value) !== -1 ? value : '';
    } catch (err) {
      return '';
    }
  }
  function rememberLanguage(lang) {
    if (['zh', 'ja', 'en'].indexOf(lang) === -1) return;
    try {
      if (window.localStorage) window.localStorage.setItem(storageKey, lang);
    } catch (err) {
      // Storage can be disabled in private browsing; the form still works without caching.
    }
  }
  document.querySelectorAll('[data-chapter-language-controller]').forEach(function (controller) {
    var form = controller.closest('form') || document;
    var options = Array.prototype.slice.call(controller.querySelectorAll('[data-chapter-language-option]'));
    function setLanguage(lang, shouldRemember) {
      if (!lang) return;
      options.forEach(function (option) {
        var on = option.value === lang;
        option.checked = on;
        var label = option.closest('.chapter-language-option');
        if (label) label.classList.toggle('is-active', on);
      });
      form.querySelectorAll('[data-content-lang-select], [data-audio-lang-select]').forEach(function (select) {
        if (select.value !== lang) {
          select.value = lang;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
      if (shouldRemember) rememberLanguage(lang);
    }
    options.forEach(function (option) {
      option.addEventListener('change', function () {
        if (option.checked) setLanguage(option.value, true);
      });
    });
    var remembered = readRememberedLanguage();
    var rememberedOption = remembered && options.find(function (option) { return option.value === remembered; });
    var checked = rememberedOption || options.find(function (option) { return option.checked; }) || options[0];
    if (checked) setLanguage(checked.value, false);
  });
})();

// 章节访问级别：记住上次选择，减少连续上传时重复操作。
(function () {
  var storageKey = 'platformMvp.chapterAccessLevel';
  var allowed = ['FREE', 'LOGIN', 'PAID'];
  function readRememberedAccess() {
    try {
      var value = window.localStorage && window.localStorage.getItem(storageKey);
      return allowed.indexOf(value) !== -1 ? value : '';
    } catch (err) {
      return '';
    }
  }
  function rememberAccess(value) {
    if (allowed.indexOf(value) === -1) return;
    try {
      if (window.localStorage) window.localStorage.setItem(storageKey, value);
    } catch (err) {
      // Storage can be disabled; the form still keeps its server-rendered value.
    }
  }
  document.querySelectorAll('[data-chapter-access-select]').forEach(function (select) {
    var remembered = readRememberedAccess();
    if (remembered) select.value = remembered;
    select.addEventListener('change', function () {
      rememberAccess(select.value);
    });
  });
})();

// 多语言音频上传：默认显示当前网站语言，切换后仍保留其他语种已选择文件。
(function () {
  document.querySelectorAll('[data-audio-language-upload]').forEach(function (root) {
    var select = root.querySelector('[data-audio-lang-select]');
    if (!select) return;
    function sync() {
      var active = select.value;
      root.querySelectorAll('[data-audio-lang-panel]').forEach(function (panel) {
        panel.style.display = panel.getAttribute('data-audio-lang-panel') === active ? '' : 'none';
      });
    }
    select.addEventListener('change', sync);
    sync();
  });
})();
