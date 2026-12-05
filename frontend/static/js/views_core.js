// Core Workspace Views: Dashboard, Extensible Data Table, Kanban, Calendar, Gantt Chart

import {
  apiFetch,
  canEditTask,
  escapeHtml,
  hasPerm,
  lineColor,
  priorityBadgeClass,
  showToast,
  stageColor,
  state,
  statusBadgeClass,
} from "./api.js";
import {
  openArchiveProjectModal,
  openArchiveTaskModal,
  openCreateProjectModal,
  openCreateTaskModal,
  openDeleteProjectModal,
  openImportExcelModal,
  openTaskDrawer,
  performTaskPatchWithGateHandling,
} from "./modals.js";

function getFilteredTasks() {
  const f = state.filters;
  const pid = state.selectedProjectId ? Number(state.selectedProjectId) : null;
  const q = (f.q || "").trim().toLowerCase();

  return (state.tasks || []).filter((t) => {
    if (pid && t.project_id !== pid) return false;
    if (f.line_code && t.line_code !== f.line_code) return false;
    if (f.stage_code && t.stage_code !== f.stage_code) return false;
    if (f.status && t.status !== f.status) return false;
    if (f.owner_name && t.owner_name !== f.owner_name) return false;
    if (f.priority && t.priority !== f.priority) return false;
    if (q) {
      const hay = [
        t.title, t.process_code, t.process_name, t.owner_name,
        t.project_code, t.project_name, t.contract_no, t.drawing_no, t.remarks,
      ].join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderFilterBar(extraRightHtml = "") {
  const lines = state.meta?.lines || [];
  const stages = state.meta?.stages || [];
  const statuses = state.meta?.statuses || [];
  const priorities = state.meta?.priorities || [];
  const users = state.meta?.users || [];
  const f = state.filters;

  return `
    <div class="toolbar">
      <input type="text" id="filter-q" class="input-control" placeholder="搜索项目号 / 标题 / 合同号 / 图纸号..." value="${escapeHtml(f.q)}" style="min-width:210px;" />
      <select id="filter-line" class="select-control">
        <option value="">全部线别</option>
        ${lines.map((l) => `<option value="${l.code}" ${f.line_code === l.code ? "selected" : ""}>${l.code} · ${l.name}</option>`).join("")}
      </select>
      <select id="filter-stage" class="select-control">
        <option value="">全部阶段</option>
        ${stages.map((s) => `<option value="${s.code}" ${f.stage_code === s.code ? "selected" : ""}>${s.code} · ${s.name}</option>`).join("")}
      </select>
      <select id="filter-status" class="select-control">
        <option value="">全部状态</option>
        ${statuses.map((st) => `<option value="${st}" ${f.status === st ? "selected" : ""}>${st}</option>`).join("")}
      </select>
      <select id="filter-owner" class="select-control">
        <option value="">全部负责人</option>
        ${users.map((u) => `<option value="${escapeHtml(u.display_name)}" ${f.owner_name === u.display_name ? "selected" : ""}>${escapeHtml(u.display_name)}</option>`).join("")}
      </select>
      <select id="filter-priority" class="select-control">
        <option value="">全部优先级</option>
        ${priorities.map((p) => `<option value="${p}" ${f.priority === p ? "selected" : ""}>${p}</option>`).join("")}
      </select>
      <button id="btn-reset-filters" class="btn btn-sm">重置</button>
      <div class="toolbar-spacer"></div>
      ${extraRightHtml}
    </div>
  `;
}

function bindFilterBar(container, rerenderFn) {
  const bind = (id, key, evt = "change") => {
    const el = container.querySelector(`#${id}`);
    if (!el) return;
    el.addEventListener(evt, (e) => {
      state.filters[key] = e.target.value;
      rerenderFn();
    });
  };
  bind("filter-q", "q", "input");
  bind("filter-line", "line_code");
  bind("filter-stage", "stage_code");
  bind("filter-status", "status");
  bind("filter-owner", "owner_name");
  bind("filter-priority", "priority");
  const resetBtn = container.querySelector("#btn-reset-filters");
  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      state.filters = { line_code: "", stage_code: "", status: "", owner_name: "", priority: "", q: "" };
      rerenderFn();
    });
  }
}

// =========================================================================
// 1. DASHBOARD VIEW
// =========================================================================
export async function renderDashboardView(container, helpers) {
  container.innerHTML = `<div class="empty-state">加载总览数据中...</div>`;
  try {
    const data = await apiFetch("/api/dashboard");
    const s = data.summary;
    const projects = state.projects || [];

    const lineCardsHtml = (state.meta?.lines || [])
      .map((line) => {
        const lc = data.line_counts[line.code] || { total: 0, done: 0, active: 0 };
        const pct = lc.total > 0 ? Math.round((lc.done / lc.total) * 100) : 0;
        return `
          <div style="margin-bottom:10px;">
            <div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:3px;">
              <span><strong style="color:${lineColor(line.code)}">${line.code}</strong> ${line.name}（${line.lead}）</span>
              <span>待完成 <strong>${lc.active}</strong> / 总 ${lc.total}（${pct}%）</span>
            </div>
            <div class="progress-bar-wrap" style="margin:0;">
              <div class="progress-bar-fill" style="width:${pct}%;background:${lineColor(line.code)};"></div>
            </div>
          </div>
        `;
      })
      .join("");

    container.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">活跃项目数</div>
          <div class="kpi-value">${s.active_projects}</div>
          <div class="kpi-sub">已归档项目：${s.archived_projects}（文件留存NAS）</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">本周 Markdown 周记录（${data.current_week}）</div>
          <div class="kpi-value" style="color:${s.weekly_pending_projects > 0 ? "var(--warn)" : "var(--success)"}">
            ${s.weekly_updated_projects} / ${s.active_projects}
          </div>
          <div class="kpi-sub">${s.weekly_pending_projects > 0 ? `有 ${s.weekly_pending_projects} 个项目本周待更新` : "全部活跃项目本周已更新"}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">进行中 / 全部工序任务</div>
          <div class="kpi-value">${s.active_tasks - s.done_tasks} <span style="font-size:15px;color:var(--text-muted)">/ ${s.active_tasks}</span></div>
          <div class="kpi-sub">已完成 / 已发货：${s.done_tasks} 条</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">已逾期工序任务</div>
          <div class="kpi-value" style="color:${s.overdue_tasks > 0 ? "var(--danger)" : "var(--success)"}">${s.overdue_tasks}</div>
          <div class="kpi-sub">按「截止时间」实时统计</div>
        </div>
      </div>

      <!-- 活跃项目卡片列表 -->
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">📁 活跃项目列表（每项目独立 NAS 文件夹）</h3>
          <div style="display:flex;gap:8px;">
            ${hasPerm("project.create") ? `<button id="dash-new-project" class="btn btn-primary btn-sm">+ 新建项目</button>` : ""}
          </div>
        </div>
        <div class="card-body">
          ${
            projects.length === 0
              ? `<div class="empty-state">暂无活跃项目，点击右上角「+ 新建项目」按工序模板一键创建（将自动在 NAS 创建项目目录与 <code>项目记录.md</code>）。</div>`
              : `<div class="project-card-grid">
                  ${projects
                    .map((p) => {
                      const pct = p.stats.total > 0 ? Math.round((p.stats.done / p.stats.total) * 100) : 0;
                      return `
                        <div class="project-card">
                          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                            <div>
                              <span class="badge badge-blue">${escapeHtml(p.project_code)}</span>
                              <span class="badge badge-gray">模板 ${escapeHtml(p.template_type)}</span>
                              ${
                                p.is_updated_this_week
                                  ? `<span class="badge badge-green">本周已更新</span>`
                                  : `<span class="badge badge-warn">本周待更新</span>`
                              }
                            </div>
                            <span class="badge ${priorityBadgeClass(p.priority)}">${escapeHtml(p.priority)}</span>
                          </div>
                          <div style="font-size:15px;font-weight:700;margin:8px 0 4px;">
                            ${escapeHtml(p.name)}
                            ${p.client_short ? `<span style="font-weight:400;color:var(--text-muted);font-size:12.5px;">（${escapeHtml(p.client_short)}）</span>` : ""}
                          </div>
                          <div style="font-size:12px;color:var(--text-muted);margin-bottom:6px;">
                            统筹：${escapeHtml(p.manager_name)} · 合同交付：${escapeHtml(p.contract_delivery_date || p.dept_finish_date || "未填")}
                          </div>
                          <div style="font-size:11.5px;color:#475569;font-family:var(--font-mono);background:#f8fafc;padding:4px 7px;border-radius:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(p.nas_folder_path)}">
                            📂 ${escapeHtml(p.nas_folder_path)}
                          </div>
                          <div class="progress-bar-wrap"><div class="progress-bar-fill" style="width:${pct}%"></div></div>
                          <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--text-muted);margin-bottom:10px;">
                            <span>工序进度：${p.stats.done}/${p.stats.total}（${pct}%）</span>
                            ${p.stats.overdue > 0 ? `<span style="color:var(--danger);font-weight:600;">逾期 ${p.stats.overdue}</span>` : ""}
                          </div>
                          <div style="display:flex;flex-wrap:wrap;gap:6px;">
                            <button class="btn btn-sm btn-open-proj-table" data-pid="${p.id}">任务表</button>
                            <button class="btn btn-sm btn-open-proj-gantt" data-pid="${p.id}">甘特图</button>
                            <button class="btn btn-sm btn-primary btn-open-proj-md" data-pid="${p.id}">📝 周记录</button>
                            ${hasPerm("project.archive") ? `<button class="btn btn-sm btn-archive-proj" data-pid="${p.id}">归档</button>` : ""}
                            ${hasPerm("project.delete") ? `<button class="btn btn-sm btn-outline-danger btn-del-proj" data-pid="${p.id}">删除</button>` : ""}
                          </div>
                        </div>
                      `;
                    })
                    .join("")}
                </div>`
          }
        </div>
      </div>

      <div class="dash-grid">
        <!-- 本周待更新周记录 -->
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">📝 本周待更新周记录（${data.current_week}）</h3>
            <span class="badge ${data.weekly_pending.length > 0 ? "badge-warn" : "badge-green"}">${data.weekly_pending.length} 项</span>
          </div>
          <div class="card-body">
            ${
              data.weekly_pending.length === 0
                ? `<div class="alert alert-success" style="margin:0;">太棒了！所有活跃项目本周均已更新 Markdown 记录。</div>`
                : data.weekly_pending
                    .map(
                      (p) => `
                  <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border);">
                    <div>
                      <strong>${escapeHtml(p.project_code)} ${escapeHtml(p.name)}</strong>
                      <div style="font-size:12px;color:var(--text-muted);">统筹：${escapeHtml(p.manager_name)} · 上次更新：${escapeHtml(p.last_log_week)}</div>
                    </div>
                    <button class="btn btn-sm btn-primary btn-open-proj-md" data-pid="${p.id}">去写本周记录</button>
                  </div>`
                    )
                    .join("")
            }
          </div>
        </div>

        <!-- 各线别负载 -->
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">🏭 8 大线别工序负载</h3>
          </div>
          <div class="card-body">${lineCardsHtml}</div>
        </div>

        <!-- 我的待办任务 -->
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">👤 我负责的待办任务（${escapeHtml(state.user.display_name)}）</h3>
            <span class="badge badge-blue">${data.my_tasks.length} 条</span>
          </div>
          <div class="card-body">
            ${
              data.my_tasks.length === 0
                ? `<div class="help-text">当前没有指派给您的未完成任务。</div>`
                : data.my_tasks
                    .map(
                      (t) => `
                  <div style="display:flex;justify-content:space-between;align-items:center;padding:7px 0;border-bottom:1px solid var(--border);gap:8px;">
                    <div style="min-width:0;">
                      <span class="cell-title-link btn-open-task" data-tid="${t.id}">
                        <span class="badge badge-gray">${escapeHtml(t.process_code || "任务")}</span>
                        ${escapeHtml(t.title)}
                      </span>
                      <div style="font-size:11.5px;color:var(--text-muted);">${escapeHtml(t.project_code)} · 截止：${escapeHtml(t.due_date || "未设")}</div>
                    </div>
                    <span class="badge ${statusBadgeClass(t.status)}">${escapeHtml(t.status)}</span>
                  </div>`
                    )
                    .join("")
            }
          </div>
        </div>

        <!-- 最近动态 & 逾期预警 -->
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">🔔 最近协作动态</h3>
          </div>
          <div class="card-body" style="max-height:290px;overflow-y:auto;">
            ${
              data.activities.length === 0
                ? `<div class="help-text">暂无活动记录</div>`
                : data.activities
                    .map(
                      (a) => `
                  <div style="padding:6px 0;border-bottom:1px solid var(--border);font-size:12.5px;">
                    <strong>${escapeHtml(a.actor_name)}</strong> ${escapeHtml(a.detail)}
                    <div style="font-size:11px;color:var(--text-light);">${escapeHtml(a.created_at)}</div>
                  </div>`
                    )
                    .join("")
            }
          </div>
        </div>
      </div>
    `;

    container.querySelector("#dash-new-project")?.addEventListener("click", () => openCreateProjectModal(helpers.refreshAll));
    container.querySelectorAll(".btn-open-proj-table").forEach((btn) =>
      btn.addEventListener("click", () => {
        helpers.selectProject(btn.dataset.pid);
        helpers.switchView("table");
      })
    );
    container.querySelectorAll(".btn-open-proj-gantt").forEach((btn) =>
      btn.addEventListener("click", () => {
        helpers.selectProject(btn.dataset.pid);
        helpers.switchView("gantt");
      })
    );
    container.querySelectorAll(".btn-open-proj-md").forEach((btn) =>
      btn.addEventListener("click", () => {
        state.recordsProjectId = Number(btn.dataset.pid);
        helpers.switchView("records");
      })
    );
    container.querySelectorAll(".btn-archive-proj").forEach((btn) =>
      btn.addEventListener("click", () => {
        const proj = state.projects.find((p) => p.id === Number(btn.dataset.pid));
        if (proj) openArchiveProjectModal(proj, helpers.refreshAll);
      })
    );
    container.querySelectorAll(".btn-del-proj").forEach((btn) =>
      btn.addEventListener("click", () => {
        const proj = state.projects.find((p) => p.id === Number(btn.dataset.pid));
        if (proj) openDeleteProjectModal(proj, helpers.refreshAll);
      })
    );
    container.querySelectorAll(".btn-open-task").forEach((el) =>
      el.addEventListener("click", () => openTaskDrawer(Number(el.dataset.tid), helpers.refreshAll))
    );
  } catch (err) {
    container.innerHTML = `<div class="alert alert-danger">加载仪表盘失败：${escapeHtml(err.message)}</div>`;
  }
}

// =========================================================================
// 2. EXTENSIBLE MULTI-DIMENSIONAL TABLE VIEW
// =========================================================================
export function renderTableView(container, helpers) {
  const tasks = getFilteredTasks();
  const taskCustomFields = (state.meta?.custom_fields || []).filter(
    (cf) => cf.entity_type === "task" && cf.show_in_table
  );
  const statuses = state.meta?.statuses || [];
  const priorities = state.meta?.priorities || [];

  const optionalCols = [
    { key: "project_code", label: "所属项目" },
    { key: "process_code", label: "工序" },
    { key: "stage_code", label: "阶段" },
    { key: "owner_name", label: "负责人" },
    { key: "status", label: "任务状态" },
    { key: "priority", label: "优先级" },
    { key: "contract_delivery_date", label: "合同交付时间" },
    { key: "dept_finish_date", label: "部门报完成时间" },
    { key: "due_date", label: "截止时间" },
    { key: "delivery_qty", label: "交付数量" },
    { key: "contract_no", label: "合同编号" },
    { key: "drawing_no", label: "图纸编号" },
    { key: "followers", label: "关注人" },
  ];
  const isColShown = (k) => !state.hiddenColumns.has(k);

  const extraButtons = `
    <button id="btn-col-toggle" class="btn btn-sm">列显示设置</button>
    ${hasPerm("task.create") ? `<button id="btn-import-xlsx" class="btn btn-sm">📥 导入 Excel</button>` : ""}
    <button id="btn-export-xlsx" class="btn btn-sm">📤 导出 Excel</button>
  `;

  container.innerHTML = `
    ${renderFilterBar(extraButtons)}
    <div id="col-picker-panel" class="card hidden" style="padding:10px 14px;margin-bottom:12px;">
      <div style="font-size:12.5px;font-weight:700;margin-bottom:6px;">勾选需要在多维表格中显示的列（扩展字段可在「权限/扩展字段」中自由新增）：</div>
      <div style="display:flex;flex-wrap:wrap;gap:12px;">
        ${optionalCols
          .map(
            (c) => `<label style="display:inline-flex;align-items:center;gap:4px;font-size:12.5px;cursor:pointer;">
            <input type="checkbox" class="col-toggle-chk" data-col="${c.key}" ${isColShown(c.key) ? "checked" : ""} /> ${c.label}
          </label>`
          )
          .join("")}
      </div>
    </div>

    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th style="min-width:240px;">任务标题（层级）</th>
            ${isColShown("project_code") ? "<th>所属项目</th>" : ""}
            ${isColShown("process_code") ? "<th>工序 / 线别</th>" : ""}
            ${isColShown("stage_code") ? "<th>阶段</th>" : ""}
            ${isColShown("owner_name") ? "<th>负责人</th>" : ""}
            ${isColShown("status") ? "<th>任务状态</th>" : ""}
            ${isColShown("priority") ? "<th>优先级</th>" : ""}
            ${isColShown("contract_delivery_date") ? "<th>合同交付时间</th>" : ""}
            ${isColShown("dept_finish_date") ? "<th>部门完成时间</th>" : ""}
            ${isColShown("due_date") ? "<th>截止时间</th>" : ""}
            ${isColShown("delivery_qty") ? "<th>交付数量</th>" : ""}
            ${isColShown("contract_no") ? "<th>合同编号</th>" : ""}
            ${isColShown("drawing_no") ? "<th>图纸编号</th>" : ""}
            ${isColShown("followers") ? "<th>关注人</th>" : ""}
            ${taskCustomFields.map((cf) => `<th>${escapeHtml(cf.label)}</th>`).join("")}
            <th style="min-width:110px;">操作</th>
          </tr>
        </thead>
        <tbody>
          ${
            tasks.length === 0
              ? `<tr><td colspan="20" class="empty-state">暂无符合条件的活跃任务</td></tr>`
              : tasks
                  .map((t) => {
                    const editable = canEditTask(t);
                    const rowCls = t.is_root ? "row-root" : t.is_exception ? "row-exception" : "";
                    const customTds = taskCustomFields
                      .map((cf) => {
                        let val = t.custom_values?.[cf.field_key] ?? "";
                        if (cf.field_type === "checkbox") val = val ? "✅" : "—";
                        return `<td>${escapeHtml(val)}</td>`;
                      })
                      .join("");

                    return `
                      <tr class="${rowCls}" data-tid="${t.id}">
                        <td>
                          ${t.is_root ? `<strong>📌 </strong>` : `<span class="tree-indent">└─</span>`}
                          <span class="cell-title-link btn-open-task" data-tid="${t.id}">${escapeHtml(t.title)}</span>
                          ${t.drawing_server_path ? `<span title="已关联图纸路径">📐</span>` : ""}
                        </td>
                        ${isColShown("project_code") ? `<td><span class="badge badge-blue">${escapeHtml(t.project_code)}</span></td>` : ""}
                        ${
                          isColShown("process_code")
                            ? `<td>${
                                t.process_code
                                  ? `<span class="badge" style="background:${lineColor(t.line_code)}18;color:${lineColor(t.line_code)};">${escapeHtml(t.process_code)} ${escapeHtml(t.process_name)}</span>`
                                  : `<span class="badge badge-gray">根任务</span>`
                              }</td>`
                            : ""
                        }
                        ${isColShown("stage_code") ? `<td><span class="badge badge-gray">${escapeHtml(t.stage_code || "—")}</span></td>` : ""}
                        ${isColShown("owner_name") ? `<td>${escapeHtml(t.owner_name)}</td>` : ""}
                        ${
                          isColShown("status")
                            ? `<td>${
                                editable
                                  ? `<select class="inline-select inline-status" data-tid="${t.id}">
                                      ${statuses.map((st) => `<option value="${st}" ${t.status === st ? "selected" : ""}>${st}</option>`).join("")}
                                    </select>`
                                  : `<span class="badge ${statusBadgeClass(t.status)}">${escapeHtml(t.status)}</span>`
                              }</td>`
                            : ""
                        }
                        ${
                          isColShown("priority")
                            ? `<td>${
                                editable
                                  ? `<select class="inline-select inline-priority" data-tid="${t.id}">
                                      ${priorities.map((pr) => `<option value="${pr}" ${t.priority === pr ? "selected" : ""}>${pr}</option>`).join("")}
                                    </select>`
                                  : `<span class="badge ${priorityBadgeClass(t.priority)}">${escapeHtml(t.priority)}</span>`
                              }</td>`
                            : ""
                        }
                        ${isColShown("contract_delivery_date") ? `<td>${escapeHtml(t.contract_delivery_date || "—")}</td>` : ""}
                        ${isColShown("dept_finish_date") ? `<td>${escapeHtml(t.dept_finish_date || "—")}</td>` : ""}
                        ${
                          isColShown("due_date")
                            ? `<td>${
                                editable
                                  ? `<input type="date" class="inline-date inline-due" data-tid="${t.id}" value="${escapeHtml(t.due_date || "")}" />`
                                  : escapeHtml(t.due_date || "—")
                              }</td>`
                            : ""
                        }
                        ${isColShown("delivery_qty") ? `<td>${escapeHtml(t.delivery_qty || "—")}</td>` : ""}
                        ${isColShown("contract_no") ? `<td>${escapeHtml(t.contract_no || "—")}</td>` : ""}
                        ${isColShown("drawing_no") ? `<td>${escapeHtml(t.drawing_no || "—")}</td>` : ""}
                        ${isColShown("followers") ? `<td style="max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml((t.followers || []).join("、"))}">${escapeHtml((t.followers || []).join("、"))}</td>` : ""}
                        ${customTds}
                        <td>
                          <button class="btn btn-xs btn-open-task" data-tid="${t.id}">详情</button>
                          ${!t.is_root && hasPerm("task.archive") ? `<button class="btn btn-xs btn-archive-task" data-tid="${t.id}">归档</button>` : ""}
                        </td>
                      </tr>
                    `;
                  })
                  .join("")
          }
        </tbody>
      </table>
    </div>
  `;

  bindFilterBar(container, () => renderTableView(container, helpers));

  container.querySelector("#btn-col-toggle")?.addEventListener("click", () => {
    container.querySelector("#col-picker-panel")?.classList.toggle("hidden");
  });
  container.querySelectorAll(".col-toggle-chk").forEach((chk) => {
    chk.addEventListener("change", () => {
      if (chk.checked) state.hiddenColumns.delete(chk.dataset.col);
      else state.hiddenColumns.add(chk.dataset.col);
      renderTableView(container, helpers);
    });
  });

  container.querySelector("#btn-export-xlsx")?.addEventListener("click", () => {
    const pid = state.selectedProjectId ? `?project_id=${state.selectedProjectId}` : "";
    window.open(`/api/tasks/export-xlsx${pid}`, "_blank");
  });
  container.querySelector("#btn-import-xlsx")?.addEventListener("click", () => {
    openImportExcelModal(helpers.refreshAll);
  });

  container.querySelectorAll(".btn-open-task").forEach((el) =>
    el.addEventListener("click", () => openTaskDrawer(Number(el.dataset.tid), helpers.refreshAll))
  );
  container.querySelectorAll(".btn-archive-task").forEach((btn) =>
    btn.addEventListener("click", () => {
      const task = state.tasks.find((x) => x.id === Number(btn.dataset.tid));
      if (task) openArchiveTaskModal(task, helpers.refreshAll);
    })
  );

  // Inline edits
  container.querySelectorAll(".inline-status").forEach((sel) => {
    sel.addEventListener("change", async () => {
      const tid = Number(sel.dataset.tid);
      const newStatus = sel.value;
      let remarks;
      if (["暂停", "停止", "返修中"].includes(newStatus)) {
        const input = window.prompt(`状态变更为「${newStatus}」，请填写原因（卡点4要求）：`);
        if (input === null) {
          renderTableView(container, helpers);
          return;
        }
        remarks = input;
      }
      const payload = { status: newStatus };
      if (remarks !== undefined) payload.remarks = remarks;
      const ok = await performTaskPatchWithGateHandling(tid, payload, helpers.refreshAll);
      if (!ok) renderTableView(container, helpers);
    });
  });

  container.querySelectorAll(".inline-priority").forEach((sel) => {
    sel.addEventListener("change", async () => {
      await performTaskPatchWithGateHandling(Number(sel.dataset.tid), { priority: sel.value }, helpers.refreshAll);
    });
  });

  container.querySelectorAll(".inline-due").forEach((inp) => {
    inp.addEventListener("change", async () => {
      await performTaskPatchWithGateHandling(Number(inp.dataset.tid), { due_date: inp.value }, helpers.refreshAll);
    });
  });
}

// =========================================================================
// 3. KANBAN VIEW (Drag & Drop)
// =========================================================================
export function renderKanbanView(container, helpers) {
  const tasks = getFilteredTasks().filter((t) => !t.is_root);
  const groupBy = state.kanbanGroupBy;

  let columns = [];
  if (groupBy === "status") {
    columns = (state.meta?.statuses || []).map((st) => ({
      key: st,
      label: st,
      color: "#2563eb",
      items: tasks.filter((t) => t.status === st),
    }));
  } else if (groupBy === "stage") {
    columns = (state.meta?.stages || []).map((s) => ({
      key: s.code,
      label: `${s.code} · ${s.name}`,
      color: stageColor(s.code),
      items: tasks.filter((t) => t.stage_code === s.code),
    }));
  } else {
    columns = (state.meta?.lines || []).map((l) => ({
      key: l.code,
      label: `${l.code} · ${l.name}`,
      color: lineColor(l.code),
      items: tasks.filter((t) => t.line_code === l.code),
    }));
  }

  const groupSwitchHtml = `
    <span style="font-size:12.5px;color:var(--text-muted);">分组维度：</span>
    <select id="kanban-group-select" class="select-control">
      <option value="status" ${groupBy === "status" ? "selected" : ""}>按任务状态（支持拖拽改状态）</option>
      <option value="stage" ${groupBy === "stage" ? "selected" : ""}>按阶段 (S1~S6)</option>
      <option value="line" ${groupBy === "line" ? "selected" : ""}>按线别 (M/O/A/D/Q/P/R/X)</option>
    </select>
  `;

  container.innerHTML = `
    ${renderFilterBar(groupSwitchHtml)}
    <div class="kanban-board">
      ${columns
        .map(
          (col) => `
        <div class="kanban-col" data-col-key="${escapeHtml(col.key)}">
          <div class="kanban-col-header">
            <span>${escapeHtml(col.label)}</span>
            <span class="badge badge-gray">${col.items.length}</span>
          </div>
          <div class="kanban-col-cards">
            ${col.items
              .map((t) => {
                const draggable = groupBy === "status" && canEditTask(t);
                return `
                  <div class="kanban-card" draggable="${draggable}" data-tid="${t.id}" style="border-left-color:${lineColor(t.line_code)};">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
                      <span class="badge badge-blue" style="font-size:11px;">${escapeHtml(t.project_code)}</span>
                      <span class="badge ${priorityBadgeClass(t.priority)}" style="font-size:11px;">${escapeHtml(t.priority)}</span>
                    </div>
                    <div class="kanban-card-title">${escapeHtml(t.title)}</div>
                    <div class="kanban-card-meta">
                      ${t.process_code ? `<span class="badge badge-gray">${escapeHtml(t.process_code)}</span>` : ""}
                      <span>👤 ${escapeHtml(t.owner_name)}</span>
                      ${t.due_date ? `<span>⏰ ${escapeHtml(t.due_date)}</span>` : ""}
                      ${groupBy !== "status" ? `<span class="badge ${statusBadgeClass(t.status)}">${escapeHtml(t.status)}</span>` : ""}
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>
      `
        )
        .join("")}
    </div>
  `;

  bindFilterBar(container, () => renderKanbanView(container, helpers));

  container.querySelector("#kanban-group-select")?.addEventListener("change", (e) => {
    state.kanbanGroupBy = e.target.value;
    renderKanbanView(container, helpers);
  });

  container.querySelectorAll(".kanban-card").forEach((card) => {
    card.addEventListener("click", () => openTaskDrawer(Number(card.dataset.tid), helpers.refreshAll));
    if (groupBy === "status") {
      card.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("text/plain", card.dataset.tid);
        card.classList.add("dragging");
      });
      card.addEventListener("dragend", () => card.classList.remove("dragging"));
    }
  });

  if (groupBy === "status") {
    container.querySelectorAll(".kanban-col").forEach((col) => {
      col.addEventListener("dragover", (e) => {
        e.preventDefault();
        col.classList.add("drag-over");
      });
      col.addEventListener("dragleave", () => col.classList.remove("drag-over"));
      col.addEventListener("drop", async (e) => {
        e.preventDefault();
        col.classList.remove("drag-over");
        const tid = Number(e.dataTransfer.getData("text/plain"));
        const newStatus = col.dataset.colKey;
        const task = state.tasks.find((x) => x.id === tid);
        if (!task || task.status === newStatus) return;

        const payload = { status: newStatus };
        if (["暂停", "停止", "返修中"].includes(newStatus) && !task.remarks) {
          const reason = window.prompt(`拖入「${newStatus}」列需要填写原因（卡点4）：`);
          if (reason === null) return;
          payload.remarks = reason;
        }
        await performTaskPatchWithGateHandling(tid, payload, helpers.refreshAll);
      });
    });
  }
}

// =========================================================================
// 4. CALENDAR VIEW
// =========================================================================
export function renderCalendarView(container, helpers) {
  const tasks = getFilteredTasks().filter((t) => !t.is_root);
  const dateField = state.calendarDateField;
  const cur = state.calendarMonth;
  const year = cur.getFullYear();
  const month = cur.getMonth();
  const todayStr = new Date().toISOString().slice(0, 10);

  const firstDay = new Date(year, month, 1);
  const startWeekday = (firstDay.getDay() + 6) % 7; // Monday = 0
  const startDate = new Date(year, month, 1 - startWeekday);

  // Build 42-day grid (6 weeks)
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    cells.push({
      date: d,
      iso,
      isCurrentMonth: d.getMonth() === month,
      isToday: iso === todayStr,
      events: tasks.filter((t) => (t[dateField] || "").slice(0, 10) === iso),
    });
  }

  const controlsHtml = `
    <button id="cal-prev" class="btn btn-sm">◀ 上月</button>
    <strong style="min-width:110px;text-align:center;">${year} 年 ${month + 1} 月</strong>
    <button id="cal-today" class="btn btn-sm">今天</button>
    <button id="cal-next" class="btn btn-sm">下月 ▶</button>
    <select id="cal-date-field" class="select-control">
      <option value="due_date" ${dateField === "due_date" ? "selected" : ""}>按「截止时间」显示</option>
      <option value="contract_delivery_date" ${dateField === "contract_delivery_date" ? "selected" : ""}>按「合同签订的交付时间」</option>
      <option value="expected_start_date" ${dateField === "expected_start_date" ? "selected" : ""}>按「预期开始时间」</option>
    </select>
  `;

  container.innerHTML = `
    ${renderFilterBar(controlsHtml)}
    <div class="calendar-grid">
      ${["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
        .map((w) => `<div class="calendar-weekday">${w}</div>`)
        .join("")}
      ${cells
        .map(
          (c) => `
        <div class="calendar-cell ${c.isCurrentMonth ? "" : "other-month"} ${c.isToday ? "today" : ""}" data-date="${c.iso}">
          <div class="calendar-day-num">
            <span>${c.date.getDate()}</span>
            ${hasPerm("task.create") ? `<button class="btn btn-ghost btn-xs cal-add-btn" data-date="${c.iso}" title="在此日期新建任务" style="padding:0 4px;color:var(--text-muted);">+</button>` : ""}
          </div>
          ${c.events
            .map((ev) => {
              const isDone = ["已完成", "已发货"].includes(ev.status);
              const isOverdue = !isDone && ev.due_date && ev.due_date < todayStr;
              const cls = isDone ? "done" : isOverdue ? "overdue" : "";
              return `<div class="calendar-event ${cls}" data-tid="${ev.id}" title="${escapeHtml(ev.project_code)} ${escapeHtml(ev.title)} (${escapeHtml(ev.owner_name)} · ${escapeHtml(ev.status)})">
                ${escapeHtml(ev.process_code || "")} ${escapeHtml(ev.title)}
              </div>`;
            })
            .join("")}
        </div>
      `
        )
        .join("")}
    </div>
  `;

  bindFilterBar(container, () => renderCalendarView(container, helpers));

  container.querySelector("#cal-prev")?.addEventListener("click", () => {
    state.calendarMonth = new Date(year, month - 1, 1);
    renderCalendarView(container, helpers);
  });
  container.querySelector("#cal-next")?.addEventListener("click", () => {
    state.calendarMonth = new Date(year, month + 1, 1);
    renderCalendarView(container, helpers);
  });
  container.querySelector("#cal-today")?.addEventListener("click", () => {
    const n = new Date();
    state.calendarMonth = new Date(n.getFullYear(), n.getMonth(), 1);
    renderCalendarView(container, helpers);
  });
  container.querySelector("#cal-date-field")?.addEventListener("change", (e) => {
    state.calendarDateField = e.target.value;
    renderCalendarView(container, helpers);
  });
  container.querySelectorAll(".calendar-event").forEach((el) =>
    el.addEventListener("click", () => openTaskDrawer(Number(el.dataset.tid), helpers.refreshAll))
  );
  container.querySelectorAll(".cal-add-btn").forEach((btn) =>
    btn.addEventListener("click", () => openCreateTaskModal({ defaultDueDate: btn.dataset.date }, helpers.refreshAll))
  );
}

