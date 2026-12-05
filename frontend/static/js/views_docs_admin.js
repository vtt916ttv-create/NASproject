// Weekly Markdown Records & NAS File Browser, Process Dictionary, Archive Bin, and Admin Panel

import {
  apiFetch,
  copyToClipboard,
  escapeHtml,
  formatBytes,
  hasPerm,
  lineColor,
  openLightbox,
  showToast,
  state,
  statusBadgeClass,
} from "./api.js";
import { renderMarkdown } from "./markdown.js";
import { closeModal, openDeleteProjectModal, openModal } from "./modals.js";

function insertAtCursor(textarea, snippet) {
  if (!textarea) return;
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  const before = textarea.value.slice(0, start);
  const after = textarea.value.slice(end);
  textarea.value = `${before}${snippet}${after}`;
  const pos = start + snippet.length;
  textarea.selectionStart = pos;
  textarea.selectionEnd = pos;
  textarea.focus();
  textarea.dispatchEvent(new Event("input"));
}

// =========================================================================
// 6. PROJECT WEEKLY MARKDOWN RECORD & NAS FOLDER BROWSER
// =========================================================================
export async function renderRecordsView(container, helpers) {
  // Include archived projects too if user jumped from Archive Bin
  let allProjects = [...(state.projects || [])];
  try {
    const archRes = await apiFetch("/api/projects?archived=1");
    if (archRes.projects?.length) {
      const existingIds = new Set(allProjects.map((p) => p.id));
      for (const ap of archRes.projects) {
        if (!existingIds.has(ap.id)) allProjects.push(ap);
      }
    }
  } catch {
    // ignore
  }

  if (allProjects.length === 0) {
    container.innerHTML = `
      <div class="card">
        <div class="empty-state">
          暂无项目。新建项目后，系统会自动在 NAS 本地创建项目文件夹与 <code>项目记录.md</code>，您可以在此每周更新文字记录、插入可预览的照片与文档超链接。
        </div>
      </div>`;
    return;
  }

  let targetId = state.recordsProjectId || (state.selectedProjectId ? Number(state.selectedProjectId) : allProjects[0].id);
  if (!allProjects.some((p) => p.id === targetId)) targetId = allProjects[0].id;
  state.recordsProjectId = targetId;

  container.innerHTML = `<div class="empty-state">正在读取 NAS 本地 Markdown 记录与文件列表...</div>`;

  try {
    const [mdData, assetData] = await Promise.all([
      apiFetch(`/api/projects/${targetId}/markdown`),
      apiFetch(`/api/projects/${targetId}/assets`),
    ]);

    const currentProj = allProjects.find((p) => p.id === targetId);
    const canEdit = hasPerm("log.edit");
    const canUpload = hasPerm("file.upload");
    const canDelFile = hasPerm("file.delete");
    let viewMode = "split"; // split | edit | preview

    container.innerHTML = `
      <div class="toolbar">
        <span style="font-weight:700;font-size:13px;">选择项目：</span>
        <select id="rec-project-select" class="select-control" style="min-width:260px;">
          ${allProjects
            .map(
              (p) =>
                `<option value="${p.id}" ${p.id === targetId ? "selected" : ""}>${escapeHtml(p.project_code)} ${escapeHtml(p.name)}${p.is_archived ? " [已归档]" : ""}</option>`
            )
            .join("")}
        </select>

        ${
          mdData.is_updated_this_week
            ? `<span class="badge badge-green">✅ 本周 (${escapeHtml(mdData.current_week)}) 已更新</span>`
            : `<span class="badge badge-warn">⏰ 本周 (${escapeHtml(mdData.current_week)}) 待更新</span>`
        }
        ${currentProj?.is_archived ? `<span class="badge badge-purple">已归档 · 文件保留在 NAS</span>` : ""}

        <div class="toolbar-spacer"></div>
        <span class="md-nas-pill" id="rec-copy-folder" title="点击复制项目 NAS 相对目录">📂 ${escapeHtml(mdData.nas_folder_path)}</span>
        <a class="btn btn-sm" href="/api/projects/${targetId}/markdown/download" target="_blank">⬇️ 下载 .md</a>
      </div>

      <div class="records-layout">
        <!-- 左侧 Markdown 编辑器与实时预览 -->
        <div class="md-workspace">
          <div class="md-toolbar">
            <div style="display:flex;gap:4px;">
              <button class="btn btn-xs btn-primary md-mode-btn" data-mode="split">分屏对照</button>
              <button class="btn btn-xs md-mode-btn" data-mode="edit">纯编辑</button>
              <button class="btn btn-xs md-mode-btn" data-mode="preview">纯预览</button>
            </div>
            <span style="color:var(--border-strong)">|</span>
            ${
              canEdit
                ? `<button id="md-insert-week" class="btn btn-xs">📅 插入本周章节 (${escapeHtml(mdData.current_week)})</button>`
                : ""
            }
            ${
              canUpload
                ? `
                  <button id="md-upload-img-btn" class="btn btn-xs">🖼️ 上传照片（内联显示）</button>
                  <button id="md-upload-file-btn" class="btn btn-xs">📎 上传文档（超链接）</button>
                  <input type="file" id="md-img-input" accept="image/*" multiple class="hidden" />
                  <input type="file" id="md-file-input" multiple class="hidden" />
                `
                : ""
            }
            ${canEdit ? `<button id="md-insert-nas-path" class="btn btn-xs">📁 插入 NAS 路径</button>` : ""}
            <div class="toolbar-spacer"></div>
            ${
              canEdit
                ? `
                  <input type="text" id="md-save-summary" class="input-control" placeholder="本次周更摘要（选填）" style="width:170px;padding:4px 8px;font-size:12px;" />
                  <button id="md-save-btn" class="btn btn-primary btn-sm">💾 保存至 NAS (Ctrl+S)</button>
                `
                : `<span class="badge badge-gray">只读模式</span>`
            }
          </div>

          <div class="md-split" id="md-split-wrap">
            <textarea id="md-editor-area" class="md-editor" ${canEdit ? "" : "readonly"} placeholder="支持标准 Markdown 语法；可直接粘贴截图 (Ctrl+V) 上传照片..."></textarea>
            <div id="md-preview-area" class="md-preview"></div>
          </div>

          <div style="padding:8px 14px;background:#f8fafc;border-top:1px solid var(--border);display:flex;justify-content:space-between;font-size:12px;color:var(--text-muted);flex-wrap:wrap;gap:8px;">
            <span>📄 NAS 实体文件：<code>${escapeHtml(mdData.nas_folder_path)}项目记录.md</code>（上次更新：${escapeHtml(mdData.last_log_updated_at || "未记录")}）</span>
            <span>💡 提示：图片自动存入 <code>images/</code> 并在预览中直接显示；文档自动存入 <code>files/</code> 并生成下载超链接。</span>
          </div>
        </div>

        <!-- 右侧 NAS 文件夹浏览器 + 周更历史 -->
        <div>
          <!-- 照片库 (images/) -->
          <div class="card">
            <div class="card-header">
              <h4 class="card-title">🖼️ 照片目录 (images/)</h4>
              <span class="badge badge-gray">${assetData.images.length}</span>
            </div>
            <div class="card-body">
              ${
                assetData.images.length === 0
                  ? `<div class="help-text">暂无照片，可在编辑器上传或直接 Ctrl+V 粘贴截图。</div>`
                  : `<div class="asset-thumb-grid">
                      ${assetData.images
                        .map(
                          (img) => `
                        <div class="asset-thumb-card">
                          <img src="${escapeHtml(img.url)}" alt="${escapeHtml(img.filename)}" class="asset-zoom-img" data-src="${escapeHtml(img.url)}" data-caption="${escapeHtml(img.filename)}" loading="lazy" />
                          <div class="asset-thumb-actions">
                            <button class="btn btn-xs btn-insert-asset" data-md="![${escapeHtml(img.filename)}](${escapeHtml(img.rel_md_path)})" title="插入到Markdown">插入</button>
                            ${canDelFile ? `<button class="btn btn-xs btn-outline-danger btn-del-asset" data-cat="images" data-fname="${escapeHtml(img.filename)}" title="从NAS删除">删</button>` : ""}
                          </div>
                        </div>`
                        )
                        .join("")}
                    </div>`
              }
            </div>
          </div>

          <!-- 文档库 (files/) -->
          <div class="card">
            <div class="card-header">
              <h4 class="card-title">📎 文档目录 (files/)</h4>
              <span class="badge badge-gray">${assetData.files.length}</span>
            </div>
            <div class="card-body">
              ${
                assetData.files.length === 0
                  ? `<div class="help-text">暂无附件文档（文档仅以超链接形式引用，不直接渲染内容）。</div>`
                  : assetData.files
                      .map(
                        (f) => `
                    <div class="asset-file-item">
                      <a class="asset-file-name" href="${escapeHtml(f.url)}?download=1" target="_blank" title="${escapeHtml(f.filename)} (${formatBytes(f.size)})">
                        📄 ${escapeHtml(f.filename)}
                      </a>
                      <span style="font-size:11px;color:var(--text-light);">${formatBytes(f.size)}</span>
                      <button class="btn btn-xs btn-insert-asset" data-md="[📄 ${escapeHtml(f.filename)}](${escapeHtml(f.rel_md_path)})">插链接</button>
                      ${canDelFile ? `<button class="btn btn-xs btn-outline-danger btn-del-asset" data-cat="files" data-fname="${escapeHtml(f.filename)}">删</button>` : ""}
                    </div>`
                      )
                      .join("")
              }
            </div>
          </div>

          <!-- 周更历史快照 -->
          <div class="card">
            <div class="card-header">
              <h4 class="card-title">🕒 每周更新历史</h4>
              <span class="badge badge-gray">${mdData.history.length}</span>
            </div>
            <div class="card-body" style="max-height:240px;overflow-y:auto;">
              ${
                mdData.history.length === 0
                  ? `<div class="help-text">暂无历史版本</div>`
                  : mdData.history
                      .map(
                        (h) => `
                    <div style="padding:7px 0;border-bottom:1px solid var(--border);font-size:12px;display:flex;justify-content:space-between;align-items:center;gap:6px;">
                      <div>
                        <span class="badge badge-blue" style="font-size:10.5px;">${escapeHtml(h.iso_week)}</span>
                        <strong>${escapeHtml(h.editor_name)}</strong>
                        <div style="color:var(--text-muted);margin-top:2px;">${escapeHtml(h.summary)}</div>
                        <div style="color:var(--text-light);font-size:11px;">${escapeHtml(h.created_at)}</div>
                      </div>
                      <button class="btn btn-xs btn-view-snapshot" data-hid="${h.id}">查看</button>
                    </div>`
                      )
                      .join("")
              }
            </div>
          </div>
        </div>
      </div>
    `;

    const editor = container.querySelector("#md-editor-area");
    const preview = container.querySelector("#md-preview-area");
    const splitWrap = container.querySelector("#md-split-wrap");

    editor.value = mdData.content || "";

    const updatePreview = () => {
      preview.innerHTML = renderMarkdown(editor.value, targetId);
      preview.querySelectorAll("[data-lightbox-src]").forEach((img) => {
        img.addEventListener("click", () => openLightbox(img.dataset.lightboxSrc, img.dataset.lightboxCaption || ""));
      });
      preview.querySelectorAll("[data-copy-path]").forEach((pill) => {
        pill.addEventListener("click", () => copyToClipboard(pill.dataset.copyPath, "NAS 路径"));
      });
    };
    updatePreview();

    editor.addEventListener("input", updatePreview);

    // Project switcher
    container.querySelector("#rec-project-select").addEventListener("change", (e) => {
      state.recordsProjectId = Number(e.target.value);
      renderRecordsView(container, helpers);
    });

    container.querySelector("#rec-copy-folder")?.addEventListener("click", () => {
      copyToClipboard(mdData.nas_folder_path, "项目 NAS 目录");
    });

    // View mode switching
    container.querySelectorAll(".md-mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        viewMode = btn.dataset.mode;
        container.querySelectorAll(".md-mode-btn").forEach((b) => b.classList.remove("btn-primary"));
        btn.classList.add("btn-primary");
        splitWrap.className = `md-split mode-${viewMode}`;
        editor.classList.toggle("hidden", viewMode === "preview");
        preview.classList.toggle("hidden", viewMode === "edit");
      });
    });

    // Save Markdown to NAS
    const doSaveMarkdown = async () => {
      if (!canEdit) return;
      try {
        const summary = container.querySelector("#md-save-summary")?.value || "";
        const res = await apiFetch(`/api/projects/${targetId}/markdown`, {
          method: "PUT",
          body: { content: editor.value, summary },
        });
        showToast(res.message || "周记录已保存至 NAS", "success");
        await helpers.refreshProjectsOnly();
        renderRecordsView(container, helpers);
      } catch (err) {
        showToast(err.message || "保存失败", "error");
      }
    };

    container.querySelector("#md-save-btn")?.addEventListener("click", doSaveMarkdown);
    editor.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        doSaveMarkdown();
      }
    });

    // Insert current week section
    container.querySelector("#md-insert-week")?.addEventListener("click", async () => {
      try {
        const res = await apiFetch(`/api/projects/${targetId}/markdown/week-template`, { method: "POST" });
        if (editor.value.includes(`## ${res.iso_week}`)) {
          showToast(`文档中已存在 ${res.iso_week} 本周章节`, "warn");
          return;
        }
        editor.value = `${editor.value.trimEnd()}\n${res.template}`;
        updatePreview();
        editor.scrollTop = editor.scrollHeight;
        showToast(`已追加 ${res.iso_week} 周记录模板，请填写后保存`, "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    // Upload helper (images & files)
    const uploadFiles = async (fileList, category) => {
      if (!fileList || fileList.length === 0) return;
      for (const file of fileList) {
        const fd = new FormData();
        fd.append("category", category);
        fd.append("file", file);
        try {
          const res = await apiFetch(`/api/projects/${targetId}/assets/upload`, {
            method: "POST",
            body: fd,
          });
          insertAtCursor(editor, `\n${res.asset.markdown_snippet}\n`);
          showToast(`已上传至 NAS ${category}/：${res.asset.filename}`, "success");
        } catch (err) {
          showToast(`上传 ${file.name} 失败：${err.message}`, "error");
        }
      }
      // Save markdown automatically? Better let preview show immediately and refresh asset sidebar after save or now
      const savedContent = editor.value;
      if (canEdit) {
        await apiFetch(`/api/projects/${targetId}/markdown`, {
          method: "PUT",
          body: { content: savedContent, summary: `上传${category === "images" ? "照片" : "文档"}并插入记录` },
        });
      }
      renderRecordsView(container, helpers);
    };

    const imgInput = container.querySelector("#md-img-input");
    const fileInput = container.querySelector("#md-file-input");
    container.querySelector("#md-upload-img-btn")?.addEventListener("click", () => imgInput?.click());
    container.querySelector("#md-upload-file-btn")?.addEventListener("click", () => fileInput?.click());
    imgInput?.addEventListener("change", () => uploadFiles(imgInput.files, "images"));
    fileInput?.addEventListener("change", () => uploadFiles(fileInput.files, "files"));

    // Support Ctrl+V image paste directly into Markdown editor!
    if (canUpload) {
      editor.addEventListener("paste", (e) => {
        const items = e.clipboardData?.items || [];
        const imgs = [];
        for (const item of items) {
          if (item.type.startsWith("image/")) {
            const f = item.getAsFile();
            if (f) imgs.push(f);
          }
        }
        if (imgs.length > 0) {
          e.preventDefault();
          uploadFiles(imgs, "images");
        }
      });
    }

    // Insert NAS shared UNC path
    container.querySelector("#md-insert-nas-path")?.addEventListener("click", () => {
      const defPath = mdData.drawing_server_path || state.meta?.settings?.nas_drawing_root || "\\\\192.168.6.69\\综合部询价、投产版图纸\\";
      const dlg = openModal(`
        <div class="modal-header">
          <h3>📁 插入已有 NAS 共享路径超链接</h3>
          <button class="btn btn-ghost btn-sm" data-close-modal>&times;</button>
        </div>
        <div class="modal-body">
          <div class="form-group">
            <label>链接显示名称</label>
            <input type="text" id="nas-link-label" value="投产版图纸目录" />
          </div>
          <div class="form-group">
            <label>NAS 共享路径（UNC 路径）</label>
            <input type="text" id="nas-link-path" value="${escapeHtml(defPath)}" />
            <div class="help-text">插入后在预览中会显示为可一键复制路径的金色标签，方便团队在资源管理器中直接打开。</div>
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn" data-close-modal>取消</button>
          <button class="btn btn-primary" id="nas-link-ok">插入到文档</button>
        </div>
      `, "520px");
      dlg.querySelector("#nas-link-ok").addEventListener("click", () => {
        const lbl = dlg.querySelector("#nas-link-label").value.trim() || "NAS共享目录";
        const pth = dlg.querySelector("#nas-link-path").value.trim();
        if (!pth) return;
        const snippet = `[${lbl}](nas://${encodeURIComponent(pth)})`;
        closeModal();
        insertAtCursor(editor, snippet);
      });
    });

    // Asset sidebar actions
    container.querySelectorAll(".asset-zoom-img").forEach((img) =>
      img.addEventListener("click", () => openLightbox(img.dataset.src, img.dataset.caption))
    );
    container.querySelectorAll(".btn-insert-asset").forEach((btn) =>
      btn.addEventListener("click", () => {
        if (!canEdit) return;
        insertAtCursor(editor, `\n${btn.dataset.md}\n`);
        showToast("已插入到光标位置，请记得点击保存", "info");
      })
    );
    container.querySelectorAll(".btn-del-asset").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const { cat, fname } = btn.dataset;
        if (!window.confirm(`确定从 NAS 本地永久删除 ${cat}/${fname} 吗？`)) return;
        try {
          await apiFetch(`/api/projects/${targetId}/assets/${cat}/${encodeURIComponent(fname)}`, {
            method: "DELETE",
          });
          showToast("已从 NAS 删除文件", "success");
          renderRecordsView(container, helpers);
        } catch (err) {
          showToast(err.message || "删除失败", "error");
        }
      })
    );

    // View snapshot modal
    container.querySelectorAll(".btn-view-snapshot").forEach((btn) =>
      btn.addEventListener("click", async () => {
        try {
          const res = await apiFetch(`/api/projects/${targetId}/markdown/history/${btn.dataset.hid}`);
          const snap = res.snapshot;
          const snapDlg = openModal(`
            <div class="modal-header">
              <h3>🕒 历史快照 · ${escapeHtml(snap.iso_week)}（${escapeHtml(snap.editor_name)} · ${escapeHtml(snap.created_at)}）</h3>
              <button class="btn btn-ghost btn-sm" data-close-modal>&times;</button>
            </div>
            <div class="modal-body">
              <div class="md-preview" style="max-height:65vh;">${renderMarkdown(snap.content_snapshot, targetId)}</div>
            </div>
            <div class="modal-footer">
              <button class="btn" data-close-modal>关闭</button>
            </div>
          `, "780px");
          snapDlg.querySelectorAll("[data-lightbox-src]").forEach((img) => {
            img.addEventListener("click", () => openLightbox(img.dataset.lightboxSrc, img.dataset.lightboxCaption || ""));
          });
          snapDlg.querySelectorAll("[data-copy-path]").forEach((pill) => {
            pill.addEventListener("click", () => copyToClipboard(pill.dataset.copyPath, "NAS 路径"));
          });
        } catch (err) {
          showToast(err.message, "error");
        }
      })
    );
  } catch (err) {
    container.innerHTML = `<div class="alert alert-danger">加载项目记录失败：${escapeHtml(err.message)}</div>`;
  }
}

