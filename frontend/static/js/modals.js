// Modals & Slide-over Task Drawer for NASProject

import {
  ApiError,
  apiFetch,
  canEditTask,
  copyToClipboard,
  escapeHtml,
  hasPerm,
  showToast,
  state,
  statusBadgeClass,
} from "./api.js";

export function closeModal() {
  document.getElementById("modal-backdrop")?.classList.add("hidden");
  const dlg = document.getElementById("modal-dialog");
  if (dlg) dlg.innerHTML = "";
}

export function openModal(html, maxWidth = "660px") {
  const backdrop = document.getElementById("modal-backdrop");
  const dlg = document.getElementById("modal-dialog");
  dlg.style.maxWidth = maxWidth;
  dlg.innerHTML = html;
  backdrop.classList.remove("hidden");
  dlg.querySelectorAll("[data-close-modal]").forEach((btn) =>
    btn.addEventListener("click", closeModal)
  );
  return dlg;
}

export function closeDrawer() {
  document.getElementById("drawer-backdrop")?.classList.add("hidden");
  const dr = document.getElementById("task-drawer");
  if (dr) {
    dr.classList.add("hidden");
    dr.innerHTML = "";
  }
}

// Unified task PATCH helper that surfaces Gate warnings & admin override prompt
export async function performTaskPatchWithGateHandling(taskId, payload, onSuccess) {
  try {
    const res = await apiFetch(`/api/tasks/${taskId}`, {
      method: "PATCH",
      body: payload,
    });
    if (res.warnings && res.warnings.length > 0) {
      showToast(`已保存（规范提醒：${res.warnings.join("；")}）`, "warn", 5500);
    } else {
      showToast("任务已更新", "success");
    }
    if (onSuccess) await onSuccess();
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 422 && err.detail?.errors) {
      const msg = err.detail.errors.join("\n");
      if (err.detail.can_override) {
        const ok = window.confirm(`触发工序卡点拦截：\n\n${msg}\n\n您有特批权限，是否强制特批通过？`);
        if (ok) {
          return performTaskPatchWithGateHandling(taskId, { ...payload, override_gates: true }, onSuccess);
        }
      } else {
        showToast(`卡点拦截：${err.detail.errors.join("；")}`, "error", 6000);
      }
      return false;
    }
    showToast(err.message || "更新失败", "error");
    return false;
  }
}

