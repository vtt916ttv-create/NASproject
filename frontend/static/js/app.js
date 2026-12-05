// Main Application Controller & Router for NASProject

import { apiFetch, escapeHtml, hasPerm, showToast, state } from "./api.js";
import {
  closeDrawer,
  closeModal,
  openChangePasswordModal,
  openCreateProjectModal,
  openCreateTaskModal,
} from "./modals.js";
import {
  renderCalendarView,
  renderDashboardView,
  renderGanttView,
  renderKanbanView,
  renderTableView,
} from "./views_core.js";
import {
  renderAdminView,
  renderArchiveView,
  renderDictionaryView,
  renderRecordsView,
} from "./views_docs_admin.js";

const VIEW_TITLES = {
  dashboard: ["总览仪表盘", "活跃项目进度、本周 Markdown 记录更新与各线别负载"],
  table: ["多维任务表", "支持 24 项规范字段 + 自定义扩展列、行内编辑与 Excel 互通"],
  kanban: ["看板视图", "按状态 / 阶段 / 线别分组，支持拖拽流转状态与卡点校验"],
  calendar: ["日历视图", "按截止时间 / 合同交付时间 / 预期开始时间排程"],
  gantt: ["甘特图", "项目与工序时间轴排程、合同交付里程碑（◆）与状态进度"],
  records: ["项目周记录 & NAS 文件", "每周一次 Markdown 记录 · 照片内联显示 · 文档超链接存储于 NAS 本地"],
  dictionary: ["工序字典与建单模板", "《工序固化规范 v1.0》标准编码体系与 4 类建单模板"],
  archive: ["归档箱", "隐藏已归档项目与任务，完整保留 NAS 本地全部文件"],
  admin: ["权限 / 扩展字段 / 卡点配置", "局域网多用户 RBAC 权限矩阵、数据表扩展列与卡点开关"],
};

const ROLE_LABELS = {
  admin: "系统管理员",
  coordinator: "项目统筹",
  line_lead: "线别负责人",
  member: "团队成员",
  viewer: "只读访客",
};

function showLoginScreen() {
  document.getElementById("app-shell").classList.add("hidden");
  document.getElementById("login-screen").classList.remove("hidden");
}
window.__showLoginScreen = showLoginScreen;

function showAppShell() {
  document.getElementById("login-screen").classList.add("hidden");
  document.getElementById("app-shell").classList.remove("hidden");
}

function updateChrome() {
  const u = state.user;
  if (!u) return;

  document.getElementById("user-display-name").textContent = u.display_name;
  document.getElementById("user-role-label").textContent = `${ROLE_LABELS[u.role] || u.role}${u.line_code ? ` · ${u.line_code}线` : ""}`;
  document.getElementById("user-avatar").textContent = (u.display_name || "U").slice(0, 1);

  if (state.meta?.current_week) {
    document.getElementById("current-week-pill").textContent = `📅 ${state.meta.current_week} (${state.meta.current_week_range})`;
  }

  // Permission-gated quick buttons
  document.getElementById("btn-new-project-sidebar").classList.toggle("hidden", !hasPerm("project.create"));
  document.getElementById("btn-quick-new-task").classList.toggle("hidden", !hasPerm("task.create"));
  document.getElementById("btn-quick-exception").classList.toggle("hidden", !hasPerm("task.create"));

  // Weekly pending badge on sidebar
  const pendingCount = (state.projects || []).filter((p) => !p.is_updated_this_week).length;
  const badge = document.getElementById("nav-weekly-badge");
  if (pendingCount > 0) {
    badge.textContent = String(pendingCount);
    badge.classList.remove("hidden");
  } else {
    badge.classList.add("hidden");
  }

  // Populate global project selector
  const sel = document.getElementById("global-project-select");
  const prev = state.selectedProjectId;
  sel.innerHTML = `<option value="">全部活跃项目 (${state.projects.length})</option>` +
    state.projects
      .map(
        (p) =>
          `<option value="${p.id}" ${String(p.id) === String(prev) ? "selected" : ""}>${escapeHtml(p.project_code)} ${escapeHtml(p.name)}</option>`
      )
      .join("");
}

async function refreshProjectsOnly() {
  const projRes = await apiFetch("/api/projects?archived=0");
  state.projects = projRes.projects || [];
  updateChrome();
}

