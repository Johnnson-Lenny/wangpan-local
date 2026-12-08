(function (global) {
  'use strict';

  const api = global.WangpanApi;

  const state = {
    isAdmin: false,
    adminUser: null,
    searchScope: 'all',
    lastScanAt: null,
    verifiedCode: '',
  };

  function init() {
    const serverAddrEl = document.getElementById('server-addr');
    const btnAdminEntry = document.getElementById('btn-admin-entry');

    const dropzone = document.getElementById('dropzone');
    const fileInput = document.getElementById('file-input');
    const uploadLimitText = document.getElementById('upload-limit-text');
    const progressBox = document.getElementById('progress-box');
    const progressLabel = document.getElementById('progress-label');
    const progressPct = document.getElementById('progress-pct');
    const progressFill = document.getElementById('progress-fill');
    const uploadResults = document.getElementById('upload-results');

    const downloadForm = document.getElementById('download-form');
    const codeInput = document.getElementById('code-input');
    const btnCheckCode = document.getElementById('btn-check-code');
    const downloadError = document.getElementById('download-error');
    const downloadPreview = document.getElementById('download-preview');
    const previewName = document.getElementById('preview-name');
    const previewMeta = document.getElementById('preview-meta');
    const btnConfirmDownload = document.getElementById('btn-confirm-download');

    const searchForm = document.getElementById('search-form');
    const searchInput = document.getElementById('search-input');
    const scopeBtns = Array.from(document.querySelectorAll('.scope-btn[data-scope]'));
    const searchStatus = document.getElementById('search-status');
    const searchResults = document.getElementById('search-results');

    const loginModal = document.getElementById('login-modal');
    const loginClose = document.getElementById('login-close');
    const loginForm = document.getElementById('login-form');
    const loginUser = document.getElementById('login-user');
    const loginPass = document.getElementById('login-pass');
    const loginError = document.getElementById('login-error');
    const btnLoginSubmit = document.getElementById('btn-login-submit');

    // Display connected server host:port
    serverAddrEl.textContent = window.location.host || '本地服务器';

    // ---------------------------------------------------------
    // 1. Server health & admin session bootstrap
    // ---------------------------------------------------------
    async function loadServerStatus() {
      try {
        const health = await api.requestJson('/api/health');
        state.lastScanAt = health.lastScanAt || null;
        if (health.maxFileSizeBytes) {
          uploadLimitText.textContent = `支持多文件拖拽或点击上传 · 单文件上限 ${api.formatBytes(health.maxFileSizeBytes)} · 加密存入 ${health.uploadFolderName || 'uploadfiles'}`;
        }
        if (health.lastScanAt) {
          searchStatus.textContent = `最近全盘扫描：${api.formatTime(health.lastScanAt)} · 支持标题与正文关键词检索`;
        } else {
          searchStatus.textContent = '当前支持文件名标题搜索；管理员在后台执行「全盘扫描」后即可搜索文档正文关键词。';
        }
      } catch {
        serverAddrEl.textContent = '连接异常';
      }

      try {
        const me = await api.requestJson('/api/admin/me');
        state.isAdmin = !!me.authenticated;
        state.adminUser = me.username || null;
        if (state.isAdmin) {
          btnAdminEntry.textContent = `⚙ 进入后台 (${state.adminUser})`;
          btnAdminEntry.classList.add('btn-primary');
        }
      } catch {
        // keep default login button
      }
    }

    function openLoginModal() {
      loginError.classList.remove('visible');
      loginPass.value = '';
      loginModal.classList.add('open');
      setTimeout(() => loginPass.focus(), 50);
    }

    function closeLoginModal() {
      loginModal.classList.remove('open');
    }

    btnAdminEntry.addEventListener('click', () => {
      if (state.isAdmin) {
        window.location.href = '/admin';
      } else {
        openLoginModal();
      }
    });

    loginClose.addEventListener('click', closeLoginModal);
    loginModal.addEventListener('click', (e) => {
      if (e.target === loginModal) closeLoginModal();
    });

    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      loginError.classList.remove('visible');
      btnLoginSubmit.disabled = true;
      btnLoginSubmit.textContent = '正在验证…';
      try {
        await api.requestJson('/api/admin/login', {
          method: 'POST',
          body: {
            username: loginUser.value.trim(),
            password: loginPass.value,
          },
        });
        window.location.href = '/admin';
      } catch (err) {
        loginError.textContent = err.message || '登录失败';
        loginError.classList.add('visible');
        btnLoginSubmit.disabled = false;
        btnLoginSubmit.textContent = '登录并进入管理后台';
      }
    });

    // If redirected from /admin without session, prompt login automatically
    const params = new URLSearchParams(window.location.search);
    if (params.get('needAdmin') === '1') {
      openLoginModal();
      api.showToast('后台管理仅限管理员访问，请先登录', 'error');
    }

    // ---------------------------------------------------------
    // 2. Drag & Click Upload -> AES-256-GCM + 6-letter code
    // ---------------------------------------------------------
    function prependUploadResult(fileInfo) {
      const card = document.createElement('div');
      card.className = 'code-card';

      const info = document.createElement('div');
      info.className = 'code-card-info';

      const nameEl = document.createElement('div');
      nameEl.className = 'code-card-name';
      nameEl.textContent = fileInfo.originalName;
      nameEl.title = fileInfo.originalName;

      const metaEl = document.createElement('div');
      metaEl.className = 'code-card-meta';
      metaEl.textContent = `${api.formatBytes(fileInfo.size)} · 已加密存入 uploadfiles`;

      info.appendChild(nameEl);
      info.appendChild(metaEl);

      const right = document.createElement('div');
      right.style.display = 'flex';
      right.style.alignItems = 'center';
      right.style.gap = '8px';

      const codePill = document.createElement('span');
      codePill.className = 'code-pill';
      codePill.textContent = fileInfo.code;

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-sm';
      copyBtn.textContent = '复制提取码';
      copyBtn.addEventListener('click', async () => {
        const ok = await api.copyText(fileInfo.code);
        api.showToast(ok ? `提取码 ${fileInfo.code} 已复制` : `提取码：${fileInfo.code}`, 'success');
      });

      right.appendChild(codePill);
      right.appendChild(copyBtn);
      card.appendChild(info);
      card.appendChild(right);

      uploadResults.prepend(card);
    }

    async function handleFilesUpload(fileList) {
      const files = Array.from(fileList || []);
      if (!files.length) return;

      progressBox.classList.add('visible');
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        progressLabel.textContent = `正在加密上传 (${i + 1}/${files.length})：${file.name}`;
        progressPct.textContent = '0%';
        progressFill.style.width = '0%';
        try {
          const res = await api.uploadFileWithProgress(file, (pct) => {
            progressPct.textContent = `${pct}%`;
            progressFill.style.width = `${pct}%`;
          });
          prependUploadResult(res.file);
          api.showToast(`上传并加密成功！提取码：${res.file.code}`, 'success');
        } catch (err) {
          api.showToast(`上传 ${file.name} 失败：${err.message}`, 'error');
        }
      }

      setTimeout(() => {
        progressBox.classList.remove('visible');
      }, 600);
      fileInput.value = '';
    }

    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput.click();
      }
    });

    fileInput.addEventListener('change', () => {
      handleFilesUpload(fileInput.files);
    });

    ['dragenter', 'dragover'].forEach((ev) => {
      dropzone.addEventListener(ev, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add('drag-over');
      });
    });

    ['dragleave', 'drop'].forEach((ev) => {
      dropzone.addEventListener(ev, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('drag-over');
      });
    });

    dropzone.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files) {
        handleFilesUpload(e.dataTransfer.files);
      }
    });

    // ---------------------------------------------------------
    // 3. Download & Decrypt by 6-Letter Extraction Code
    // ---------------------------------------------------------
    function cleanCodeInput() {
      const cleaned = codeInput.value.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 6);
      codeInput.value = cleaned;
      return cleaned;
    }

    codeInput.addEventListener('input', () => {
      cleanCodeInput();
      downloadError.classList.remove('visible');
    });

    function triggerDecryptedDownload(code) {
      const a = document.createElement('a');
      a.href = api.buildUrl(`/api/files/download/${encodeURIComponent(code)}`);
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
      api.showToast(`正在从服务器解密下载 (${code})…`, 'success');
    }

    async function verifyCode(showError) {
      const code = cleanCodeInput();
      downloadError.classList.remove('visible');
      downloadPreview.classList.remove('visible');

      if (!/^[A-Z]{6}$/.test(code)) {
        if (showError) {
          downloadError.textContent = '请输入完整的 6 位英文字母提取码';
          downloadError.classList.add('visible');
        }
        return null;
      }

      try {
        const res = await api.requestJson(`/api/files/info/${encodeURIComponent(code)}`);
        state.verifiedCode = res.file.code;
        previewName.textContent = res.file.originalName;
        previewMeta.textContent = `大小：${api.formatBytes(res.file.size)} · 上传于 ${api.formatTime(res.file.uploadedAt)} · 已下载 ${res.file.downloads} 次`;
        downloadPreview.classList.add('visible');
        return res.file;
      } catch (err) {
        downloadError.textContent = err.message || '未找到对应文件';
        downloadError.classList.add('visible');
        return null;
      }
    }

    btnCheckCode.addEventListener('click', () => verifyCode(true));

    downloadForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const info = await verifyCode(true);
      if (info) {
        triggerDecryptedDownload(info.code);
      }
    });

    btnConfirmDownload.addEventListener('click', () => {
      if (state.verifiedCode) {
        triggerDecryptedDownload(state.verifiedCode);
      }
    });

    // ---------------------------------------------------------
    // 4. Keyword & Title Search (Across Full-Disk Scan Index)
    // ---------------------------------------------------------
    function renderSearchResults(data) {
      searchResults.innerHTML = '';

      const scanTip = data.lastScanAt
        ? `最近全盘扫描：${api.formatTime(data.lastScanAt)}`
        : '提示：后台尚未执行全盘扫描，当前仅可命中标题；管理员扫描后可检索正文内容';

      if (!data.query) {
        searchStatus.textContent = `请输入关键词进行检索（${scanTip}）`;
        return;
      }

      searchStatus.textContent = `关键词「${data.query}」共找到 ${data.total} 个匹配文件 · ${scanTip}`;

      if (!data.results || data.results.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.textContent = '没有找到匹配的文件，请尝试更换关键词或让管理员在后台执行「全盘扫描」。';
        searchResults.appendChild(empty);
        return;
      }

      for (const item of data.results) {
        const row = document.createElement('div');
        row.className = 'result-item';

        const main = document.createElement('div');
        main.className = 'result-main';

        const titleRow = document.createElement('div');
        titleRow.className = 'result-title-row';

        const titleEl = document.createElement('span');
        titleEl.className = 'result-title';
        titleEl.appendChild(api.createHighlightedFragment(item.originalName, data.query));
        titleRow.appendChild(titleEl);

        if (item.matchInTitle && item.matchInContent) {
          const b = document.createElement('span');
          b.className = 'badge badge-success';
          b.textContent = '标题 + 内容命中';
          titleRow.appendChild(b);
        } else if (item.matchInContent) {
          const b = document.createElement('span');
          b.className = 'badge badge-primary';
          b.textContent = '正文关键词命中';
          titleRow.appendChild(b);
        } else {
          const b = document.createElement('span');
          b.className = 'badge badge-neutral';
          b.textContent = '标题命中';
          titleRow.appendChild(b);
        }

        main.appendChild(titleRow);

        if (item.snippet) {
          const snip = document.createElement('div');
          snip.className = 'result-snippet';
          snip.appendChild(api.createHighlightedFragment(item.snippet, data.query));
          main.appendChild(snip);
        }

        const meta = document.createElement('div');
        meta.className = 'result-meta';
        meta.textContent = `提取码：${item.code} · 大小：${api.formatBytes(item.size)} · 上传于 ${api.formatTime(item.uploadedAt)}`;
        main.appendChild(meta);

        const actions = document.createElement('div');
        actions.className = 'result-actions';

        const fillBtn = document.createElement('button');
        fillBtn.type = 'button';
        fillBtn.className = 'btn btn-sm';
        fillBtn.textContent = `填入提取码 (${item.code})`;
        fillBtn.addEventListener('click', () => {
          codeInput.value = item.code;
          verifyCode(true);
          codeInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });

        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'btn btn-primary btn-sm';
        dlBtn.textContent = '⬇ 解密下载';
        dlBtn.addEventListener('click', () => triggerDecryptedDownload(item.code));

        actions.appendChild(fillBtn);
        actions.appendChild(dlBtn);

        row.appendChild(main);
        row.appendChild(actions);
        searchResults.appendChild(row);
      }
    }

    async function performSearch() {
      const q = searchInput.value.trim();
      if (!q) {
        searchResults.innerHTML = '';
        searchStatus.textContent = '请输入文件标题或内容关键词后再搜索。';
        return;
      }
      searchStatus.textContent = '正在检索…';
      try {
        const data = await api.requestJson(
          `/api/search?q=${encodeURIComponent(q)}&scope=${encodeURIComponent(state.searchScope)}`
        );
        renderSearchResults(data);
      } catch (err) {
        searchStatus.textContent = `检索失败：${err.message}`;
      }
    }

    searchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      performSearch();
    });

    scopeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        state.searchScope = btn.dataset.scope;
        scopeBtns.forEach((b) => b.classList.toggle('active', b === btn));
        if (searchInput.value.trim()) {
          performSearch();
        }
      });
    });

    loadServerStatus();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