// =========================================================================
// 1. CREATE PROJECT MODAL (with 4 Templates & Auto NAS Folder Creation)
// =========================================================================
export function openCreateProjectModal(onCreated) {
  const templates = state.meta?.templates || [];
  const prefixes = state.meta?.prefixes || ["NO", "JZ", "LH", "GKHC", "ZY"];
  const users = state.meta?.users || [];
  const priorities = state.meta?.priorities || [];
  const dict = (state.meta?.process_dictionary || []).filter((p) => !p.is_exception);

  const dlg = openModal(`
    <div class="modal-header">
      <h3>📁 新建项目（自动在 NAS 创建项目目录与周记录）</h3>
      <button class="btn btn-ghost btn-sm" data-close-modal>&times;</button>
    </div>
    <form id="create-project-form" class="modal-body">
      <div class="alert alert-info" style="font-size:12.5px;">
        创建后系统将自动：① 在 NAS 本地新建专属文件夹 <code>projects/{项目号}_{项目名}/</code>（含 <code>images/</code>、<code>files/</code> 与 <code>项目记录.md</code>）；② 生成根任务及所选标准工序子任务，并按规范自动分配负责人与关注人。
      </div>

      <div class="form-row-3">
        <div class="form-group">
          <label>项目前缀</label>
          <select name="prefix" id="cp-prefix">
            ${prefixes.map((p) => `<option value="${p}">${p}</option>`).join("")}
          </select>
        </div>
        <div class="form-group">
          <label>项目号 *</label>
          <input type="text" name="project_code" id="cp-code" placeholder="如 NO260001" required />
        </div>
        <div class="form-group">
          <label>建单模板 *</label>
          <select name="template_type" id="cp-template">
            ${templates.map((t) => `<option value="${t.id}" ${t.id === "B" ? "selected" : ""}>${escapeHtml(t.name)}</option>`).join("")}
          </select>
        </div>
      </div>

      <div class="form-row">
        <div class="form-group">
          <label>项目名称 *</label>
          <input type="text" name="name" id="cp-name" placeholder="如 高光谱相机系统" required />
        </div>
        <div class="form-group">
          <label>客户 / 项目简称</label>
          <input type="text" name="client_short" placeholder="如 TJY项目 / 询价 / 记账" />
        </div>
      </div>

      <div class="form-row-3">
        <div class="form-group">
          <label>项目统筹（根任务负责人）</label>
          <select name="manager_name">
            ${users.map((u) => `<option value="${escapeHtml(u.display_name)}" ${u.display_name === "王滕" ? "selected" : ""}>${escapeHtml(u.display_name)}</option>`).join("")}
          </select>
        </div>
        <div class="form-group">
          <label>优先级</label>
          <select name="priority">
            ${priorities.map((p) => `<option value="${p}" ${p === "普通" ? "selected" : ""}>${p}</option>`).join("")}
          </select>
        </div>
        <div class="form-group">
          <label>交付数量</label>
          <input type="text" name="delivery_qty" placeholder="如 2套 / 22件" />
        </div>
      </div>

      <div class="form-row-3">
        <div class="form-group">
          <label>合同编号（PO 开头）</label>
          <input type="text" name="contract_no" placeholder="无合同/记账可留空" />
        </div>
        <div class="form-group">
          <label>合同签订的交付时间（权威）</label>
          <input type="date" name="contract_delivery_date" />
        </div>
        <div class="form-group">
          <label>部门报的完成时间（内部参考）</label>
          <input type="date" name="dept_finish_date" />
        </div>
      </div>

      <div class="form-group">
        <label>图纸服务器路径（留空则按规范自动生成）</label>
        <input type="text" name="drawing_server_path" placeholder="如 \\\\192.168.6.69\\综合部询价、投产版图纸\\2026\\NO项目图纸\\..." />
      </div>

      <div class="form-group">
        <label>预生成标准工序子任务（按所选模板自动勾选，可增减）</label>
        <div class="proc-check-grid" id="cp-proc-grid">
          ${dict
            .map(
              (p) => `
            <label class="proc-check-item">
              <input type="checkbox" name="proc" value="${p.code}" />
              <span><strong>${p.code}</strong> ${escapeHtml(p.name)} <small style="color:var(--text-muted)">(${escapeHtml(p.default_owner)})</small></span>
            </label>`
            )
            .join("")}
        </div>
      </div>

      <div class="form-group">
        <label>项目说明 / 备注</label>
        <textarea name="description" rows="2" placeholder="客户技术要求、关键交付说明..."></textarea>
      </div>
    </form>
    <div class="modal-footer">
      <button class="btn" data-close-modal>取消</button>
      <button class="btn btn-primary" id="cp-submit-btn">确认创建项目</button>
    </div>
  `, "760px");

  const applyTemplateSelection = (tmplId) => {
    const t = templates.find((x) => x.id === tmplId);
    const set = new Set(t ? t.processes : []);
    dlg.querySelectorAll('#cp-proc-grid input[type="checkbox"]').forEach((chk) => {
      chk.checked = set.has(chk.value);
    });
    if (t?.default_prefix) {
      dlg.querySelector("#cp-prefix").value = t.default_prefix;
    }
  };
  applyTemplateSelection("B");

  dlg.querySelector("#cp-template").addEventListener("change", (e) => applyTemplateSelection(e.target.value));

  dlg.querySelector("#cp-submit-btn").addEventListener("click", async () => {
    const form = dlg.querySelector("#create-project-form");
    if (!form.reportValidity()) return;
    const fd = new FormData(form);
    const selectedProcesses = Array.from(dlg.querySelectorAll('#cp-proc-grid input[name="proc"]:checked')).map(
      (x) => x.value
    );
    const payload = {
      prefix: fd.get("prefix"),
      project_code: fd.get("project_code"),
      template_type: fd.get("template_type"),
      name: fd.get("name"),
      client_short: fd.get("client_short"),
      manager_name: fd.get("manager_name"),
      priority: fd.get("priority"),
      delivery_qty: fd.get("delivery_qty"),
      contract_no: fd.get("contract_no"),
      contract_delivery_date: fd.get("contract_delivery_date"),
      dept_finish_date: fd.get("dept_finish_date"),
      drawing_server_path: fd.get("drawing_server_path"),
      description: fd.get("description"),
      selected_processes: selectedProcesses,
    };
    try {
      const res = await apiFetch("/api/projects", { method: "POST", body: payload });
      closeModal();
      showToast(`项目【${res.project.project_code}】创建成功，已同步建立 NAS 目录 ${res.project.nas_folder_path}`, "success", 5000);
      if (onCreated) await onCreated(res.project.id);
    } catch (err) {
      showToast(err.message || "创建项目失败", "error");
    }
  });
}