async function refreshAll(selectNewProjectId = null) {
  const [meta, projRes, taskRes] = await Promise.all([
    apiFetch("/api/meta"),
    apiFetch("/api/projects?archived=0"),
    apiFetch("/api/tasks?archived=0"),
  ]);
  state.meta = meta;
  state.user = meta.user;
  state.projects = projRes.projects || [];
  state.tasks = taskRes.tasks || [];
  if (selectNewProjectId) {
    state.selectedProjectId = String(selectNewProjectId);
    state.recordsProjectId = Number(selectNewProjectId);
  }
  updateChrome();
  await renderCurrentView();
}

function selectProject(pid) {
  state.selectedProjectId = pid ? String(pid) : "";
  const sel = document.getElementById("global-project-select");
  if (sel) sel.value = state.selectedProjectId;
}

async function switchView(viewName) {
  state.currentView = viewName;
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });
  const [title, subtitle] = VIEW_TITLES[viewName] || ["工作台", ""];
  document.getElementById("view-title").textContent = title;
  document.getElementById("view-subtitle").textContent = subtitle;
  await renderCurrentView();
}

const helpers = {
  refreshAll,
  refreshProjectsOnly,
  switchView,
  selectProject,
};

async function renderCurrentView() {
  const container = document.getElementById("view-container");
  if (!container) return;

  switch (state.currentView) {
    case "dashboard":
      await renderDashboardView(container, helpers);
      break;
    case "table":
      renderTableView(container, helpers);
      break;
    case "kanban":
      renderKanbanView(container, helpers);
      break;
    case "calendar":
      renderCalendarView(container, helpers);
      break;
    case "gantt":
      renderGanttView(container, helpers);
      break;
    case "records":
      await renderRecordsView(container, helpers);
      break;
    case "dictionary":
      renderDictionaryView(container, helpers);
      break;
    case "archive":
      await renderArchiveView(container, helpers);
      break;
    case "admin":
      await renderAdminView(container, helpers);
      break;
    default:
      await renderDashboardView(container, helpers);
  }
}

function bindGlobalEvents() {
  // Login form
  const loginForm = document.getElementById("login-form");
  const loginErr = document.getElementById("login-error");
  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    loginErr.classList.add("hidden");
    const username = document.getElementById("login-username").value.trim();
    const password = document.getElementById("login-password").value;
    try {
      await apiFetch("/api/auth/login", { method: "POST", body: { username, password } });
      showAppShell();
      await refreshAll();
      showToast("登录成功，欢迎进入 NASProject 协作工作台", "success");
    } catch (err) {
      loginErr.textContent = err.message || "登录失败";
      loginErr.classList.remove("hidden");
    }
  });

  // Quick login role chips
  document.querySelectorAll("#quick-login-chips .chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.getElementById("login-username").value = chip.dataset.user;
      document.getElementById("login-password").value = "123456";
    });
  });

  // Sidebar navigation
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  // Global project context dropdown
  document.getElementById("global-project-select").addEventListener("change", (e) => {
    state.selectedProjectId = e.target.value;
    if (e.target.value) state.recordsProjectId = Number(e.target.value);
    renderCurrentView();
  });

  // Quick actions
  document.getElementById("btn-new-project-sidebar").addEventListener("click", () => {
    openCreateProjectModal((newPid) => refreshAll(newPid));
  });
  document.getElementById("btn-quick-new-task").addEventListener("click", () => {
    openCreateTaskModal({ isExceptionMode: false }, refreshAll);
  });
  document.getElementById("btn-quick-exception").addEventListener("click", () => {
    openCreateTaskModal({ isExceptionMode: true }, refreshAll);
  });
  document.getElementById("btn-change-pw").addEventListener("click", openChangePasswordModal);
  document.getElementById("btn-logout").addEventListener("click", async () => {
    await apiFetch("/api/auth/logout", { method: "POST" });
    state.user = null;
    showLoginScreen();
  });

  // Drawer, Modal, Lightbox backdrops
  document.getElementById("drawer-backdrop").addEventListener("click", closeDrawer);
  document.getElementById("modal-backdrop").addEventListener("click", (e) => {
    if (e.target.id === "modal-backdrop") closeModal();
  });
  document.getElementById("lightbox-close").addEventListener("click", () => {
    document.getElementById("lightbox").classList.add("hidden");
  });
  document.getElementById("lightbox").addEventListener("click", (e) => {
    if (e.target.id === "lightbox") document.getElementById("lightbox").classList.add("hidden");
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      document.getElementById("lightbox").classList.add("hidden");
      closeModal();
      closeDrawer();
    }
  });
}

async function bootstrap() {
  bindGlobalEvents();
  try {
    await apiFetch("/api/auth/me");
    showAppShell();
    await refreshAll();
  } catch {
    showLoginScreen();
  }
}

bootstrap();
