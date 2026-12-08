(function (global) {
  'use strict';

  const api = global.WangpanApi;

  const state = {
    sort: 'uploadedAt',
    order: 'desc',
    filter: '',
  };

  function renderScanBadge(status, chars) {
    const span = document.createElement('span');
    if (status === 'indexed') {
      span.className = 'badge badge-success';
      span.textContent = `已全文索引 (${chars} 字)`;
    } else if (status === 'binary') {
      span.className = 'badge badge-neutral';
      span.textContent = '二进制（索引标题）';
    } else if (status === 'empty') {
      span.className = 'badge badge-neutral';
      span.textContent = '空文本文件';
    } else if (status === 'too-large') {
      span.className = 'badge badge-warning';
      span.textContent = '超大跳过正文';
    } else if (status === 'error') {
      span.className = 'badge badge-warning';
      span.textContent = '解析异常';
    } else {
      span.className = 'badge badge-warning';
      span.textContent = '未扫描';
    }
    return span;
  }

  function init() {
    const adminUserBadge = document.getElementById('admin-user-badge');
    const btnLogout = document.getElementById('btn-logout');
    const btnOpenPassModal = document.getElementById('btn-open-pass-modal');

    const kpiFiles = document.getElementById('kpi-files');
    const kpiSize = document.getElementById('kpi-size');
    const kpiIndexed = document.getElementById('kpi-indexed');
    const kpiLastScan = document.getElementById('kpi-last-scan');

    const btnScan = document.getElementById('btn-scan');
    const scanStatusText = document.getElementById('scan-status-text');

    const adminFilter = document.getElementById('admin-filter');
    const adminSortSelect = document.getElementById('admin-sort-select');
    const adminOrderBtn = document.getElementById('admin-order-btn');
    const btnRefresh = document.getElementById('btn-refresh');
    const sortableHeaders = Array.from(document.querySelectorAll('th.sortable[data-sort]'));
    const filesTbody = document.getElementById('files-tbody');

    const passModal = document.getElementById('pass-modal');
    const passClose = document.getElementById('pass-close');
    const passForm = document.getElementById('pass-form');
    const passCurrent = document.getElementById('pass-current');
    const passNew = document.getElementById('pass-new');
    const passConfirm = document.getElementById('pass-confirm');
    const passAlert = document.getElementById('pass-alert');

    function updateSortUI() {
      adminSortSelect.value = state.sort;
      adminOrderBtn.textContent = state.order === 'asc' ? '↑ 升序' : '↓ 降序';
      sortableHeaders.forEach((th) => {
        const mark = th.querySelector('.sort-mark');
        if (!mark) return;
        if (th.dataset.sort === state.sort) {
          mark.textContent = state.order === 'asc' ? '▲' : '▼';
        } else {
          mark.textContent = '';
        }
      });
    }

    function updateScanReport(scan) {
      if (!scan || !scan.lastScanAt) {
        kpiIndexed.textContent = '0';
        kpiLastScan.textContent = '尚未扫描';
        scanStatusText.textContent = '尚未执行全盘扫描。点击右侧「立即执行全盘扫描」即可解密扫描 uploadfiles 中所有文件并建立关键词索引。';
        return;
      }
      const st = scan.stats || {};
      kpiIndexed.textContent = String(st.indexedTextFiles || 0);
      kpiLastScan.textContent = api.formatTime(scan.lastScanAt);
      const extra = [];
      if (st.discoveredRawFiles) extra.push(`自动加密纳管 ${st.discoveredRawFiles} 个目录直放文件`);
      if (st.removedMissingRecords) extra.push(`清理 ${st.removedMissingRecords} 条失效记录`);
      const extraStr = extra.length ? ` · ${extra.join(' · ')}` : '';
      scanStatusText.textContent =
        `扫描完成（耗时 ${st.durationMs || 0} ms）：共扫描 ${st.totalFiles || 0} 个文件，全文索引 ${st.indexedTextFiles || 0} 个文本/文档（累计 ${st.totalChars || 0} 字），二进制仅标题索引 ${st.binaryOnlyFiles || 0} 个${extraStr}。`;
    }

    function renderTable(files) {
      filesTbody.innerHTML = '';
      if (!files || files.length === 0) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 7;
        td.className = 'empty-state';
        td.textContent = state.filter ? '没有符合筛选条件的文件' : '服务器 uploadfiles 文件夹中暂无文件';
        tr.appendChild(td);
        filesTbody.appendChild(tr);
        return;
      }

      for (const file of files) {
        const tr = document.createElement('tr');

        // 1. Original filename
        const tdName = document.createElement('td');
        const nameStrong = document.createElement('div');
        nameStrong.style.fontWeight = '600';
        nameStrong.style.wordBreak = 'break-all';
        nameStrong.textContent = file.originalName;
        const storedSub = document.createElement('div');
        storedSub.style.fontSize = '0.74rem';
        storedSub.style.color = '#64748b';
        storedSub.textContent = `加密存储名：${file.storedName}`;
        tdName.appendChild(nameStrong);
        tdName.appendChild(storedSub);

        // 2. 6-letter extraction code
        const tdCode = document.createElement('td');
        const chip = document.createElement('span');
        chip.className = 'code-chip';
        chip.textContent = file.code;
        chip.title = '点击复制提取码';
        chip.addEventListener('click', async () => {
          const ok = await api.copyText(file.code);
          api.showToast(ok ? `提取码 ${file.code} 已复制` : `提取码：${file.code}`, 'success');
        });
        tdCode.appendChild(chip);

        // 3. Size
        const tdSize = document.createElement('td');
        tdSize.textContent = api.formatBytes(file.size);

        // 4. UploadedAt
        const tdTime = document.createElement('td');
        tdTime.style.whiteSpace = 'nowrap';
        tdTime.textContent = api.formatTime(file.uploadedAt);

        // 5. Downloads
        const tdDl = document.createElement('td');
        tdDl.textContent = String(file.downloads || 0);

        // 6. Scan Index Status
        const tdScan = document.createElement('td');
        tdScan.appendChild(renderScanBadge(file.scanStatus, file.indexedChars || 0));

        // 7. Actions (Download & Delete)
        const tdActions = document.createElement('td');
        const actWrap = document.createElement('div');
        actWrap.style.display = 'flex';
        actWrap.style.gap = '6px';
        actWrap.style.flexWrap = 'nowrap';

        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'btn btn-sm';
        dlBtn.textContent = '⬇ 下载';
        dlBtn.addEventListener('click', () => {
          const a = document.createElement('a');
          a.href = api.buildUrl(`/api/admin/files/${encodeURIComponent(file.id)}/download`);
          a.download = '';
          document.body.appendChild(a);
          a.click();
          a.remove();
          api.showToast(`正在解密下载：${file.originalName}`, 'success');
          setTimeout(loadFiles, 800);
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-danger btn-sm';
        delBtn.textContent = '🗑 删除';
        delBtn.addEventListener('click', async () => {
          const confirmed = window.confirm(`确定彻底删除文件「${file.originalName}」（提取码 ${file.code}）吗？此操作不可恢复。`);
          if (!confirmed) return;
          delBtn.disabled = true;
          try {
            await api.requestJson(`/api/admin/files/${encodeURIComponent(file.id)}`, {
              method: 'DELETE',
            });
            api.showToast(`已删除：${file.originalName}`, 'success');
            await loadFiles();
          } catch (err) {
            api.showToast(`删除失败：${err.message}`, 'error');
            delBtn.disabled = false;
          }
        });

        actWrap.appendChild(dlBtn);
        actWrap.appendChild(delBtn);
        tdActions.appendChild(actWrap);

        tr.appendChild(tdName);
        tr.appendChild(tdCode);
        tr.appendChild(tdSize);
        tr.appendChild(tdTime);
        tr.appendChild(tdDl);
        tr.appendChild(tdScan);
        tr.appendChild(tdActions);
        filesTbody.appendChild(tr);
      }
    }

    async function loadFiles() {
      updateSortUI();
      try {
        const q = new URLSearchParams({
          sort: state.sort,
          order: state.order,
          q: state.filter,
        });
        const data = await api.requestJson(`/api/admin/files?${q.toString()}`);
        adminUserBadge.textContent = `管理员：${data.username}`;
        kpiFiles.textContent = String(data.totalFiles || 0);
        kpiSize.textContent = api.formatBytes(data.totalBytes || 0);
        updateScanReport(data.scan);
        renderTable(data.files);
      } catch (err) {
        if (err.status === 401) {
          window.location.href = '/?needAdmin=1';
          return;
        }
        api.showToast(`加载文件列表失败：${err.message}`, 'error');
      }
    }

    // Sorting & Filtering
    sortableHeaders.forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        if (state.sort === key) {
          state.order = state.order === 'asc' ? 'desc' : 'asc';
        } else {
          state.sort = key;
          state.order = key === 'originalName' || key === 'code' ? 'asc' : 'desc';
        }
        loadFiles();
      });
    });

    adminSortSelect.addEventListener('change', () => {
      state.sort = adminSortSelect.value;
      loadFiles();
    });

    adminOrderBtn.addEventListener('click', () => {
      state.order = state.order === 'asc' ? 'desc' : 'asc';
      loadFiles();
    });

    let filterTimer = null;
    adminFilter.addEventListener('input', () => {
      clearTimeout(filterTimer);
      filterTimer = setTimeout(() => {
        state.filter = adminFilter.value.trim();
        loadFiles();
      }, 200);
    });

    btnRefresh.addEventListener('click', () => loadFiles());

    // Full-Disk Scan of uploadfiles/
    btnScan.addEventListener('click', async () => {
      btnScan.disabled = true;
      btnScan.textContent = '⏳ 正在全盘解密扫描…';
      scanStatusText.textContent = '正在扫描服务器 uploadfiles 文件夹并重建全文索引，请稍候…';
      try {
        const res = await api.requestJson('/api/admin/scan', { method: 'POST' });
        updateScanReport(res.scan);
        api.showToast(`全盘扫描完成，已索引 ${res.scan.stats.indexedTextFiles} 个文本文档`, 'success');
        await loadFiles();
      } catch (err) {
        if (err.status === 401) {
          window.location.href = '/?needAdmin=1';
          return;
        }
        scanStatusText.textContent = `全盘扫描失败：${err.message}`;
        api.showToast(`扫描失败：${err.message}`, 'error');
      } finally {
        btnScan.disabled = false;
        btnScan.textContent = '🚀 立即执行全盘扫描';
      }
    });

    // Logout
    btnLogout.addEventListener('click', async () => {
      try {
        await api.requestJson('/api/admin/logout', { method: 'POST' });
      } catch {
        // redirect anyway
      }
      window.location.href = '/';
    });

    // Change Password Modal
    function closePassModal() {
      passModal.classList.remove('open');
    }

    btnOpenPassModal.addEventListener('click', () => {
      passForm.reset();
      passAlert.className = 'alert';
      passModal.classList.add('open');
      setTimeout(() => passCurrent.focus(), 50);
    });

    passClose.addEventListener('click', closePassModal);
    passModal.addEventListener('click', (e) => {
      if (e.target === passModal) closePassModal();
    });

    passForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      passAlert.className = 'alert';
      if (passNew.value !== passConfirm.value) {
        passAlert.className = 'alert alert-error visible';
        passAlert.textContent = '两次输入的新密码不一致';
        return;
      }
      try {
        await api.requestJson('/api/admin/password', {
          method: 'POST',
          body: {
            currentPassword: passCurrent.value,
            newPassword: passNew.value,
          },
        });
        passAlert.className = 'alert alert-success visible';
        passAlert.textContent = '管理员密码已更新！';
        api.showToast('管理员密码修改成功', 'success');
        setTimeout(closePassModal, 800);
      } catch (err) {
        passAlert.className = 'alert alert-error visible';
        passAlert.textContent = err.message || '修改失败';
      }
    });

    loadFiles();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