// =========================================================================
// 2. CREATE TASK / EXCEPTION TASK MODAL
// =========================================================================
export function openCreateTaskModal(opts = {}, onCreated) {
  const { isExceptionMode = false, defaultDueDate = "" } = opts;
  const projects = state.projects || [];
  if (projects.length === 0) {
    showToast("请先创建一个项目，再添加工序任务", "warn");
    return;
  }
  const defaultPid = state.selectedProjectId ? Number(state.selectedProjectId) : projects[0].id;
  const dict = (state.meta?.process_dictionary || []).filter((p) =>
    isExceptionMode ? Boolean(p.is_exception) : !p.is_exception
  );
  const users = state.meta?.users || [];
  const priorities = state.meta?.priorities || [];

  const dlg = openModal(`
    <div class="modal-header">
      <h3>${isExceptionMode ? "⚠️ 异常工序上报（X01~X04）" : "➕ 新建标准工序子任务"}</h3>
      <button class="btn btn-ghost btn-sm" data-close-modal>&times;</button>
    </div>
    <form id="create-task-form" class="modal-body">
      ${
        isExceptionMode
          ? `<div class="alert alert-warn" style="font-size:12.5px;">规范 §2.8：异常工序统一作为子任务挂在根任务下，不改变主流程工序状态，并自动通知固定关注组与于晓令。</div>`
          : ""
      }
      <div class="form-row">
        <div class="form-group">
          <label>所属项目 *</label>
          <select name="project_id" id="ct-project" required>
            ${projects.map((p) => `<option value="${p.id}" ${p.id === defaultPid ? "selected" : ""}>${escapeHtml(p.project_code)} ${escapeHtml(p.name)}</option>`).join("")}
          </select>
        </div>
        <div class="form-group">
          <label>选择标准工序 *</label>
          <select name="process_code" id="ct-process" required>
            ${dict.map((p) => `<option value="${p.code}" data-owner="${escapeHtml(p.default_owner)}" data-name="${escapeHtml(p.name)}">${p.code} · ${escapeHtml(p.name)}（${p.stage_code} / 默认:${escapeHtml(p.default_owner)}）</option>`).join("")}
          </select>
        </div>
      </div>

      <div class="form-row">
        <div class="form-group">
          <label>对象描述（自动拼接规范标题）</label>
          <input type="text" name="object_desc" id="ct-obj-desc" placeholder="如 棱镜试验 / 第2套光谱仪前置镜" />
          <div class="help-text" id="ct-title-preview">预览标题：—</div>
        </div>
        <div class="form-group">
          <label>负责人 *</label>
          <select name="owner_name" id="ct-owner">
            ${users.map((u) => `<option value="${escapeHtml(u.display_name)}">${escapeHtml(u.display_name)}${u.line_code ? ` (${u.line_code}线)` : ""}</option>`).join("")}
          </select>
        </div>
      </div>

      <div class="form-row-3">
        <div class="form-group">
          <label>优先级</label>
          <select name="priority">
            ${priorities.map((p) => `<option value="${p}" ${p === (isExceptionMode ? "紧急" : "普通") ? "selected" : ""}>${p}</option>`).join("")}
          </select>
        </div>
        <div class="form-group">
          <label>预期开始时间</label>
          <input type="date" name="expected_start_date" value="${new Date().toISOString().slice(0, 10)}" />
        </div>
        <div class="form-group">
          <label>截止时间</label>
          <input type="date" name="due_date" value="${escapeHtml(defaultDueDate)}" />
        </div>
      </div>

      <div class="form-row-3">
        <div class="form-group">
          <label>交付数量</label>
          <input type="text" name="delivery_qty" placeholder="S4/S5工序必填" />
        </div>
        <div class="form-group">
          <label>图纸编号（ZY 开头）</label>
          <input type="text" name="drawing_no" placeholder="D01/D02/M05填写" />
        </div>
        <div class="form-group">
          <label>合同编号（PO 开头）</label>
          <input type="text" name="contract_no" placeholder="默认继承项目合同号" />
        </div>
      </div>

      <div class="form-group">
        <label>图纸服务器路径（D02 下发 / S4 加工装调卡点）</label>
        <input type="text" name="drawing_server_path" placeholder="留空将自动继承项目图纸路径" />
      </div>

      <div class="form-group">
        <label>描述 / 评审结论</label>
        <textarea name="description" rows="2"></textarea>
      </div>

      <div class="form-group">
        <label>备注 ${isExceptionMode ? "*（异常原因、日期、恢复条件必填）" : ""}</label>
        <textarea name="remarks" rows="2" ${isExceptionMode ? "required" : ""}></textarea>
      </div>
    </form>
    <div class="modal-footer">
      <button class="btn" data-close-modal>取消</button>
      <button class="btn ${isExceptionMode ? "btn-danger" : "btn-primary"}" id="ct-submit-btn">创建任务</button>
    </div>
  `);

  const procSel = dlg.querySelector("#ct-process");
  const ownerSel = dlg.querySelector("#ct-owner");
  const objInp = dlg.querySelector("#ct-obj-desc");
  const projSel = dlg.querySelector("#ct-project");
  const previewEl = dlg.querySelector("#ct-title-preview");

  const syncProcMeta = () => {
    const opt = procSel.selectedOptions[0];
    if (!opt) return;
    const defOwner = opt.dataset.owner;
    if (defOwner) ownerSel.value = defOwner;
    const proj = projects.find((p) => p.id === Number(projSel.value));
    const desc = objInp.value.trim() || (proj ? proj.name : "");
    const pname = opt.dataset.name || "";
    previewEl.textContent = isExceptionMode
      ? `规范标题预览：【${pname}】${desc}`
      : `规范标题预览：${desc}${pname}`;
  };
  procSel.addEventListener("change", syncProcMeta);
  objInp.addEventListener("input", syncProcMeta);
  projSel.addEventListener("change", syncProcMeta);
  syncProcMeta();

  const submitTask = async (overrideGates = false) => {
    const form = dlg.querySelector("#create-task-form");
    if (!form.reportValidity()) return;
    const fd = new FormData(form);
    const payload = {
      project_id: Number(fd.get("project_id")),
      process_code: fd.get("process_code"),
      object_desc: fd.get("object_desc"),
      owner_name: fd.get("owner_name"),
      priority: fd.get("priority"),
      status: isExceptionMode && fd.get("process_code") === "X01" ? "暂停" : isExceptionMode && fd.get("process_code") === "X02" ? "返修中" : "未开始",
      expected_start_date: fd.get("expected_start_date"),
      due_date: fd.get("due_date"),
      delivery_qty: fd.get("delivery_qty"),
      drawing_no: fd.get("drawing_no"),
      contract_no: fd.get("contract_no"),
      drawing_server_path: fd.get("drawing_server_path"),
      description: fd.get("description"),
      remarks: fd.get("remarks"),
      override_gates: overrideGates,
    };
    try {
      const res = await apiFetch("/api/tasks", { method: "POST", body: payload });
      closeModal();
      if (res.warnings?.length) {
        showToast(`任务已创建（规范提示：${res.warnings.join("；")}）`, "warn", 5500);
      } else {
        showToast(`已创建任务：${res.task.title}`, "success");
      }
      if (onCreated) await onCreated();
    } catch (err) {
      if (err instanceof ApiError && err.status === 422 && err.detail?.errors) {
        const msg = err.detail.errors.join("\n");
        if (err.detail.can_override) {
          if (window.confirm(`触发工序规范卡点：\n\n${msg}\n\n是否使用特批权限强制创建？`)) {
            await submitTask(true);
            return;
          }
        } else {
          showToast(`卡点拦截：${err.detail.errors.join("；")}`, "error", 6000);
        }
        return;
      }
      showToast(err.message || "创建任务失败", "error");
    }
  };

  dlg.querySelector("#ct-submit-btn").addEventListener("click", () => submitTask(false));
}

