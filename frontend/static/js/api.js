// Shared API client, global reactive state, and UI utilities

export const state = {
  user: null,
  meta: null,
  projects: [],
  tasks: [],
  currentView: "dashboard",
  selectedProjectId: "", // "" means all active projects
  recordsProjectId: null,
  filters: {
    line_code: "",
    stage_code: "",
    status: "",
    owner_name: "",
    priority: "",
    q: "",
  },
  kanbanGroupBy: "status", // status | stage | line
  calendarDateField: "due_date", // due_date | contract_delivery_date | expected_start_date
  calendarMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  ganttZoom: "day", // day | week
  hiddenColumns: new Set(["dept_finish_date", "drawing_no", "followers"]),
  onStateChange: null,
};

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function hasPerm(perm) {
  if (!state.user) return false;
  if (state.user.role === "admin") return true;
  return (state.user.permissions || []).includes(perm);
}

export function canEditTask(task) {
  if (!state.user) return false;
  if (hasPerm("task.edit_all")) return true;
  if (hasPerm("task.edit_line") && state.user.line_code && task.line_code === state.user.line_code) {
    return true;
  }
  if (hasPerm("task.edit_own")) {
    if (task.owner_name === state.user.display_name || task.creator_name === state.user.display_name) {
      return true;
    }
  }
  return false;
}

export function statusBadgeClass(status) {
  const map = {
    "未开始": "badge-gray",
    "设计中": "badge-purple",
    "进行中": "badge-blue",
    "外协中": "badge-teal",
    "待发货": "badge-warn",
    "已发货": "badge-green",
    "返修中": "badge-danger",
    "暂停": "badge-warn",
    "停止": "badge-danger",
    "已完成": "badge-green",
  };
  return map[status] || "badge-gray";
}

export function priorityBadgeClass(priority) {
  const map = {
    "低": "badge-gray",
    "普通": "badge-blue",
    "高": "badge-warn",
    "紧急": "badge-danger",
    "非常紧急": "badge-danger",
  };
  return map[priority] || "badge-gray";
}

export function lineColor(lineCode) {
  const map = {
    M: "#2563eb",
    O: "#0891b2",
    A: "#16a34a",
    D: "#7c3aed",
    Q: "#d97706",
    P: "#db2777",
    R: "#4f46e5",
    X: "#dc2626",
  };
  return map[lineCode] || "#64748b";
}

export function stageColor(stageCode) {
  const map = {
    S1: "#6366f1",
    S2: "#8b5cf6",
    S3: "#0284c7",
    S4: "#2563eb",
    S5: "#16a34a",
    S6: "#64748b",
  };
  return map[stageCode] || "#3b82f6";
}

export function showToast(message, type = "info", duration = 3800) {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.25s";
    setTimeout(() => el.remove(), 260);
  }, duration);
}

export async function copyToClipboard(text, label = "路径") {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    showToast(`已复制${label}：${text}`, "success");
  } catch {
    showToast(`复制失败，请手动复制：${text}`, "warn", 5000);
  }
}

export function openLightbox(src, caption = "") {
  const lb = document.getElementById("lightbox");
  const img = document.getElementById("lightbox-img");
  const cap = document.getElementById("lightbox-caption");
  img.src = src;
  cap.textContent = caption;
  lb.classList.remove("hidden");
}

export class ApiError extends Error {
  constructor(status, detail) {
    const msg = typeof detail === "string" ? detail : detail?.message || "请求失败";
    super(msg);
    this.status = status;
    this.detail = detail;
  }
}

export async function apiFetch(url, options = {}) {
  const opts = {
    credentials: "same-origin",
    headers: {},
    ...options,
  };
  if (opts.body && !(opts.body instanceof FormData) && typeof opts.body === "object") {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(opts.body);
  }
  const resp = await fetch(url, opts);
  const contentType = resp.headers.get("content-type") || "";
  let data = null;
  if (contentType.includes("application/json")) {
    data = await resp.json();
  } else {
    data = await resp.text();
  }
  if (!resp.ok) {
    if (resp.status === 401 && !url.includes("/api/auth/login")) {
      state.user = null;
      if (typeof window.__showLoginScreen === "function") {
        window.__showLoginScreen();
      }
    }
    throw new ApiError(resp.status, data?.detail ?? data ?? "服务器错误");
  }
  return data;
}
