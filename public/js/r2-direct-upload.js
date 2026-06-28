// R2 直传（渐进增强）
//
// 用法：给 <form> 加 data-direct-upload；给需要直传的 <input type=file> 加：
//   data-r2  data-kind="audio|video|cover|images|asset"  data-url-field="audioUrl"
// 直传成功后会往表单注入隐藏字段（name=data-url-field，值为 R2 公开 URL），
// 并禁用该 file input，使大文件不再经过 Node。
// 若 R2 未启用（接口返回 enabled:false）或无 JS，则原样回退到普通 multer 上传。
(function () {
  function csrf() {
    var m = document.cookie.match(/(?:^|;\s*)csrf=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : '';
  }

  var __i18n = window.__i18n || { t: function (k) { return k; } };

  function presign(kind, file) {
    return fetch('/api/uploads/presign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
      body: JSON.stringify({ kind: kind, contentType: file.type || 'application/octet-stream', originalName: file.name, size: file.size || 0 }),
    }).then(function (r) { return r.json(); });
  }

  function validateInputFile(input, file) {
    var maxBytes = Number(input.dataset.maxBytes || 0);
    if (maxBytes > 0 && file.size > maxBytes) {
      throw new Error(__i18n.t('upload_file_too_large', { max: Math.round(maxBytes / 1024 / 1024) + 'MB' }));
    }
    var allowedExt = (input.dataset.allowedExt || '').split(',').map(function (x) { return x.trim().toLowerCase(); }).filter(Boolean);
    if (allowedExt.length) {
      var ext = (file.name.split('.').pop() || '').toLowerCase();
      if (allowedExt.indexOf(ext) === -1) {
        throw new Error(__i18n.t('upload_audio_bad_format'));
      }
    }
  }

  function putToR2(url, file, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('PUT', url);
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.upload.onprogress = function (e) { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
      xhr.onload = function () { (xhr.status >= 200 && xhr.status < 300) ? resolve() : reject(new Error(__i18n.t('upload_fail_http', { code: xhr.status }))); };
      xhr.onerror = function () { reject(new Error(__i18n.t('upload_net_error'))); };
      xhr.send(file);
    });
  }

  function enhance(form) {
    form.addEventListener('submit', function (e) {
      var inputs = Array.prototype.slice.call(form.querySelectorAll('input[type=file][data-r2]'))
        .filter(function (i) { return i.files && i.files.length; });
      if (!inputs.length) return; // 无直传文件，正常提交

      e.preventDefault();
      var statusEl = form.querySelector('[data-upload-status]');
      var btn = form.querySelector('[type=submit]');
      function setStatus(t) { if (statusEl) statusEl.textContent = t; }
      if (btn) btn.disabled = true;

      (async function () {
        try {
          for (var k = 0; k < inputs.length; k++) {
            var input = inputs[k];
            var kind = input.dataset.kind || input.name;
            var urlField = input.dataset.urlField || (kind + 'Url');
            var files = Array.prototype.slice.call(input.files);
            for (var f = 0; f < files.length; f++) {
              var file = files[f];
              validateInputFile(input, file);
              setStatus(__i18n.t('upload_preparing', { name: file.name }));
              var info = await presign(kind, file);
              if (!info.ok) throw new Error(info.error || '获取上传地址失败');
              if (!info.enabled) {
                // R2 未启用 → 回退普通上传：放行所有原始 input，正常提交
                setStatus(__i18n.t('upload_fallback'));
                form.submit();
                return;
              }
              await putToR2(info.uploadUrl, file, function (p) {
                setStatus(__i18n.t('upload_progress', { pct: Math.round(p * 100) }));
              });
              var hidden = document.createElement('input');
              hidden.type = 'hidden';
              hidden.name = input.multiple ? (urlField + '[]') : urlField;
              hidden.value = info.publicUrl;
              form.appendChild(hidden);
            }
            input.disabled = true; // 大文件不再经过 Node
          }
          setStatus(__i18n.t('upload_done_saving'));
          form.submit();
        } catch (err) {
          setStatus(__i18n.t('upload_failed', { msg: (err && err.message ? err.message : String(err)) }));
          if (btn) btn.disabled = false;
        }
      })();
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    Array.prototype.slice.call(document.querySelectorAll('form[data-direct-upload]')).forEach(enhance);
  });
})();