// =========================================================================
// 3. SLIDE-OVER TASK DETAIL & EDIT DRAWER
// =========================================================================
export function openTaskDrawer(taskId, onUpdated) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) {
    showToast("未找到该任务详情", "warn");
    return;
  }
  const editable = canEditTask(task);
  const statuses = state.meta?.statuses || [];
  const priorities = state.meta?.priorities || [];
  const users = state.meta?.users || [];
  const customFields = (state.meta?.custom_fields || []).filter((cf) => cf.entity_type === "task");

  const backdrop = document.getElementById("drawer-backdrop");
  const drawer = document.getElementById("task-drawer");

  const customFieldsHtml = customFields.length
    ? `
      <div style="border-top:1px solid var(--border);margin:14px 0;padding-top:12px;">
        <div style="font-weight:700;font-size:13px;margin-bottom:10px;">扩展自定义字段</div>
        <div class="form-row">
          ${customFields
            .map((cf) => {
              const val = task.custom_values?.[cf.field_key] ?? "";
              let inputHtml = "";
              if (cf.field_type === "select") {
                inputHtml = `<select class="cf-input" data-cf-key="${escapeHtml(cf.field_key)}" ${editable ? "" : "disabled"}>
                  <option value="">—</option>
                  ${(cf.options || []).map((o) => `<option value="${escapeHtml(o)}" ${val === o ? "selected" : ""}>${escapeHtml(o)}</option>`).join("")}
                </select>`;
              } else if (cf.field_type === "checkbox") {
                inputHtml = `<label style="display:flex;align-items:center;gap:6px;margin-top:6px;">
                  <input type="checkbox" class="cf-input" data-cf-key="${escapeHtml(cf.field_key)}" data-cf-type="checkbox" ${val ? "checked" : ""} ${editable ? "" : "disabled"} /> 已勾选
                </label>`;
              } else if (cf.field_type === "date") {
                inputHtml = `<input type="date" class="cf-input" data-cf-key="${escapeHtml(cf.field_key)}" value="${escapeHtml(val)}" ${editable ? "" : "disabled"} />`;
              } else if (cf.field_type === "number") {
                inputHtml = `<input type="number" class="cf-input" data-cf-key="${escapeHtml(cf.field_key)}" value="${escapeHtml(val)}" ${editable ? "" : "disabled"} />`;
              } else {
                inputHtml = `<input type="text" class="cf-input" data-cf-key="${escapeHtml(cf.field_key)}" value="${escapeHtml(val)}" ${editable ? "" : "disabled"} />`;
              }
              return `<div class="form-group"><label>${escapeHtml(cf.label)}</label>${inputHtml}</div>`;
            })
            .join("")}
        </div>
      </div>`
    : "";

  drawer.innerHTML = `
    <div class="drawer-header">
      <div>
        <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
          <span class="badge badge-blue">${escapeHtml(task.project_code)}</span>
          ${task.process_code ? `<span class="badge badge-gray">${escapeHtml(task.process_code)} · ${escapeHtml(task.process_name)}</span>` : `<span class="badge badge-purple">根任务</span>`}
          <span class="badge ${statusBadgeClass(task.status)}">${escapeHtml(task.status)}</span>
        </div>
        <div style="font-size:15px;font-weight:700;">${escapeHtml(task.title)}</div>
      </div>
      <button class="btn btn-ghost btn-sm" id="drawer-close-btn">&times;</button>
    </div>

    <form id="drawer-task-form" class="drawer-body">
      <div class="form-group">
        <label>任务标题</label>
        <input type="text" name="title" value="${escapeHtml(task.title)}" ${editable ? "" : "disabled"} />
      </div>

      <div class="form-row-3">
        <div class="form-group">
          <label>任务状态</label>
          <select name="status" ${editable ? "" : "disabled"}>
            ${statuses.map((st) => `<option value="${st}" ${task.status === st ? "selected" : ""}>${st}</option>`).join("")}
          </select>
        </div>
        <div class="form-group">
          <label>负责人</label>
          <select name="owner_name" ${editable ? "" : "disabled"}>
            ${users.map((u) => `<option value="${escapeHtml(u.display_name)}" ${task.owner_name === u.display_name ? "selected" : ""}>${escapeHtml(u.display_name)}</option>`).join("")}
          </select>
        </div>
        <div class="form-group">
          <label>优先级</label>
          <select name="priority" ${editable ? "" : "disabled"}>
            ${priorities.map((p) => `<option value="${p}" ${task.priority === p ? "selected" : ""}>${p}</option>`).join("")}
          </select>
        </div>
      </div>

      <div class="form-row-3">
        <div class="form-group">
          <label>预期开始时间</label>
          <input type="date" name="expected_start_date" value="${escapeHtml(task.expected_start_date || "")}" ${editable ? "" : "disabled"} />
        </div>
        <div class="form-group">
          <label>截止时间</label>
          <input type="date" name="due_date" value="${escapeHtml(task.due_date || "")}" ${editable ? "" : "disabled"} />
        </div>
        <div class="form-group">
          <label>完成时间</label>
          <input type="date" name="completed_at" value="${escapeHtml(task.completed_at || "")}" ${editable ? "" : "disabled"} />
        </div>
      </div>

      <div class="form-row-3">
        <div class="form-group">
          <label>合同签订交付时间（权威）</label>
          <input type="date" name="contract_delivery_date" value="${escapeHtml(task.contract_delivery_date || "")}" ${editable ? "" : "disabled"} />
        </div>
        <div class="form-group">
          <label>部门报完成时间（参考）</label>
          <input type="date" name="dept_finish_date" value="${escapeHtml(task.dept_finish_date || "")}" ${editable ? "" : "disabled"} />
        </div>
        <div class="form-group">
          <label>交付数量</label>
          <input type="text" name="delivery_qty" value="${escapeHtml(task.delivery_qty || "")}" ${editable ? "" : "disabled"} />
        </div>
      </div>

      <div class="form-row">
        <div class="form-group">
          <label>合同编号 (PO...)</label>
          <input type="text" name="contract_no" value="${escapeHtml(task.contract_no || "")}" ${editable ? "" : "disabled"} />
        </div>
        <div class="form-group">
          <label>图纸编号 (ZY...)</label>
          <input type="text" name="drawing_no" value="${escapeHtml(task.drawing_no || "")}" ${editable ? "" : "disabled"} />
        </div>
      </div>

      <div class="form-group">
        <label style="display:flex;justify-content:space-between;">
          <span>图纸服务器路径（NAS 共享路径）</span>
          ${task.drawing_server_path ? `<button type="button" class="btn btn-xs" id="drawer-copy-path">📋 一键复制路径</button>` : ""}
        </label>
        <input type="text" name="drawing_server_path" value="${escapeHtml(task.drawing_server_path || "")}" placeholder="\\\\192.168.6.69\\综合部询价、投产版图纸\\..." ${editable ? "" : "disabled"} />
      </div>

      <div class="form-group">
        <label>描述 / 交付物 / 评审结论</label>
        <textarea name="description" rows="2" ${editable ? "" : "disabled"}>${escapeHtml(task.description || "")}</textarea>
      </div>

      <div class="form-group">
        <label>备注（暂停/停止/返修中时必填原因与日期）</label>
        <textarea name="remarks" rows="2" ${editable ? "" : "disabled"}>${escapeHtml(task.remarks || "")}</textarea>
      </div>

      ${
        editable
          ? `<div class="form-group">
              <label>本次进展播报（追加至进展详情日志，状态变更时建议填写）</label>
              <input type="text" name="progress_note" placeholder="如：已完成粗加工，转入精加工检验" />
            </div>`
          : ""
      }

      <div class="form-group">
        <label>历史进展详情日志</label>
        <div class="log-history-box">${escapeHtml(task.progress_log || "暂无状态变更记录")}</div>
      </div>

      <div class="form-group">
        <label>自动关注人（按规范 §7 生成）</label>
        <div style="display:flex;flex-wrap:wrap;gap:5px;">
          ${(task.followers || []).map((f) => `<span class="badge badge-gray">${escapeHtml(f)}</span>`).join("") || "<span class='help-text'>无</span>"}
        </div>
      </div>

      ${customFieldsHtml}
    </form>

    <div class="drawer-footer">
      <div style="display:flex;gap:6px;">
        ${!task.is_root && hasPerm("task.archive") ? `<button class="btn btn-sm" id="drawer-archive-btn">📦 归档任务</button>` : ""}
        ${!task.is_root && hasPerm("task.delete") ? `<button class="btn btn-sm btn-outline-danger" id="drawer-delete-btn">删除</button>` : ""}
      </div>
      <div style="display:flex;gap:8px;">
        <button class="btn" id="drawer-cancel-btn">关闭</button>
        ${editable ? `<button class="btn btn-primary" id="drawer-save-btn">保存修改</button>` : ""}
      </div>
    </div>
  `;

  backdrop.classList.remove("hidden");
  drawer.classList.remove("hidden");

  drawer.querySelector("#drawer-close-btn")?.addEventListener("click", closeDrawer);
  drawer.querySelector("#drawer-cancel-btn")?.addEventListener("click", closeDrawer);
  drawer.querySelector("#drawer-copy-path")?.addEventListener("click", () => {
    copyToClipboard(task.drawing_server_path, "图纸服务器路径");
  });

  drawer.querySelector("#drawer-archive-btn")?.addEventListener("click", () => {
    closeDrawer();
    openArchiveTaskModal(task, onUpdated);
  });

  drawer.querySelector("#drawer-delete-btn")?.addEventListener("click", async () => {
    if (!window.confirm(`确定删除子任务「${task.title}」吗？`)) return;
    try {
      await apiFetch(`/api/tasks/${task.id}`, { method: "DELETE" });
      closeDrawer();
      showToast("任务已删除", "success");
      if (onUpdated) await onUpdated();
    } catch (err) {
      showToast(err.message || "删除失败", "error");
    }
  });

  drawer.querySelector("#drawer-save-btn")?.addEventListener("click", async () => {
    const form = drawer.querySelector("#drawer-task-form");
    const fd = new FormData(form);
    const customValues = {};
    drawer.querySelectorAll(".cf-input").forEach((inp) => {
      const k = inp.dataset.cfKey;
      customValues[k] = inp.dataset.cfType === "checkbox" ? inp.checked : inp.value;
    });

    const payload = {
      title: fd.get("title"),
      status: fd.get("status"),
      owner_name: fd.get("owner_name"),
      priority: fd.get("priority"),
      expected_start_date: fd.get("expected_start_date"),
      due_date: fd.get("due_date"),
      completed_at: fd.get("completed_at"),
      contract_delivery_date: fd.get("contract_delivery_date"),
      dept_finish_date: fd.get("dept_finish_date"),
      delivery_qty: fd.get("delivery_qty"),
      contract_no: fd.get("contract_no"),
      drawing_no: fd.get("drawing_no"),
      drawing_server_path: fd.get("drawing_server_path"),
      description: fd.get("description"),
      remarks: fd.get("remarks"),
      progress_note: fd.get("progress_note"),
      custom_values: customValues,
    };
    const ok = await performTaskPatchWithGateHandling(task.id, payload, onUpdated);
    if (ok) closeDrawer();
  });
}

