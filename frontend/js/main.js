// 应用入口：整合各模块、标签页与会话管理
import { $, el, toast } from "./util.js";
import { api, listen } from "./api.js";
import { state } from "./state.js";
import { initConnections, reloadConnections, addToQuick } from "./connections.js";
import { createTerminal, writeTermData, setSessionStatus, initCmdBar, toggleCmdBar, setCwdListener, termTheme } from "./terminal.js";
import { initFiles, refresh, initFileKeys } from "./files.js";
import { initMonitor, resetMonitor, setMonitorSession, drawCharts } from "./monitor.js";
import { initQuickCommands } from "./quickcmds.js";
import { hydrateIcons, svg } from "./icons.js";

let tabSeq = 0;

function getActiveSessionId() {
  const tab = state.tabs.find((t) => t.id === state.activeTabId);
  return tab && tab.sessionId ? tab.sessionId : null;
}

// 应用主题：设置 data-theme、持久化、更新图标与所有终端配色
function applyTheme(name) {
  document.documentElement.setAttribute("data-theme", name);
  try { localStorage.setItem("newshell-theme", name); } catch {}
  const btn = $("#btn-theme");
  if (btn) btn.innerHTML = svg(name === "light" ? "moon" : "sun");
  for (const id in state.sessions) {
    const sess = state.sessions[id];
    if (sess.term) {
      sess.term.options.theme = termTheme(name);
      try { sess.term.refresh(0, sess.term.rows - 1); } catch {}
    }
  }
  try { drawCharts(); } catch {}
}

function initTheme() {
  let saved = "dark";
  try { saved = localStorage.getItem("newshell-theme") || "dark"; } catch {}
  applyTheme(saved === "light" ? "light" : "dark");
  $("#btn-theme").addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
    applyTheme(cur === "light" ? "dark" : "light");
  });
}

async function main() {
  initConnections(connectTo);
  initCmdBar(getActiveSessionId);
  initFiles(getActiveSessionId);
  initFileKeys();
  initMonitor();
  initQuickCommands(getActiveSessionId);

  // 填充静态 HTML 按钮的 SVG 图标
  hydrateIcons();
  initTheme();

  await reloadConnections();

  addTab({ type: "home", title: "首页" });

  $("#btn-new-tab").addEventListener("click", () => addTab({ type: "home", title: "首页" }));

  // 全局事件
  listen("term-data", (evt) => {
    writeTermData(evt.sessionId, evt.payload.data);
  });
  listen("session-status", (evt) => {
    const { sessionId } = evt;
    const { status, message } = evt.payload || {};
    setSessionStatus(sessionId, status, message);
    if (status === "connected") {
      onSessionConnected(sessionId);
    } else if (status === "error") {
      toast("连接失败: " + (message || "未知错误"), "error");
    }
  });

  initResizers();

  // 双击 Ctrl 切换命令栏
  let lastCtrl = 0;
  document.addEventListener("keydown", (e) => {
    if (e.key === "Control") {
      const now = Date.now();
      if (now - lastCtrl < 400) toggleCmdBar();
      lastCtrl = now;
    }
  });
}

// ---------- 标签页 ----------

function addTab({ type, title, sessionId, connId }) {
  const id = "tab-" + ++tabSeq;
  const tab = { id, type, title, sessionId: sessionId || null, connId: connId || null };
  state.tabs.push(tab);
  activateTab(id);
  return tab;
}

function renderTabs() {
  const tabsEl = $("#tabs");
  tabsEl.innerHTML = "";
  for (const tab of state.tabs) {
    const children = [];
    if (tab.type === "session") {
      children.push(el("span", { class: "status-dot off" }));
    }
    children.push(el("span", {}, tab.title));
    children.push(el("span", {
      class: "tab-close",
      onclick: (e) => { e.stopPropagation(); closeTab(tab.id); },
    }, "✕"));
    const tabEl = el("div", {
      class: "tab" + (tab.id === state.activeTabId ? " active" : ""),
      dataset: { tabId: tab.id },
      onclick: () => activateTab(tab.id),
    }, children);
    tabsEl.appendChild(tabEl);
  }
}

function activateTab(tabId) {
  state.activeTabId = tabId;
  const tab = state.tabs.find((t) => t.id === tabId);
  renderTabs();
  const isSession = !!(tab && tab.type === "session");
  $("#home-view").style.display = isSession ? "none" : "";
  $("#session-view").style.display = isSession ? "" : "none";
  showTerminal(isSession ? tab.sessionId : null);
  if (isSession && tab.sessionId) {
    setMonitorSession(tab.sessionId, state.sessions[tab.sessionId]?.conn?.host);
    refresh();
  } else {
    resetMonitor();
  }
}

