(function (global) {
  'use strict';

  const base = (global.WangpanConfig && global.WangpanConfig.apiBase) || '';

  function buildUrl(path) {
    return `${base}${path}`;
  }

  async function requestJson(path, options) {
    const opts = options || {};
    const headers = {
      'X-Requested-With': 'WangpanClient',
      ...(opts.headers || {}),
    };
    if (opts.body && typeof opts.body === 'object' && !(opts.body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }

    const res = await fetch(buildUrl(path), {
      credentials: 'same-origin',
      ...opts,
      headers,
    });

    let data = null;
    try {
      data = await res.json();
    } catch {
      data = { ok: false, error: `HTTP ${res.status}` };
    }

    if (!res.ok) {
      const err = new Error((data && data.error) || `请求失败 (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  /**
   * Streams a File object via XMLHttpRequest to report accurate upload progress.
   */
  function uploadFileWithProgress(file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', buildUrl('/api/files/upload'));
      xhr.withCredentials = true;
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
      xhr.setRequestHeader('X-File-Mime', file.type || 'application/octet-stream');
      xhr.setRequestHeader('X-Requested-With', 'WangpanClient');

      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && typeof onProgress === 'function') {
          onProgress(Math.round((e.loaded / e.total) * 100), e.loaded, e.total);
        }
      };

      xhr.onload = () => {
        let data = null;
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          data = { ok: false, error: `上传失败 (${xhr.status})` };
        }
        if (xhr.status >= 200 && xhr.status < 300 && data && data.ok) {
          resolve(data);
        } else {
          reject(new Error((data && data.error) || `上传失败 (${xhr.status})`));
        }
      };

      xhr.onerror = () => reject(new Error('网络连接失败，请确认服务器地址可访问'));
      xhr.send(file);
    });
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function formatTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    const pad = (v) => String(v).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  /**
   * Safely builds a DocumentFragment with <mark> highlights around matched terms
   * without ever using innerHTML on untrusted text.
   */
  function createHighlightedFragment(text, query) {
    const frag = document.createDocumentFragment();
    const raw = String(text || '');
    const terms = String(query || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 8);

    if (!terms.length || !raw) {
      frag.appendChild(document.createTextNode(raw));
      return frag;
    }

    const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`(${escaped.join('|')})`, 'gi');
    const parts = raw.split(re);

    for (const part of parts) {
      if (!part) continue;
      const isMatch = terms.some((t) => t.toLowerCase() === part.toLowerCase());
      if (isMatch) {
        const mark = document.createElement('mark');
        mark.textContent = part;
        frag.appendChild(mark);
      } else {
        frag.appendChild(document.createTextNode(part));
      }
    }
    return frag;
  }

  function showToast(message, type) {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }
    const toast = document.createElement('div');
    toast.className = `toast ${type || ''}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 3000);
  }

  async function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback below for non-HTTPS LAN origins
      }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  global.WangpanApi = {
    buildUrl,
    requestJson,
    uploadFileWithProgress,
    formatBytes,
    formatTime,
    createHighlightedFragment,
    showToast,
    copyText,
  };
})(window);