// =========================================================================
// 4. ARCHIVE PROJECT / TASK CONFIRMATION MODALS
// =========================================================================
export function openArchiveProjectModal(project, onDone) {
  const dlg = openModal(`
    <div class="modal-header">
      <h3>📦 归档项目确认</h3>
      <button class="btn btn-ghost btn-sm" data-close-modal>&times;</button>
    </div>
    <div class="modal-body">
      <div class="alert alert-info">
        <strong>归档说明：</strong>归档后，项目 <strong>${escapeHtml(project.project_code)} ${escapeHtml(project.name)}</strong> 及其所有工序任务将<strong>不再在主面板（表格/看板/日历/甘特图）显示</strong>。<br/><br/>
        ✅ <strong>NAS 本地文件夹 <code>${escapeHtml(project.nas_folder_path)}</code> 中的所有 Markdown 记录、照片和文档都将完整保留！</strong> 随时可在左侧「归档箱」查看或恢复。
      </div>
      <div class="form-group">
        <label>归档终态</label>
        <select id="arch-final-status">
          <option value="已完成">已完成（正常结项归档）</option>
          <option value="停止">停止（项目终止归档）</option>
        </select>
      </div>
      <div class="form-group">
        <label>归档备注（选填）</label>
        <input type="text" id="arch-reason" placeholder="如：全部发货验收完成，结项归档" />
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn" data-close-modal>取消</button>
      <button class="btn btn-primary" id="arch-confirm-btn">确认归档</button>
    </div>
  `, "520px");

  dlg.querySelector("#arch-confirm-btn").addEventListener("click", async () => {
    try {
      const res = await apiFetch(`/api/projects/${project.id}/archive`, {
        method: "POST",
        body: {
          final_status: dlg.querySelector("#arch-final-status").value,
          reason: dlg.querySelector("#arch-reason").value,
        },
      });
      closeModal();
      showToast(res.message || "项目已归档", "success", 5500);
      if (state.selectedProjectId === String(project.id)) state.selectedProjectId = "";
      if (onDone) await onDone();
    } catch (err) {
      showToast(err.message || "归档失败", "error");
    }
  });
}