function showTerminal(sessionId) {
  for (const div of document.querySelectorAll(".term-instance")) {
    div.style.display = sessionId && div.dataset.sessionId === sessionId ? "block" : "none";
  }
}

async function closeTab(tabId) {
  const idx = state.tabs.findIndex((t) => t.id === tabId);
  if (idx < 0) return;
  const tab = state.tabs[idx];
  if (tab.sessionId) {
    try { await api.disconnect(tab.sessionId); } catch {}
    const div = document.querySelector('.term-instance[data-session-id="' + tab.sessionId + '"]');
    if (div) div.remove();
    delete state.sessions[tab.sessionId];
  }
  state.tabs.splice(idx, 1);
  if (!state.tabs.length) {
    addTab({ type: "home", title: "首页" });
  } else if (state.activeTabId === tabId) {
    const next = state.tabs[Math.max(0, idx - 1)];
    activateTab(next.id);
  } else {
    renderTabs();
  }
}

// ---------- 连接 ----------

// 防抖刷新文件面板（终端 cd 跟随）
let refreshTimer = null;
function scheduleRefresh() {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    refresh();
  }, 400);
}

async function connectTo(conn) {
  addToQuick(conn);
  let sessionId;
  try {
    sessionId = await api.connectById(conn.id);
  } catch (e) {
    toast("连接失败: " + e, "error");
    return;
  }
  state.sessions[sessionId] = { id: sessionId, conn, status: "connecting" };

  // 创建终端容器（先创建并显示，保证 xterm 能正确计算尺寸）
  const termDiv = el("div", {
    class: "term-instance",
    dataset: { sessionId },
    style: { display: "block", height: "100%", width: "100%" },
  });
  $("#terminal-container").appendChild(termDiv);

  const tab = addTab({ type: "session", title: conn.name || conn.host, sessionId, connId: conn.id });
  showTerminal(sessionId);

  const { term, fitAddon } = createTerminal(sessionId, termDiv);
  const sess = state.sessions[sessionId];
  sess.term = term;
  sess.fitAddon = fitAddon;
  sess.termDiv = termDiv;

  // 终端 cd 时同步文件面板目录
  setCwdListener((sid, path) => {
    if (sid !== getActiveSessionId()) return;
    if (path && path !== state.fileState.path) {
      state.fileState.path = path;
      scheduleRefresh();
    }
  });
}

async function onSessionConnected(sessionId) {
  const sess = state.sessions[sessionId];
  if (!sess) return;
  try {
    const home = await api.getHomeDir(sessionId);
    state.fileState.path = home || "~";
    await refresh();
  } catch {}
  setMonitorSession(sessionId, sess.conn.host);
}

// ---------- 分栏调整 ----------

function initResizers() {
  makeResizer($("#sidebar-resizer"), $("#sidebar"), "width", false);
  makeResizer($("#monitor-resizer"), $("#monitor"), "width", true);
  // 底部面板锚定在底部：拖顶边向下应变矮，故不反转
  makeResizer($("#bottom-resizer"), $("#bottom-panel"), "height", false);
}

function makeResizer(handle, target, prop, invert) {
  if (!handle || !target) return;
  let startX = 0, startY = 0, startSize = 0;
  handle.addEventListener("mousedown", (e) => {
    e.preventDefault();
    startX = e.clientX;
    startY = e.clientY;
    startSize = prop === "width" ? target.offsetWidth : target.offsetHeight;
    handle.classList.add("dragging");
    const onMove = (ev) => {
      const delta = prop === "width" ? ev.clientX - startX : startY - ev.clientY;
      const sign = invert ? -1 : 1;
      const newSize = Math.max(prop === "width" ? 140 : 30, startSize + sign * delta);
      target.style[prop === "width" ? "width" : "height"] = newSize + "px";
    };
    const onUp = () => {
      handle.classList.remove("dragging");
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      // 触发终端重绘
      const sess = getActiveSessionId() && state.sessions[getActiveSessionId()];
      if (sess && sess.fitAddon) { try { sess.fitAddon.fit(); } catch {} }
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
}

main().catch((e) => {
  console.error(e);
  toast("初始化失败: " + e, "error");
});