// =========================================================================
// 7. PROCESS DICTIONARY & TEMPLATES VIEW
// =========================================================================
export function renderDictionaryView(container, helpers) {
  const dict = state.meta?.process_dictionary || [];
  const templates = state.meta?.templates || [];
  const canManage = hasPerm("dict.manage");

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">📋 4 类建单模板（工序固化规范 v1.0 §4）</h3>
      </div>
      <div class="card-body">
        <div class="project-card-grid">
          ${templates
            .map(
              (t) => `
            <div class="project-card">
              <div style="font-weight:700;font-size:14.5px;margin-bottom:4px;">${escapeHtml(t.name)}</div>
              <div style="font-size:12.5px;color:var(--text-muted);margin-bottom:8px;">${escapeHtml(t.desc)}</div>
              <div style="display:flex;flex-wrap:wrap;gap:4px;">
                ${t.processes.map((c) => `<span class="badge badge-blue">${escapeHtml(c)}</span>`).join("")}
              </div>
            </div>`
            )
            .join("")}
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h3 class="card-title">📖 标准工序字典（8 大线别 · 6 阶段 · 含评审与异常处理线）</h3>
        ${canManage ? `<button id="dict-add-btn" class="btn btn-primary btn-sm">+ 新增/编辑工序</button>` : ""}
      </div>
      <div class="table-wrap" style="max-height:560px;border:none;">
        <table class="data-table">
          <thead>
            <tr>
              <th>编码</th>
              <th>工序名</th>
              <th>线别</th>
              <th>阶段</th>
              <th>默认负责人</th>
              <th>前置工序</th>
              <th>交付物</th>
              <th>必填字段</th>
              <th>卡点</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            ${dict
              .map(
                (p) => `
              <tr class="${p.is_exception ? "row-exception" : ""}">
                <td><strong style="color:${lineColor(p.line_code)}">${escapeHtml(p.code)}</strong></td>
                <td><strong>${escapeHtml(p.name)}</strong></td>
                <td><span class="badge" style="background:${lineColor(p.line_code)}18;color:${lineColor(p.line_code)};">${escapeHtml(p.line_code)}</span></td>
                <td><span class="badge badge-gray">${escapeHtml(p.stage_code)}</span></td>
                <td>${escapeHtml(p.default_owner)}</td>
                <td>${escapeHtml(p.prereq_codes || "—")}</td>
                <td>${escapeHtml(p.deliverable || "—")}</td>
                <td style="font-size:12px;">${escapeHtml(p.required_fields || "—")}</td>
                <td>${p.is_gate ? `<span class="badge badge-danger">★ 强制卡点</span>` : "—"}</td>
                <td style="font-size:12px;color:var(--text-muted);">${escapeHtml(p.notes || "")}</td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelector("#dict-add-btn")?.addEventListener("click", () => {
    const dlg = openModal(`
      <div class="modal-header">
        <h3>📖 新增 / 修改标准工序（同编码覆盖更新）</h3>
        <button class="btn btn-ghost btn-sm" data-close-modal>&times;</button>
      </div>
      <form id="dict-form" class="modal-body">
        <div class="form-row-3">
          <div class="form-group"><label>工序编码 *</label><input type="text" name="code" placeholder="如 M07" required /></div>
          <div class="form-group"><label>工序名 *</label><input type="text" name="name" placeholder="如 精密磨削" required /></div>
          <div class="form-group"><label>默认负责人 *</label><input type="text" name="default_owner" placeholder="如 朱鑫" required /></div>
        </div>
        <div class="form-row-3">
          <div class="form-group"><label>线别码 (M/O/A/D/Q/P/R/X)</label><input type="text" name="line_code" value="M" required /></div>
          <div class="form-group"><label>阶段码 (S1~S6)</label><input type="text" name="stage_code" value="S4" required /></div>
          <div class="form-group"><label>前置工序（逗号分隔）</label><input type="text" name="prereq_codes" placeholder="如 D02" /></div>
        </div>
        <div class="form-row">
          <div class="form-group"><label>交付物</label><input type="text" name="deliverable" /></div>
          <div class="form-group"><label>必填字段提示</label><input type="text" name="required_fields" /></div>
        </div>
        <div class="form-group"><label>备注说明</label><input type="text" name="notes" /></div>
        <div style="display:flex;gap:18px;">
          <label><input type="checkbox" name="is_gate" /> 标记为卡点工序 (★)</label>
          <label><input type="checkbox" name="is_exception" /> 标记为异常工序 (X)</label>
        </div>
      </form>
      <div class="modal-footer">
        <button class="btn" data-close-modal>取消</button>
        <button class="btn btn-primary" id="dict-save-btn">保存工序</button>
      </div>
    `);
    dlg.querySelector("#dict-save-btn").addEventListener("click", async () => {
      const form = dlg.querySelector("#dict-form");
      if (!form.reportValidity()) return;
      const fd = new FormData(form);
      try {
        await apiFetch("/api/dictionary", {
          method: "POST",
          body: {
            code: fd.get("code"),
            name: fd.get("name"),
            line_code: fd.get("line_code"),
            stage_code: fd.get("stage_code"),
            default_owner: fd.get("default_owner"),
            prereq_codes: fd.get("prereq_codes"),
            deliverable: fd.get("deliverable"),
            required_fields: fd.get("required_fields"),
            notes: fd.get("notes"),
            is_gate: fd.get("is_gate") === "on",
            is_exception: fd.get("is_exception") === "on",
          },
        });
        closeModal();
        showToast("工序字典已保存", "success");
        await helpers.refreshAll();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  });
}

// =========================================================================
// 8. ARCHIVE BIN VIEW
// =========================================================================
export async function renderArchiveView(container, helpers) {
  container.innerHTML = `<div class="empty-state">加载归档箱数据...</div>`;
  try {
    const [projRes, taskRes] = await Promise.all([
      apiFetch("/api/projects?archived=1"),
      apiFetch("/api/tasks?archived=1&include_root=0"),
    ]);
    const archProjects = projRes.projects || [];
    const archTasks = taskRes.tasks || [];
    const canRestore = hasPerm("project.archive");
    const canDelete = hasPerm("project.delete");

    container.innerHTML = `
      <div class="alert alert-info">
        📦 <strong>归档机制说明：</strong>归档后的项目与任务已从主工作台面板隐藏，但<strong>所有项目文件夹、Markdown 记录、照片和文档均完整存储在 NAS 本地</strong>，可随时在此查阅或一键恢复。
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">📁 已归档项目（${archProjects.length}）</h3>
        </div>
        <div class="card-body">
          ${
            archProjects.length === 0
              ? `<div class="help-text">暂无已归档项目。</div>`
              : `<div class="table-wrap" style="border:none;">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>项目号</th>
                        <th>项目名称</th>
                        <th>终态</th>
                        <th>NAS 本地文件夹（已保留）</th>
                        <th>归档时间 / 操作人</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${archProjects
                        .map(
                          (p) => `
                        <tr>
                          <td><span class="badge badge-blue">${escapeHtml(p.project_code)}</span></td>
                          <td><strong>${escapeHtml(p.name)}</strong></td>
                          <td><span class="badge ${statusBadgeClass(p.status)}">${escapeHtml(p.status)}</span></td>
                          <td><code>${escapeHtml(p.nas_folder_path)}</code></td>
                          <td style="font-size:12px;">${escapeHtml(p.archived_at)} · ${escapeHtml(p.archived_by)}</td>
                          <td style="display:flex;gap:6px;">
                            <button class="btn btn-xs btn-primary arch-view-md" data-pid="${p.id}">📝 查看文档</button>
                            ${canRestore ? `<button class="btn btn-xs arch-restore-proj" data-pid="${p.id}">恢复活跃</button>` : ""}
                            ${canDelete ? `<button class="btn btn-xs btn-outline-danger arch-del-proj" data-pid="${p.id}">永久删除</button>` : ""}
                          </td>
                        </tr>`
                        )
                        .join("")}
                    </tbody>
                  </table>
                </div>`
          }
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">📋 已归档任务（${archTasks.length}）</h3>
        </div>
        <div class="card-body">
          ${
            archTasks.length === 0
              ? `<div class="help-text">暂无已归档任务。</div>`
              : `<div class="table-wrap" style="border:none;max-height:360px;">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>所属项目</th>
                        <th>任务标题</th>
                        <th>工序</th>
                        <th>负责人</th>
                        <th>状态</th>
                        <th>归档时间</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${archTasks
                        .map(
                          (t) => `
                        <tr>
                          <td><span class="badge badge-gray">${escapeHtml(t.project_code)}</span></td>
                          <td>${escapeHtml(t.title)}</td>
                          <td>${escapeHtml(t.process_code || "—")}</td>
                          <td>${escapeHtml(t.owner_name)}</td>
                          <td><span class="badge ${statusBadgeClass(t.status)}">${escapeHtml(t.status)}</span></td>
                          <td style="font-size:12px;">${escapeHtml(t.archived_at || "随项目归档")}</td>
                          <td>
                            ${!t.project_archived && hasPerm("task.archive") ? `<button class="btn btn-xs arch-restore-task" data-tid="${t.id}">恢复</button>` : `<span class="help-text">随项目归档</span>`}
                          </td>
                        </tr>`
                        )
                        .join("")}
                    </tbody>
                  </table>
                </div>`
          }
        </div>
      </div>
    `;

    container.querySelectorAll(".arch-view-md").forEach((btn) =>
      btn.addEventListener("click", () => {
        state.recordsProjectId = Number(btn.dataset.pid);
        helpers.switchView("records");
      })
    );
    container.querySelectorAll(".arch-restore-proj").forEach((btn) =>
      btn.addEventListener("click", async () => {
        try {
          await apiFetch(`/api/projects/${btn.dataset.pid}/restore`, { method: "POST" });
          showToast("项目已恢复至活跃面板", "success");
          await helpers.refreshAll();
        } catch (err) {
          showToast(err.message, "error");
        }
      })
    );
    container.querySelectorAll(".arch-del-proj").forEach((btn) =>
      btn.addEventListener("click", () => {
        const proj = archProjects.find((p) => p.id === Number(btn.dataset.pid));
        if (proj) openDeleteProjectModal(proj, helpers.refreshAll);
      })
    );
    container.querySelectorAll(".arch-restore-task").forEach((btn) =>
      btn.addEventListener("click", async () => {
        try {
          await apiFetch(`/api/tasks/${btn.dataset.tid}/restore`, { method: "POST" });
          showToast("任务已恢复", "success");
          await helpers.refreshAll();
        } catch (err) {
          showToast(err.message, "error");
        }
      })
    );
  } catch (err) {
    container.innerHTML = `<div class="alert alert-danger">加载归档箱失败：${escapeHtml(err.message)}</div>`;
  }
}

// =========================================================================
// 9. ADMIN PANEL (Users & RBAC Permissions, Extensible Custom Fields, Gate Settings)
// =========================================================================
let activeAdminTab = "users";

const ALL_PERMS = [
  ["project.view", "查看项目"],
  ["project.create", "新建项目(建NAS目录)"],
  ["project.edit", "编辑项目"],
  ["project.archive", "归档/恢复项目"],
  ["project.delete", "永久删除项目(删NAS目录)"],
  ["task.create", "新建任务"],
  ["task.edit_all", "编辑全部任务"],
  ["task.edit_line", "编辑本线别任务"],
  ["task.edit_own", "编辑自己负责的任务"],
  ["task.archive", "归档任务"],
  ["task.delete", "删除子任务"],
  ["log.edit", "编辑项目周记录"],
  ["file.upload", "上传照片/文档"],
  ["file.delete", "删除NAS附件"],
  ["dict.manage", "管理工序字典"],
  ["fields.manage", "管理表格扩展字段"],
  ["users.manage", "管理用户与权限"],
  ["settings.manage", "管理卡点与系统配置"],
  ["gate.override", "特批跳过卡点"],
];

export async function renderAdminView(container, helpers) {
  const canUsers = hasPerm("users.manage");
  const canFields = hasPerm("fields.manage");
  const canSettings = hasPerm("settings.manage");

  container.innerHTML = `
    <div class="tabs">
      <button class="tab-btn ${activeAdminTab === "users" ? "active" : ""}" data-tab="users">👥 局域网成员与权限分配</button>
      <button class="tab-btn ${activeAdminTab === "fields" ? "active" : ""}" data-tab="fields">🧩 数据表扩展字段管理</button>
      <button class="tab-btn ${activeAdminTab === "settings" ? "active" : ""}" data-tab="settings">🛡️ 工序卡点与 NAS 路径配置</button>
    </div>
    <div id="admin-tab-body"></div>
  `;

  container.querySelectorAll(".tab-btn").forEach((btn) =>
    btn.addEventListener("click", () => {
      activeAdminTab = btn.dataset.tab;
      renderAdminView(container, helpers);
    })
  );

  const body = container.querySelector("#admin-tab-body");

  if (activeAdminTab === "users") {
    const res = await apiFetch("/api/users");
    const users = res.users || [];
    const roleLabels = { admin: "系统管理员", coordinator: "项目统筹", line_lead: "线别负责人", member: "普通成员", viewer: "只读访客" };

    body.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">👥 多人协作账号与细粒度权限（共 ${users.length} 人）</h3>
          ${canUsers ? `<button id="adm-add-user" class="btn btn-primary btn-sm">+ 新增成员账号</button>` : ""}
        </div>
        <div class="table-wrap" style="border:none;">
          <table class="data-table">
            <thead>
              <tr>
                <th>登录账号</th>
                <th>姓名</th>
                <th>角色</th>
                <th>归属线别</th>
                <th>岗位说明</th>
                <th>状态</th>
                <th>已授予权限数</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              ${users
                .map(
                  (u) => `
                <tr>
                  <td><code>${escapeHtml(u.username)}</code></td>
                  <td><strong>${escapeHtml(u.display_name)}</strong></td>
                  <td><span class="badge badge-blue">${escapeHtml(roleLabels[u.role] || u.role)}</span></td>
                  <td>${escapeHtml(u.line_code || "—")}</td>
                  <td>${escapeHtml(u.title || "—")}</td>
                  <td>${u.is_active ? `<span class="badge badge-green">启用</span>` : `<span class="badge badge-danger">禁用</span>`}</td>
                  <td>${u.role === "admin" ? "全部权限" : `${(u.permissions || []).length} 项`}</td>
                  <td>
                    ${canUsers ? `<button class="btn btn-xs adm-edit-user" data-uid="${u.id}">编辑权限/密码</button>` : "—"}
                  </td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;

    const openUserModal = (existing = null) => {
      const rolePerms = state.meta?.role_permissions || {};
      const currentPerms = new Set(existing ? existing.permissions : rolePerms.member || []);
      const dlg = openModal(`
        <div class="modal-header">
          <h3>${existing ? `编辑成员：${escapeHtml(existing.display_name)}` : "新增局域网成员"}</h3>
          <button class="btn btn-ghost btn-sm" data-close-modal>&times;</button>
        </div>
        <form id="adm-user-form" class="modal-body">
          <div class="form-row">
            <div class="form-group">
              <label>登录账号 *</label>
              <input type="text" name="username" value="${escapeHtml(existing?.username || "")}" ${existing ? "disabled" : "required"} placeholder="英文拼音，如 zhangsan" />
            </div>
            <div class="form-group">
              <label>显示姓名 *</label>
              <input type="text" name="display_name" value="${escapeHtml(existing?.display_name || "")}" required />
            </div>
          </div>
          <div class="form-row-3">
            <div class="form-group">
              <label>角色模板</label>
              <select name="role" id="usr-role-sel">
                <option value="admin" ${existing?.role === "admin" ? "selected" : ""}>系统管理员</option>
                <option value="coordinator" ${existing?.role === "coordinator" ? "selected" : ""}>项目统筹</option>
                <option value="line_lead" ${existing?.role === "line_lead" ? "selected" : ""}>线别负责人</option>
                <option value="member" ${!existing || existing?.role === "member" ? "selected" : ""}>普通成员</option>
                <option value="viewer" ${existing?.role === "viewer" ? "selected" : ""}>只读访客</option>
              </select>
            </div>
            <div class="form-group">
              <label>负责线别码</label>
              <input type="text" name="line_code" value="${escapeHtml(existing?.line_code || "")}" placeholder="M/O/A/D/Q/P/R/X" />
            </div>
            <div class="form-group">
              <label>${existing ? "重置密码（留空不改）" : "初始密码"}</label>
              <input type="text" name="password" value="${existing ? "" : "123456"}" placeholder="${existing ? "留空保持原密码" : "123456"}" />
            </div>
          </div>
          <div class="form-row">
            <div class="form-group">
              <label>岗位说明</label>
              <input type="text" name="title" value="${escapeHtml(existing?.title || "")}" />
            </div>
            ${
              existing
                ? `<div class="form-group"><label>账号状态</label><select name="is_active"><option value="1" ${existing.is_active ? "selected" : ""}>正常启用</option><option value="0" ${!existing.is_active ? "selected" : ""}>禁用</option></select></div>`
                : ""
            }
          </div>
          <div class="form-group">
            <label>细粒度权限勾选（切换角色模板会自动联动默认权限，也可自由微调）</label>
            <div class="perm-grid" id="usr-perm-grid">
              ${ALL_PERMS.map(
                ([code, lbl]) => `
                <label class="perm-item">
                  <input type="checkbox" name="perm" value="${code}" ${currentPerms.has(code) ? "checked" : ""} />
                  <span>${lbl}</span>
                </label>`
              ).join("")}
            </div>
          </div>
        </form>
        <div class="modal-footer">
          <button class="btn" data-close-modal>取消</button>
          <button class="btn btn-primary" id="usr-save-btn">保存</button>
        </div>
      `, "700px");

      dlg.querySelector("#usr-role-sel").addEventListener("change", (e) => {
        const defs = new Set(rolePerms[e.target.value] || []);
        dlg.querySelectorAll('#usr-perm-grid input[name="perm"]').forEach((c) => {
          c.checked = defs.has(c.value);
        });
      });

      dlg.querySelector("#usr-save-btn").addEventListener("click", async () => {
        const form = dlg.querySelector("#adm-user-form");
        if (!form.reportValidity()) return;
        const fd = new FormData(form);
        const perms = Array.from(dlg.querySelectorAll('#usr-perm-grid input[name="perm"]:checked')).map((c) => c.value);
        try {
          if (existing) {
            await apiFetch(`/api/users/${existing.id}`, {
              method: "PATCH",
              body: {
                display_name: fd.get("display_name"),
                role: fd.get("role"),
                line_code: fd.get("line_code"),
                title: fd.get("title"),
                password: fd.get("password") || null,
                is_active: fd.get("is_active") === "1",
                permissions: perms,
              },
            });
          } else {
            await apiFetch("/api/users", {
              method: "POST",
              body: {
                username: fd.get("username"),
                display_name: fd.get("display_name"),
                role: fd.get("role"),
                line_code: fd.get("line_code"),
                title: fd.get("title"),
                password: fd.get("password") || "123456",
                permissions: perms,
              },
            });
          }
          closeModal();
          showToast("成员与权限已保存", "success");
          await helpers.refreshAll();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    };

    body.querySelector("#adm-add-user")?.addEventListener("click", () => openUserModal(null));
    body.querySelectorAll(".adm-edit-user").forEach((btn) =>
      btn.addEventListener("click", () => {
        const u = users.find((x) => x.id === Number(btn.dataset.uid));
        if (u) openUserModal(u);
      })
    );
  } else if (activeAdminTab === "fields") {
    const fields = state.meta?.custom_fields || [];
    body.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">🧩 多维表格扩展字段（自定义列）</h3>
          ${canFields ? `<button id="adm-add-field" class="btn btn-primary btn-sm">+ 新增扩展列</button>` : ""}
        </div>
        <div class="card-body">
          <div class="alert alert-info" style="font-size:12.5px;">
            除《工序固化规范 v1.0》内置的 24 个标准字段外，您可以在此随时扩展新列（如「外协厂家」「验收单号」「成本预算」「客户联系人」等），新增后将自动出现在多维任务表、任务详情抽屉和 Excel 导出中。
          </div>
          ${
            fields.length === 0
              ? `<div class="help-text">当前尚未添加自定义扩展字段，点击右上角「+ 新增扩展列」即可添加。</div>`
              : `<table class="data-table">
                  <thead><tr><th>字段名</th><th>字段键</th><th>类型</th><th>选项</th><th>表格显示</th><th>操作</th></tr></thead>
                  <tbody>
                    ${fields
                      .map(
                        (f) => `
                      <tr>
                        <td><strong>${escapeHtml(f.label)}</strong></td>
                        <td><code>${escapeHtml(f.field_key)}</code></td>
                        <td><span class="badge badge-gray">${escapeHtml(f.field_type)}</span></td>
                        <td>${escapeHtml((f.options || []).join(" / ") || "—")}</td>
                        <td>${f.show_in_table ? "显示" : "隐藏"}</td>
                        <td>${canFields ? `<button class="btn btn-xs btn-outline-danger adm-del-field" data-fid="${f.id}">删除</button>` : "—"}</td>
                      </tr>`
                      )
                      .join("")}
                  </tbody>
                </table>`
          }
        </div>
      </div>
    `;

    body.querySelector("#adm-add-field")?.addEventListener("click", () => {
      const dlg = openModal(`
        <div class="modal-header">
          <h3>🧩 新增数据表扩展字段</h3>
          <button class="btn btn-ghost btn-sm" data-close-modal>&times;</button>
        </div>
        <form id="cf-form" class="modal-body">
          <div class="form-row">
            <div class="form-group"><label>列显示名称 *</label><input type="text" name="label" placeholder="如 外协厂家 / 验收单号" required /></div>
            <div class="form-group">
              <label>字段类型</label>
              <select name="field_type">
                <option value="text">文本</option>
                <option value="number">数字</option>
                <option value="date">日期</option>
                <option value="select">单选下拉</option>
                <option value="checkbox">勾选框</option>
                <option value="url">链接/路径</option>
              </select>
            </div>
          </div>
          <div class="form-group">
            <label>单选下拉选项（英文逗号分隔，仅「单选下拉」类型需要）</label>
            <input type="text" name="options" placeholder="如 厂家A,厂家B,自加工" />
          </div>
          <label><input type="checkbox" name="show_in_table" checked /> 默认在多维任务表中显示此列</label>
        </form>
        <div class="modal-footer">
          <button class="btn" data-close-modal>取消</button>
          <button class="btn btn-primary" id="cf-save-btn">创建扩展字段</button>
        </div>
      `, "500px");

      dlg.querySelector("#cf-save-btn").addEventListener("click", async () => {
        const form = dlg.querySelector("#cf-form");
        if (!form.reportValidity()) return;
        const fd = new FormData(form);
        const opts = String(fd.get("options") || "").split(/[,，]/).map((x) => x.trim()).filter(Boolean);
        try {
          await apiFetch("/api/custom-fields", {
            method: "POST",
            body: {
              entity_type: "task",
              label: fd.get("label"),
              field_type: fd.get("field_type"),
              options: opts,
              show_in_table: fd.get("show_in_table") === "on",
            },
          });
          closeModal();
          showToast("扩展字段已创建", "success");
          await helpers.refreshAll();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    body.querySelectorAll(".adm-del-field").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (!window.confirm("确认删除该扩展字段吗？")) return;
        await apiFetch(`/api/custom-fields/${btn.dataset.fid}`, { method: "DELETE" });
        showToast("已删除扩展字段", "success");
        await helpers.refreshAll();
      })
    );
  } else {
    const s = state.meta?.settings || {};
    let followersStr = "";
    try {
      followersStr = JSON.parse(s.fixed_followers_json || "[]").join("、");
    } catch {
      followersStr = "";
    }
    const modeOpts = (cur) => `
      <option value="strict" ${cur === "strict" ? "selected" : ""}>强制拦截（不满足不允许流转）</option>
      <option value="warn" ${cur === "warn" ? "selected" : ""}>预警提示（试运行推荐，弹窗提醒）</option>
      <option value="off" ${cur === "off" ? "selected" : ""}>关闭</option>
    `;

    body.innerHTML = `
      <div class="card">
        <div class="card-header"><h3 class="card-title">🛡️ 工序卡点规则（§8）与 NAS 路径配置</h3></div>
        <form id="settings-form" class="card-body">
          <div class="form-row">
            <div class="form-group">
              <label>卡点 1：投产图纸卡点（M06/O05/A05 需前置 D02 完成且含图纸路径）</label>
              <select name="gate_1_drawing_mode" ${canSettings ? "" : "disabled"}>${modeOpts(s.gate_1_drawing_mode)}</select>
            </div>
            <div class="form-group">
              <label>卡点 2：工艺评审卡点（S2 核价需前置 R01 工艺评审完成）</label>
              <select name="gate_2_review_mode" ${canSettings ? "" : "disabled"}>${modeOpts(s.gate_2_review_mode)}</select>
            </div>
          </div>
          <div class="form-row">
            <div class="form-group">
              <label>卡点 3：交付时间卡点（创建 S4 加工任务需根任务有权威交付时间）</label>
              <select name="gate_3_delivery_mode" ${canSettings ? "" : "disabled"}>${modeOpts(s.gate_3_delivery_mode)}</select>
            </div>
            <div class="form-group">
              <label>卡点 4：状态一致性卡点（置为暂停/停止/返修中时备注必填原因）</label>
              <select name="gate_4_status_mode" ${canSettings ? "" : "disabled"}>${modeOpts(s.gate_4_status_mode)}</select>
            </div>
          </div>
          <div class="form-group">
            <label>现有 NAS 图纸服务器根路径（用于自动拼接项目图纸路径与 Markdown 快捷插入）</label>
            <input type="text" name="nas_drawing_root" value="${escapeHtml(s.nas_drawing_root || "")}" ${canSettings ? "" : "disabled"} />
          </div>
          <div class="form-group">
            <label>根任务固定关注人名单（顿号或逗号分隔，按 §7 自动生效）</label>
            <input type="text" name="fixed_followers" value="${escapeHtml(followersStr)}" ${canSettings ? "" : "disabled"} />
          </div>
          ${canSettings ? `<button type="submit" class="btn btn-primary">保存系统配置</button>` : `<div class="help-text">仅管理员可修改系统配置</div>`}
        </form>
      </div>
    `;

    body.querySelector("#settings-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const followersArr = String(fd.get("fixed_followers") || "")
        .split(/[、,，\s]+/)
        .map((x) => x.trim())
        .filter(Boolean);
      try {
        await apiFetch("/api/settings", {
          method: "PATCH",
          body: {
            settings: {
              gate_1_drawing_mode: fd.get("gate_1_drawing_mode"),
              gate_2_review_mode: fd.get("gate_2_review_mode"),
              gate_3_delivery_mode: fd.get("gate_3_delivery_mode"),
              gate_4_status_mode: fd.get("gate_4_status_mode"),
              nas_drawing_root: fd.get("nas_drawing_root"),
              fixed_followers_json: JSON.stringify(followersArr),
            },
          },
        });
        showToast("系统配置已保存", "success");
        await helpers.refreshAll();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  }
}