export function openArchiveTaskModal(task, onDone) {
  const dlg = openModal(`
    <div class="modal-header">
      <h3>📦 归档任务确认</h3>
      <button class="btn btn-ghost btn-sm" data-close-modal>&times;</button>
    </div>
    <div class="modal-body">
      <div class="alert alert-info">
        确认归档任务 <strong>${escapeHtml(task.title)}</strong> 吗？<br/>
        归档后该任务将从主面板隐藏，关联数据与 NAS 本地文件均保留，可在「归档箱」查看或恢复。
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn" data-close-modal>取消</button>
      <button class="btn btn-primary" id="arch-task-confirm">确认归档</button>
    </div>
  `, "460px");

  dlg.querySelector("#arch-task-confirm").addEventListener("click", async () => {
    try {
      const res = await apiFetch(`/api/tasks/${task.id}/archive`, {
        method: "POST",
        body: { reason: "" },
      });
      closeModal();
      showToast(res.message || "任务已归档", "success", 4500);
      if (onDone) await onDone();
    } catch (err) {
      showToast(err.message || "归档失败", "error");
    }
  });
}

// =========================================================================
// 5. PERMANENT DELETE PROJECT MODAL (Also Deletes NAS Folder!)
// =========================================================================
export function openDeleteProjectModal(project, onDone) {
  const dlg = openModal(`
    <div class="modal-header">
      <h3 style="color:var(--danger);">⚠️ 永久删除项目及 NAS 本地文件夹</h3>
      <button class="btn btn-ghost btn-sm" data-close-modal>&times;</button>
    </div>
    <div class="modal-body">
      <div class="alert alert-danger">
        <strong>高风险操作警告：</strong><br/>
        删除项目 <strong>${escapeHtml(project.project_code)} ${escapeHtml(project.name)}</strong> 将：<br/>
        1. 永久删除该项目及其所有工序任务记录；<br/>
        2. <strong>同步永久删除 NAS 本地文件夹 <code>${escapeHtml(project.nas_folder_path)}</code> 及里面的全部照片、文档和 Markdown 记录，无法恢复！</strong><br/><br/>
        如果您希望隐藏项目但保留文件，请改用 <strong>【归档】</strong> 功能。
      </div>
      <div class="form-group">
        <label>请输入项目号 <code>${escapeHtml(project.project_code)}</code> 以确认删除：</label>
        <input type="text" id="del-confirm-code" placeholder="输入 ${escapeHtml(project.project_code)}" />
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn" data-close-modal>取消</button>
      <button class="btn btn-danger" id="del-proj-confirm">确认永久删除项目与文件夹</button>
    </div>
  `, "520px");

  dlg.querySelector("#del-proj-confirm").addEventListener("click", async () => {
    const code = dlg.querySelector("#del-confirm-code").value.trim();
    if (code.toUpperCase() !== project.project_code.toUpperCase()) {
      showToast("输入的项目号不匹配", "error");
      return;
    }
    try {
      const res = await apiFetch(
        `/api/projects/${project.id}?confirm_code=${encodeURIComponent(code)}`,
        { method: "DELETE" }
      );
      closeModal();
      showToast(res.message || "项目及 NAS 文件夹已删除", "warn", 5500);
      if (state.selectedProjectId === String(project.id)) state.selectedProjectId = "";
      if (state.recordsProjectId === project.id) state.recordsProjectId = null;
      if (onDone) await onDone();
    } catch (err) {
      showToast(err.message || "删除失败", "error");
    }
  });
}

