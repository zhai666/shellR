// SSH 终端管理（xterm.js）
import { $, el, toast, loadJSON, saveJSON } from "./util.js";
import { api, listen } from "./api.js";
import { state } from "./state.js";

const TERM_DARK = {
  background: "#1e1f22",
  foreground: "#e8e8e8",
  cursor: "#4a9eff",
  cursorAccent: "#1e1f22",
  selectionBackground: "#4a9eff55",
  black: "#1e1f22",
  red: "#ef5350",
  green: "#4caf50",
  yellow: "#ffa726",
  blue: "#4a9eff",
  magenta: "#ab47bc",
  cyan: "#26c6da",
  white: "#e8e8e8",
  brightBlack: "#555555",
  brightRed: "#ef5350",
  brightGreen: "#4caf50",
  brightYellow: "#ffa726",
  brightBlue: "#4a9eff",
  brightMagenta: "#ab47bc",
  brightCyan: "#26c6da",
  brightWhite: "#ffffff",
};

const TERM_LIGHT = {
  background: "#ffffff",
  foreground: "#1f2328",
  cursor: "#0969da",
  cursorAccent: "#ffffff",
  selectionBackground: "#bfd8ff",
  black: "#24292f",
  red: "#cf222e",
  green: "#1a7f37",
  yellow: "#bf8700",
  blue: "#0969da",
  magenta: "#8250df",
  cyan: "#1b7c83",
  white: "#57606a",
  brightBlack: "#57606a",
  brightRed: "#a40e26",
  brightGreen: "#116329",
  brightYellow: "#7d4e00",
  brightBlue: "#0550ae",
  brightMagenta: "#6639ba",
  brightCyan: "#3192aa",
  brightWhite: "#8b949e",
};

// 根据主题名返回 xterm 配色
export function termTheme(name) {
  return name === "light" ? TERM_LIGHT : TERM_DARK;
}

// 当前主题（读取 html 的 data-theme）
export function currentThemeName() {
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

// 为会话创建终端并挂载到容器
export function createTerminal(sessionId, container) {
  container.innerHTML = "";
  const term = new window.Terminal({
    allowProposedApi: true,
    fontSize: 14,
    fontFamily: '"Cascadia Code", "Consolas", "Courier New", monospace',
    cursorBlink: true,
    theme: termTheme(currentThemeName()),
    scrollback: 5000,
    convertEol: false,
  });
  const fitAddon = new window.FitAddon.FitAddon();
  const searchAddon = new window.SearchAddon.SearchAddon();
  const webLinksAddon = new window.WebLinksAddon.WebLinksAddon();
  term.loadAddon(fitAddon);
  term.loadAddon(searchAddon);
  term.loadAddon(webLinksAddon);
  term.open(container);
  try { fitAddon.fit(); } catch {}

  // 终端输入 -> 后端
  term.onData((data) => {
    const bytes = new TextEncoder().encode(data);
    api.termInput(sessionId, Array.from(bytes)).catch(() => {});
  });

  // 尺寸变化 -> 后端
  const sendResize = () => {
    try {
      fitAddon.fit();
      api.termResize(sessionId, term.cols, term.rows).catch(() => {});
    } catch {}
  };
  const ro = new ResizeObserver(() => sendResize());
  ro.observe(container);
  window.addEventListener("resize", sendResize);

  // 右键菜单：复制/粘贴/清屏
  container.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const menu = $("#context-menu");
    menu.innerHTML = "";
    menu.style.display = "block";
    menu.style.left = e.clientX + "px";
    menu.style.top = e.clientY + "px";
    const selection = term.getSelection();
    const addItem = (label, fn) =>
      menu.appendChild(el("div", { class: "context-menu-item", onclick: () => { menu.style.display = "none"; fn(); } }, label));
    if (selection) {
      addItem("复制", () => { navigator.clipboard.writeText(selection); toast("已复制", "success"); });
    }
    addItem("粘贴", async () => {
      const text = await navigator.clipboard.readText();
      const bytes = new TextEncoder().encode(text);
      api.termInput(sessionId, Array.from(bytes)).catch(() => {});
    });
    addItem("全选", () => term.selectAll());
    addItem("清屏", () => term.clear());
    const hide = () => { menu.style.display = "none"; document.removeEventListener("click", hide); };
    setTimeout(() => document.addEventListener("click", hide), 0);
  });

  // 初始尺寸
  setTimeout(sendResize, 100);

  return { term, fitAddon, ro };
}

// 工作目录变化监听器（OSC 7）
let cwdListener = null;
export function setCwdListener(fn) {
  cwdListener = fn;
}

const OSC7_RE = /\x1b\]7;file:\/\/([^\x07\x1b]*)\x07/g;

