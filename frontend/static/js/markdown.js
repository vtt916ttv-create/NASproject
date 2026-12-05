// Self-contained GFM-compatible Markdown renderer tailored for NASProject:
// - Images (./images/...) render inline as zoomable <img> elements
// - Documents (./files/...) render as clickable download hyperlinks (NOT embedded inline)
// - NAS shared paths (nas://... or \\192.168.x.x\...) render as one-click copyable pills

import { escapeHtml } from "./api.js";

function resolveProjectUrl(projectId, rawHref, isImage) {
  const href = (rawHref || "").trim();
  if (href.startsWith("./images/")) {
    const fname = encodeURIComponent(href.slice("./images/".length));
    return `/api/projects/${projectId}/assets/images/${fname}`;
  }
  if (href.startsWith("./files/")) {
    const fname = encodeURIComponent(href.slice("./files/".length));
    return `/api/projects/${projectId}/assets/files/${fname}?download=1`;
  }
  if (href.startsWith("/api/") || href.startsWith("http://") || href.startsWith("https://")) {
    return href;
  }
  return isImage ? href : href;
}

function renderInline(text, projectId) {
  // Protect inline code first
  const codeSlots = [];
  let s = text.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeSlots.length;
    codeSlots.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // Escape raw HTML
  s = escapeHtml(s);

  // Images: ![alt](src) -> directly rendered inline!
  s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, src) => {
    const cleanSrc = src.replace(/&amp;/g, "&");
    const resolved = resolveProjectUrl(projectId, cleanSrc, true);
    return `<img class="md-inline-img" src="${escapeHtml(resolved)}" alt="${alt}" data-lightbox-src="${escapeHtml(resolved)}" data-lightbox-caption="${alt}" loading="lazy" />`;
  });

  // Links: [label](href)
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => {
    const cleanHref = href.replace(/&amp;/g, "&").trim();
    if (cleanHref.startsWith("nas://")) {
      const uncPath = decodeURIComponent(cleanHref.slice(6));
      return `<span class="md-nas-pill" data-copy-path="${escapeHtml(uncPath)}" title="点击复制 NAS 共享路径">📁 ${label} <small style="opacity:.75">📋复制</small></span>`;
    }
    if (cleanHref.startsWith("./files/")) {
      const resolved = resolveProjectUrl(projectId, cleanHref, false);
      return `<a class="md-file-link" href="${escapeHtml(resolved)}" target="_blank" download>📎 ${label}</a>`;
    }
    if (cleanHref.startsWith("./images/")) {
      const resolved = resolveProjectUrl(projectId, cleanHref, true);
      return `<a class="md-file-link" href="${escapeHtml(resolved)}" target="_blank">🖼️ ${label}</a>`;
    }
    if (cleanHref.startsWith("http://") || cleanHref.startsWith("https://") || cleanHref.startsWith("/api/")) {
      return `<a href="${escapeHtml(cleanHref)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    }
    return `<span class="md-nas-pill" data-copy-path="${escapeHtml(cleanHref)}" title="点击复制路径">🔗 ${label}</span>`;
  });

  // Bold, italic, strikethrough
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");

  // Restore inline code (also highlight NAS UNC paths inside backticks as clickable copy pills!)
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => {
    const html = codeSlots[Number(idx)];
    const rawMatch = html.match(/^<code>(\\\\[^<]+)<\/code>$/);
    if (rawMatch) {
      const unc = rawMatch[1];
      return `<span class="md-nas-pill" data-copy-path="${unc}" title="点击复制 NAS 路径">📁 ${unc} 📋</span>`;
    }
    return html;
  });

  return s;
}

export function renderMarkdown(mdText, projectId) {
  if (!mdText) return '<div class="empty-state">暂无记录内容</div>';

  // Strip HTML comments like <!-- ... -->
  const cleaned = String(mdText).replace(/<!--[\s\S]*?-->/g, "");
  const lines = cleaned.replace(/\r\n/g, "\n").split("\n");
  const out = [];

  let inCode = false;
  let codeLines = [];
  let inList = false;
  let listTag = "ul";
  let inTable = false;
  let tableRows = [];

  function flushList() {
    if (inList) {
      out.push(`</${listTag}>`);
      inList = false;
    }
  }

  function flushTable() {
    if (!inTable || tableRows.length === 0) {
      inTable = false;
      tableRows = [];
      return;
    }
    const headerCells = tableRows[0];
    const bodyRows = tableRows.slice(2); // skip separator row
    let html = "<table><thead><tr>";
    for (const c of headerCells) html += `<th>${renderInline(c, projectId)}</th>`;
    html += "</tr></thead><tbody>";
    for (const row of bodyRows) {
      html += "<tr>";
      for (const c of row) html += `<td>${renderInline(c, projectId)}</td>`;
      html += "</tr>";
    }
    html += "</tbody></table>";
    out.push(html);
    inTable = false;
    tableRows = [];
  }

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    // Fenced code blocks
    if (trimmed.startsWith("```")) {
      flushList();
      flushTable();
      if (!inCode) {
        inCode = true;
        codeLines = [];
      } else {
        out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        inCode = false;
        codeLines = [];
      }
      continue;
    }
    if (inCode) {
      codeLines.push(rawLine);
      continue;
    }

    // Markdown table detection
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      flushList();
      const cells = trimmed.slice(1, -1).split("|").map((c) => c.trim());
      if (!inTable) {
        const nextLine = (lines[i + 1] || "").trim();
        if (/^\|[\s:|-]+\|$/.test(nextLine)) {
          inTable = true;
          tableRows = [cells];
          continue;
        }
      } else {
        tableRows.push(cells);
        continue;
      }
    } else if (inTable) {
      flushTable();
    }

    if (!trimmed) {
      flushList();
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushList();
      out.push("<hr />");
      continue;
    }

    // Headings
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      flushList();
      const level = hMatch[1].length;
      out.push(`<h${level}>${renderInline(hMatch[2], projectId)}</h${level}>`);
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      flushList();
      const content = trimmed.replace(/^>\s?/, "");
      out.push(`<blockquote>${renderInline(content, projectId)}</blockquote>`);
      continue;
    }

    // Unordered list
    const ulMatch = rawLine.match(/^\s*[-*+]\s+(.+)$/);
    if (ulMatch) {
      if (!inList || listTag !== "ul") {
        flushList();
        listTag = "ul";
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${renderInline(ulMatch[1], projectId)}</li>`);
      continue;
    }

    // Ordered list
    const olMatch = rawLine.match(/^\s*\d+\.\s+(.+)$/);
    if (olMatch) {
      if (!inList || listTag !== "ol") {
        flushList();
        listTag = "ol";
        out.push("<ol>");
        inList = true;
      }
      out.push(`<li>${renderInline(olMatch[1], projectId)}</li>`);
      continue;
    }

    // Paragraph
    flushList();
    out.push(`<p>${renderInline(rawLine, projectId)}</p>`);
  }

  flushList();
  flushTable();
  if (inCode) {
    out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
  }

  return out.join("\n");
}