// =========================================================================
// 6. IMPORT EXCEL MODAL & CHANGE PASSWORD MODAL
// =========================================================================
export function openImportExcelModal(onDone) {
  const projects = state.projects || [];
  if (projects.length === 0) {
    showToast("请先创建一个项目，再导入 Excel 任务数据", "warn");
    return;
  }
  const dlg = openModal(`
    <div class="modal-header">
      <h3>📥 从 Excel (.xlsx) 导入任务</h3>
      <button class="btn btn-ghost btn-sm" data-close-modal>&times;</button>
    </div>
    <div class="modal-body">
      <div class="alert alert-info" style="font-size:12.5px;">
        支持导入从 WPS 多维表格或本系统导出的 <code>.xlsx</code> 文件（自动识别「标题」「工序编码/工序名」「负责人」「任务状态」「截止时间」「交付数量」「备注」等列）。
      </div>
      <div class="form-group">
        <label>导入到目标项目</label>
        <select id="imp-project-id">
          ${projects.map((p) => `<option value="${p.id}" ${String(p.id) === state.selectedProjectId ? "selected" : ""}>${escapeHtml(p.project_code)} ${escapeHtml(p.name)}</option>`).join("")}
        </select>
      </div>
      <div class="form-group">
        <label>选择 .xlsx 文件</label>
        <input type="file" id="imp-file" accept=".xlsx" />
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn" data-close-modal>取消</button>
      <button class="btn btn-primary" id="imp-submit-btn">开始导入</button>
    </div>
  `, "500px");

  dlg.querySelector("#imp-submit-btn").addEventListener("click", async () => {
    const fileInput = dlg.querySelector("#imp-file");
    if (!fileInput.files?.length) {
      showToast("请选择一个 .xlsx 文件", "warn");
      return;
    }
    const fd = new FormData();
    fd.append("project_id", dlg.querySelector("#imp-project-id").value);
    fd.append("file", fileInput.files[0]);
    try {
      const res = await apiFetch("/api/tasks/import-xlsx", { method: "POST", body: fd });
      closeModal();
      showToast(res.message || "导入成功", "success");
      if (onDone) await onDone();
    } catch (err) {
      showToast(err.message || "导入失败", "error");
    }
  });
}