// 写入终端输出（同时提取 OSC 7 工作目录）
export function writeTermData(sessionId, data) {
  const sess = state.sessions[sessionId];
  if (!sess || !sess.term) return;
  if (cwdListener) {
    OSC7_RE.lastIndex = 0;
    let m;
    while ((m = OSC7_RE.exec(data)) !== null) {
      const p = m[1];
      if (p) cwdListener(sessionId, p);
    }
  }
  // 去掉 OSC 序列后再写入，避免 BEL 等副作用
  OSC7_RE.lastIndex = 0;
  sess.term.write(data.replace(OSC7_RE, ""));
}

// 更新会话状态点
export function setSessionStatus(sessionId, status, message) {
  const sess = state.sessions[sessionId];
  if (sess) {
    sess.status = status;
    if (message) sess.errorMessage = message;
  }
  // 更新标签状态点
  const tab = state.tabs.find((t) => t.sessionId === sessionId);
  if (tab) {
    const dot = $(`.tab[data-tab-id="${tab.id}"] .status-dot`);
    if (dot) {
      dot.className = "status-dot " + (status === "connected" ? "connected" : status === "error" ? "error" : status === "connecting" ? "connecting" : "off");
      if (message) dot.title = message;
    }
  }
}

// ---------- 命令输入栏 ----------

let cmdHistoryIndex = -1;

export function initCmdBar(getActiveSessionId) {
  const input = $("#cmd-input");
  const history = loadJSON("newshell.cmdHistory", []);
  state.cmdHistory = history;

  const send = () => {
    const sid = getActiveSessionId();
    if (!sid) { toast("没有活动会话", "error"); return; }
    const cmd = input.value;
    if (!cmd.trim()) return;
    const bytes = new TextEncoder().encode(cmd + "\n");
    api.termInput(sid, Array.from(bytes)).catch(() => {});
    // 记录历史
    state.cmdHistory.unshift(cmd);
    state.cmdHistory = state.cmdHistory.slice(0, 200);
    saveJSON("newshell.cmdHistory", state.cmdHistory);
    cmdHistoryIndex = -1;
    input.value = "";
  };

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      send();
    } else if (e.key === "Escape") {
      input.value = "";
      cmdHistoryIndex = -1;
    } else if (e.key === "ArrowUp" && e.altKey) {
      e.preventDefault();
      if (state.cmdHistory.length) {
        cmdHistoryIndex = Math.min(cmdHistoryIndex + 1, state.cmdHistory.length - 1);
        input.value = state.cmdHistory[cmdHistoryIndex];
      }
    } else if (e.key === "ArrowDown" && e.altKey) {
      e.preventDefault();
      cmdHistoryIndex = Math.max(cmdHistoryIndex - 1, -1);
      input.value = cmdHistoryIndex >= 0 ? state.cmdHistory[cmdHistoryIndex] : "";
    } else if (e.key === "Tab") {
      e.preventDefault();
      // 简单历史补全
      const prefix = input.value;
      if (prefix) {
        const match = state.cmdHistory.find((h) => h.startsWith(prefix) && h !== prefix);
        if (match) input.value = match;
      }
    }
  });

  $("#cmd-send-btn").addEventListener("click", send);
  $("#cmd-history-btn").addEventListener("click", () => showHistory(getActiveSessionId));
}

function showHistory(getActiveSessionId) {
  const overlay = el("div", { class: "modal-overlay" });
  const listEl = el("div", { style: { maxHeight: "50vh", overflowY: "auto" } });
  if (!state.cmdHistory.length) {
    listEl.appendChild(el("div", { style: { color: "var(--text-faint)", padding: "12px" } }, "暂无命令历史"));
  }
  for (const cmd of state.cmdHistory) {
    listEl.appendChild(el("div", {
      class: "qc-item",
      style: { fontFamily: "Consolas, monospace" },
      onclick: () => {
        overlay.remove();
        $("#cmd-input").value = cmd;
        $("#cmd-input").focus();
      },
    }, cmd));
  }
  const modal = el("div", { class: "modal" }, [
    el("div", { class: "modal-header" }, [
      el("span", {}, "命令历史"),
      el("span", { class: "modal-close", onclick: () => overlay.remove() }, "✕"),
    ]),
    el("div", { class: "modal-body" }, listEl),
  ]);
  overlay.appendChild(modal);
  $("#modal-root").appendChild(overlay);
}

// 双击 Ctrl 切换命令栏显示（在 main.js 中调用）
export function toggleCmdBar() {
  const bar = $("#cmd-bar");
  bar.style.display = bar.style.display === "none" ? "" : "none";
}