// =========================================================================
// 5. GANTT CHART VIEW
// =========================================================================
function parseIsoDate(str) {
  if (!str) return null;
  const m = String(str).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function renderGanttView(container, helpers) {
  const tasks = getFilteredTasks();
  const zoom = state.ganttZoom;
  const colWidth = zoom === "day" ? 32 : 14;

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Determine timeline range
  let minDate = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 7);
  let maxDate = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 35);

  const parsedRows = tasks.map((t) => {
    const start = parseIsoDate(t.expected_start_date) || parseIsoDate(t.created_at) || today;
    let end = parseIsoDate(t.due_date) || parseIsoDate(t.contract_delivery_date) || new Date(start.getFullYear(), start.getMonth(), start.getDate() + 3);
    if (end < start) end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
    const contractDt = parseIsoDate(t.contract_delivery_date);

    if (start < minDate) minDate = new Date(start.getFullYear(), start.getMonth(), start.getDate() - 3);
    if (end > maxDate) maxDate = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 7);
    if (contractDt && contractDt > maxDate) maxDate = new Date(contractDt.getFullYear(), contractDt.getMonth(), contractDt.getDate() + 5);
    return { task: t, start, end, contractDt };
  });

  const dayMs = 86400000;
  const totalDays = Math.min(240, Math.max(30, Math.ceil((maxDate - minDate) / dayMs) + 1));
  const days = [];
  for (let i = 0; i < totalDays; i++) {
    const d = new Date(minDate.getTime() + i * dayMs);
    days.push({
      date: d,
      isWeekend: d.getDay() === 0 || d.getDay() === 6,
      label: zoom === "day" ? `${d.getMonth() + 1}/${d.getDate()}` : d.getDate() === 1 || i % 7 === 0 ? `${d.getMonth() + 1}/${d.getDate()}` : "",
    });
  }

  const todayOffset = Math.round((today - minDate) / dayMs) * colWidth;

  const extraControls = `
    <span style="font-size:12.5px;color:var(--text-muted);">缩放：</span>
    <button id="gantt-zoom-day" class="btn btn-sm ${zoom === "day" ? "btn-primary" : ""}">日视图</button>
    <button id="gantt-zoom-week" class="btn btn-sm ${zoom === "week" ? "btn-primary" : ""}">周视图</button>
    <span style="font-size:12px;color:var(--text-muted);margin-left:6px;">◆ 橙色菱形 = 合同交付日期 | 红线 = 今日</span>
  `;

  container.innerHTML = `
    ${renderFilterBar(extraControls)}
    ${
      parsedRows.length === 0
        ? `<div class="card"><div class="empty-state">暂无可展示甘特图的任务</div></div>`
        : `<div class="gantt-container">
            <div class="gantt-table">
              <!-- 左侧任务树 -->
              <div class="gantt-left">
                <div class="gantt-header-row" style="padding:0 12px;">任务 / 工序 / 负责人</div>
                ${parsedRows
                  .map(({ task: t }) => {
                    return `
                      <div class="gantt-row ${t.is_root ? "is-root" : ""}">
                        <div class="gantt-left-cell btn-open-task" data-tid="${t.id}" title="${escapeHtml(t.title)}">
                          ${t.is_root ? "📌" : `<span style="color:#94a3b8;margin-left:12px;">└</span>`}
                          ${t.process_code ? `<span class="badge" style="font-size:10.5px;padding:1px 5px;background:${lineColor(t.line_code)}18;color:${lineColor(t.line_code)};">${escapeHtml(t.process_code)}</span>` : ""}
                          <span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(t.title)}</span>
                          <span style="margin-left:auto;font-size:11px;color:var(--text-muted);">${escapeHtml(t.owner_name)}</span>
                        </div>
                      </div>
                    `;
                  })
                  .join("")}
              </div>

              <!-- 右侧时间轴 -->
              <div class="gantt-right" style="width:${totalDays * colWidth}px;">
                <div class="gantt-header-row">
                  ${days
                    .map(
                      (d) => `<div class="gantt-day-col ${d.isWeekend ? "weekend" : ""}" style="width:${colWidth}px;">${d.label}</div>`
                    )
                    .join("")}
                </div>

                ${todayOffset >= 0 && todayOffset <= totalDays * colWidth ? `<div class="gantt-today-line" style="left:${todayOffset}px;"></div>` : ""}

                ${parsedRows
                  .map(({ task: t, start, end, contractDt }) => {
                    const leftPx = Math.max(0, Math.round((start - minDate) / dayMs) * colWidth);
                    const durDays = Math.max(1, Math.round((end - start) / dayMs) + 1);
                    const widthPx = Math.max(colWidth, durDays * colWidth);
                    const barColor =
                      t.status === "已完成" || t.status === "已发货"
                        ? "#16a34a"
                        : t.is_exception || t.status === "返修中" || t.status === "暂停"
                        ? "#dc2626"
                        : t.is_root
                        ? "#1e293b"
                        : stageColor(t.stage_code);

                    let milestoneHtml = "";
                    if (t.is_root && contractDt) {
                      const mLeft = Math.round((contractDt - minDate) / dayMs) * colWidth + colWidth / 2 - 6;
                      if (mLeft >= 0) {
                        milestoneHtml = `<div class="gantt-milestone" style="left:${mLeft}px;" title="合同签订的交付时间：${escapeHtml(t.contract_delivery_date)}"></div>`;
                      }
                    }

                    return `
                      <div class="gantt-row ${t.is_root ? "is-root" : ""}">
                        <div class="gantt-bar btn-open-task" data-tid="${t.id}"
                          style="left:${leftPx}px;width:${widthPx}px;background:${barColor};"
                          title="${escapeHtml(t.title)}&#10;状态：${escapeHtml(t.status)}&#10;负责人：${escapeHtml(t.owner_name)}&#10;时间：${escapeHtml(t.expected_start_date || "")} ~ ${escapeHtml(t.due_date || "")}${t.prereq_codes ? "&#10;前置工序：" + escapeHtml(t.prereq_codes) : ""}">
                          ${escapeHtml(t.process_code || t.project_code)} · ${escapeHtml(t.status)}
                        </div>
                        ${milestoneHtml}
                      </div>
                    `;
                  })
                  .join("")}
              </div>
            </div>
          </div>`
    }
  `;

  bindFilterBar(container, () => renderGanttView(container, helpers));

  container.querySelector("#gantt-zoom-day")?.addEventListener("click", () => {
    state.ganttZoom = "day";
    renderGanttView(container, helpers);
  });
  container.querySelector("#gantt-zoom-week")?.addEventListener("click", () => {
    state.ganttZoom = "week";
    renderGanttView(container, helpers);
  });
  container.querySelectorAll(".btn-open-task").forEach((el) =>
    el.addEventListener("click", () => openTaskDrawer(Number(el.dataset.tid), helpers.refreshAll))
  );
}