export function openChangePasswordModal() {
  const dlg = openModal(`
    <div class="modal-header">
      <h3>🔑 修改登录密码</h3>
      <button class="btn btn-ghost btn-sm" data-close-modal>&times;</button>
    </div>
    <div class="modal-body">
      <div class="form-group">
        <label>原密码</label>
        <input type="password" id="cpw-old" required />
      </div>
      <div class="form-group">
        <label>新密码（至少 4 位）</label>
        <input type="password" id="cpw-new" required />
      </div>
      <div class="form-group">
        <label>确认新密码</label>
        <input type="password" id="cpw-confirm" required />
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn" data-close-modal>取消</button>
      <button class="btn btn-primary" id="cpw-submit">确认修改</button>
    </div>
  `, "420px");

  dlg.querySelector("#cpw-submit").addEventListener("click", async () => {
    const oldP = dlg.querySelector("#cpw-old").value;
    const newP = dlg.querySelector("#cpw-new").value;
    const confP = dlg.querySelector("#cpw-confirm").value;
    if (newP !== confP) {
      showToast("两次输入的新密码不一致", "error");
      return;
    }
    try {
      await apiFetch("/api/auth/change-password", {
        method: "POST",
        body: { old_password: oldP, new_password: newP },
      });
      closeModal();
      showToast("密码修改成功", "success");
    } catch (err) {
      showToast(err.message || "修改失败", "error");
    }
  });
}
