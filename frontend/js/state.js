// 全局应用状态
export const state = {
  connections: [],   // Connection[]
  folders: [],       // Folder[]
  sessions: {},      // sessionId -> { tabId, conn, term, fitAddon, status }
  tabs: [],          // [{ id, type: 'home'|'session', sessionId?, connId?, title }]
  activeTabId: null,
  // 当前会话的文件面板状态
  fileState: {
    path: "/",
    entries: [],
    selected: new Set(),
    sortKey: "name",
    sortAsc: true,
    showHidden: false,
  },
  // 监控数据
  monitor: {
    sessionId: null,
    samples: [],       // 环形缓冲
    maxSamples: 90,
    staticInfo: null,
    latest: null,
  },
  // 快捷命令（localStorage 持久化）
  quickCommands: null, // { groups: [{id, name, commands: [{id, name, cmd}]}] }
  // 命令历史
  cmdHistory: [],
  // 下载目录
  downloadDir: "",
};

export function getSessionByTab(tabId) {
  const tab = state.tabs.find((t) => t.id === tabId);
  if (!tab || !tab.sessionId) return null;
  return state.sessions[tab.sessionId] || null;
}

export function getActiveSession() {
  return getSessionByTab(state.activeTabId);
}