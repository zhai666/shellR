// 通用工具函数

export function $(sel, root = document) {
  return root.querySelector(sel);
}
export function $$(sel, root = document) {
  return Array.from(root.querySelectorAll(sel));
}

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(node.style, v);
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (v !== null && v !== undefined) node.setAttribute(k, v);
  }
  for (const c of [].concat(children)) {
    if (c == null) continue;
    if (typeof c === "string") {
      if (c.trim().startsWith("<")) {
        // HTML/SVG 字符串：解析为元素后追加
        const tmp = document.createElement("template");
        tmp.innerHTML = c;
        node.appendChild(tmp.content);
      } else {
        node.appendChild(document.createTextNode(c));
      }
    } else {
      node.appendChild(c);
    }
  }
  return node;
}

export function formatSize(bytes) {
  if (bytes == null || isNaN(bytes)) return "-";
  if (bytes < 1024) return bytes + " B";
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2) + " " + units[i];
}

export function formatRate(bytesPerSec) {
  if (bytesPerSec == null || isNaN(bytesPerSec) || bytesPerSec < 0) return "0 B/s";
  return formatSize(bytesPerSec) + "/s";
}

export function formatTime(unixSec) {
  if (!unixSec) return "-";
  const d = new Date(unixSec * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function formatUptime(seconds) {
  if (!seconds && seconds !== 0) return "-";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}天 ${h}小时`;
  if (h > 0) return `${h}小时 ${m}分`;
  return `${m}分`;
}

// 权限位转 rwx 字符串（mode 为低 12 位或完整位）
export function modeToRwx(mode) {
  const perms = mode & 0o777;
  const special = mode & 0o7000;
  let s = "";
  s += perms & 0o400 ? "r" : "-";
  s += perms & 0o200 ? "w" : "-";
  s += perms & 0o100 ? (special & 0o400 ? "s" : "x") : (special & 0o400 ? "S" : "-");
  s += perms & 0o040 ? "r" : "-";
  s += perms & 0o020 ? "w" : "-";
  s += perms & 0o010 ? (special & 0o200 ? "s" : "x") : (special & 0o200 ? "S" : "-");
  s += perms & 0o004 ? "r" : "-";
  s += perms & 0o002 ? "w" : "-";
  s += perms & 0o001 ? (special & 0o100 ? "t" : "x") : (special & 0o100 ? "T" : "-");
  return s;
}

export function rwxToMode(rwx) {
  let mode = 0;
  if (rwx[0] === "r") mode |= 0o400;
  if (rwx[1] === "w") mode |= 0o200;
  if (rwx[2] === "x" || rwx[2] === "s") mode |= 0o100;
  if (rwx[3] === "r") mode |= 0o040;
  if (rwx[4] === "w") mode |= 0o020;
  if (rwx[5] === "x" || rwx[5] === "s") mode |= 0o010;
  if (rwx[6] === "r") mode |= 0o004;
  if (rwx[7] === "w") mode |= 0o002;
  if (rwx[8] === "x" || rwx[8] === "t") mode |= 0o001;
  return mode;
}

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

let toastId = 0;
export function toast(message, type = "info", duration = 3000) {
  const root = $("#toast-root");
  const node = el("div", { class: `toast ${type}` }, message);
  root.appendChild(node);
  const id = ++toastId;
  setTimeout(() => {
    node.style.opacity = "0";
    node.style.transition = "opacity 0.3s";
    setTimeout(() => node.remove(), 300);
  }, duration);
  return id;
}

export function confirmDialog(message, title = "确认") {
  return new Promise((resolve) => {
    const overlay = el("div", { class: "modal-overlay" });
    const modal = el("div", { class: "modal" }, [
      el("div", { class: "modal-header" }, [
        el("span", {}, title),
        el("span", { class: "modal-close", onclick: () => { overlay.remove(); resolve(false); } }, "✕"),
      ]),
      el("div", { class: "modal-body" }, message),
      el("div", { class: "modal-footer" }, [
        el("button", { class: "btn", onclick: () => { overlay.remove(); resolve(false); } }, "取消"),
        el("button", {
          class: "btn btn-primary",
          onclick: () => { overlay.remove(); resolve(true); },
        }, "确定"),
      ]),
    ]);
    overlay.appendChild(modal);
    $("#modal-root").appendChild(overlay);
  });
}

export function promptDialog(label, defaultValue = "", title = "输入") {
  return new Promise((resolve) => {
    const input = el("input", { type: "text", value: defaultValue });
    const overlay = el("div", { class: "modal-overlay" });
    const modal = el("div", { class: "modal" }, [
      el("div", { class: "modal-header" }, [
        el("span", {}, title),
        el("span", { class: "modal-close", onclick: () => { overlay.remove(); resolve(null); } }, "✕"),
      ]),
      el("div", { class: "modal-body" }, [
        el("div", { class: "form-row" }, [el("label", {}, label), input]),
      ]),
      el("div", { class: "modal-footer" }, [
        el("button", { class: "btn", onclick: () => { overlay.remove(); resolve(null); } }, "取消"),
        el("button", {
          class: "btn btn-primary",
          onclick: () => { overlay.remove(); resolve(input.value); },
        }, "确定"),
      ]),
    ]);
    overlay.appendChild(modal);
    $("#modal-root").appendChild(overlay);
    input.focus();
    input.select();
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { overlay.remove(); resolve(input.value); }
      if (e.key === "Escape") { overlay.remove(); resolve(null); }
    });
  });
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// 本地存储的 JSON 读写
export function loadJSON(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v ? JSON.parse(v) : fallback;
  } catch {
    return fallback;
  }
}
export function saveJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}