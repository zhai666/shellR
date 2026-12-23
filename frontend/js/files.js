// SFTP 文件管理面板
import { $, $$, el, toast, confirmDialog, promptDialog, formatSize, formatTime, modeToRwx, rwxToMode, loadJSON, saveJSON, uid } from "./util.js";
import { api, listen } from "./api.js";
import { state } from "./state.js";
import { svg } from "./icons.js";

let getActiveSessionId = () => null;
let transferSeq = 0;
const transfers = {};

export function initFiles(getSessionId) {
  getActiveSessionId = getSessionId;
  $("#file-up").addEventListener("click", goUp);
  $("#file-refresh").addEventListener("click", () => refresh());
  $("#file-goto").addEventListener("click", gotoPath);
  $("#file-path").addEventListener("keydown", (e) => { if (e.key === "Enter") gotoPath(); });
  $("#file-upload").addEventListener("click", uploadFiles);
  $("#file-download").addEventListener("click", downloadSelected);
  $("#file-mkdir").addEventListener("click", mkdirPrompt);
  $("#file-rename").addEventListener("click", renameSelected);
  $("#file-delete").addEventListener("click", deleteSelected);
  $("#file-chmod").addEventListener("click", chmodSelected);
  $("#file-show-hidden").addEventListener("change", (e) => {
    state.fileState.showHidden = e.target.checked;
    refresh();
  });
  for (const th of $$(".file-table th.sortable")) {
    th.addEventListener("click", () => {
      const key = th.dataset.sort;
      if (state.fileState.sortKey === key) state.fileState.sortAsc = !state.fileState.sortAsc;
      else { state.fileState.sortKey = key; state.fileState.sortAsc = true; }
      renderFileList();
    });
  }
  for (const btn of $$(".bottom-tab")) {
    btn.addEventListener("click", () => {
      for (const b of $$(".bottom-tab")) b.classList.toggle("active", b === btn);
      const target = btn.dataset.btab;
      $("#panel-files").style.display = target === "files" ? "" : "none";
      $("#panel-commands").style.display = target === "commands" ? "" : "none";
    });
  }
  $("#btn-toggle-bottom").addEventListener("click", () => {
    $("#bottom-panel").classList.toggle("collapsed");
  });
  listen("transfer", (evt) => {
    const { taskId, transferred, total, status, error } = evt.payload || {};
    const t = transfers[taskId];
    if (!t) return;
    t.transferred = transferred;
    t.total = total;
    t.status = status;
    if (error) t.error = error;
    renderTransfers();
    if (status === "done" || status === "failed" || status === "cancelled") {
      setTimeout(() => {
        delete transfers[taskId];
        renderTransfers();
        if (status === "done") refresh();
      }, 2500);
    }
  });
  listen("download-result", async (evt) => {
    const { taskId, data, error } = evt.payload || {};
    const t = transfers[taskId];
    if (!t) return;
    if (error) {
      t.status = "failed";
      t.error = error;
      renderTransfers();
      toast("下载失败: " + error, "error");
      return;
    }
    try {
      await api.writeLocalFileB64(t.localPath, data);
      t.status = "done";
      renderTransfers();
      toast("已下载: " + t.name, "success");
    } catch (e) {
      t.status = "failed";
      t.error = String(e);
      renderTransfers();
    }
    setTimeout(() => { delete transfers[taskId]; renderTransfers(); }, 2500);
  });
}

export async function openDirectory(path) {
  state.fileState.path = path;
  state.fileState.selected.clear();
  $("#file-path").value = path;
  await refresh();
}

export async function refresh() {
  const sid = getActiveSessionId();
  if (!sid) return;
  const path = state.fileState.path || "~";
  $("#file-status").textContent = "加载中: " + path;
  try {
    let entries = await api.sftpList(sid, path);
    if (!state.fileState.showHidden) entries = entries.filter((e) => !e.name.startsWith("."));
    state.fileState.entries = entries;
    state.fileState.path = path;
    $("#file-path").value = path;
    renderFileList();
    $("#file-status").textContent = entries.length + " 项";
  } catch (e) {
    $("#file-status").textContent = "错误: " + e;
    toast("目录加载失败: " + e, "error");
  }
}

function goUp() {
  const p = (state.fileState.path || "/").replace(/\/+$/, "");
  const idx = p.lastIndexOf("/");
  if (idx > 0) openDirectory(p.slice(0, idx) || "/");
  else if (idx === 0) openDirectory("/");
}

async function gotoPath() {
  const p = $("#file-path").value.trim();
  if (!p) return;
  try { await openDirectory(p); } catch { toast("路径不存在或无权限", "error"); }
}

function sortedEntries() {
  const { entries, sortKey, sortAsc } = state.fileState;
  const dirFirst = (a, b) => (a.is_dir === b.is_dir ? 0 : a.is_dir ? -1 : 1);
  const cmp = (a, b) => {
    if (sortKey === "name") return a.name.localeCompare(b.name, "zh", { numeric: true });
    if (sortKey === "size") return a.size - b.size;
    if (sortKey === "modified") return a.modified - b.modified;
    return 0;
  };
  const sorted = [...entries].sort((a, b) => dirFirst(a, b) || cmp(a, b));
  return sortAsc ? sorted : sorted.reverse();
}

function renderFileList() {
  const tbody = $("#file-tbody");
  tbody.innerHTML = "";
  const entries = sortedEntries();
  for (const th of $$(".file-table th.sortable")) {
    th.classList.remove("sort-asc", "sort-desc");
    if (th.dataset.sort === state.fileState.sortKey) {
      th.classList.add(state.fileState.sortAsc ? "sort-asc" : "sort-desc");
    }
  }
  for (const entry of entries) {
    const tr = el("tr", { dataset: { path: entry.path } });
    if (state.fileState.selected.has(entry.path)) tr.classList.add("selected");
    const icon = entry.is_dir ? svg("folder") : entry.is_link ? svg("link") : fileIcon(entry.name);
    tr.appendChild(el("td", {}, [
      el("div", { class: "file-name-cell" }, [
        el("span", { class: "file-icon" }, icon),
        el("span", {}, entry.name + (entry.is_dir ? "/" : "")),
      ]),
    ]));
    tr.appendChild(el("td", { class: "file-size" }, entry.is_dir ? "-" : formatSize(entry.size)));
    tr.appendChild(el("td", { class: "file-time" }, formatTime(entry.modified)));
    tr.appendChild(el("td", { class: "file-perm" }, modeToRwx(entry.mode)));
    tr.appendChild(el("td", { class: "file-owner" }, (entry.user || entry.uid) + "/" + (entry.group || entry.gid)));
    tr.addEventListener("click", (e) => {
      if (e.ctrlKey || e.metaKey) {
        if (state.fileState.selected.has(entry.path)) state.fileState.selected.delete(entry.path);
        else state.fileState.selected.add(entry.path);
      } else {
        state.fileState.selected.clear();
        state.fileState.selected.add(entry.path);
      }
      renderFileList();
    });
    tr.addEventListener("dblclick", () => {
      if (entry.is_dir) openDirectory(entry.path);
      else openEditor(entry);
    });
    tr.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (!state.fileState.selected.has(entry.path)) {
        state.fileState.selected.clear();
        state.fileState.selected.add(entry.path);
        renderFileList();
      }
      showFileMenu(e, entry);
    });
    tbody.appendChild(tr);
  }
}

function fileIcon(name) {
  const ext = name.split(".").pop().toLowerCase();
  const code = ["js","ts","jsx","tsx","py","rs","go","java","c","cpp","h","hpp","rb","sh","bash","zsh","json","yaml","yml","xml","toml","html","htm","css","sql","conf","ini","env","properties"];
  const image = ["png","jpg","jpeg","gif","svg","webp","bmp","ico"];
  const archive = ["zip","tar","gz","bz2","xz","rar","7z","tgz"];
  if (image.includes(ext)) return svg("fileImage");
  if (archive.includes(ext)) return svg("fileArchive");
  if (code.includes(ext)) return svg("fileCode");
  return svg("fileText");
}

function showFileMenu(e, entry) {
  const menu = $("#context-menu");
  menu.innerHTML = "";
  menu.style.display = "block";
  menu.style.left = e.clientX + "px";
  menu.style.top = e.clientY + "px";
  const addItem = (label, fn, danger) =>
    menu.appendChild(el("div", {
      class: "context-menu-item" + (danger ? " danger" : ""),
      onclick: () => { menu.style.display = "none"; fn(); },
    }, label));
  const addSep = () => menu.appendChild(el("div", { class: "context-menu-sep" }));
  if (entry.is_dir) addItem("打开", () => openDirectory(entry.path));
  else addItem("编辑", () => openEditor(entry));
  addItem("下载", () => downloadSelected());
  addSep();
  addItem("重命名 (F2)", renameSelected);
  addItem("权限", chmodSelected);
  addItem("复制路径", () => { navigator.clipboard.writeText(entry.path); toast("路径已复制", "success"); });
  addSep();
  addItem("删除", deleteSelected, true);
  const hide = () => { menu.style.display = "none"; document.removeEventListener("click", hide); };
  setTimeout(() => document.addEventListener("click", hide), 0);
}

export function initFileKeys() {
  document.addEventListener("keydown", (e) => {
    const active = document.activeElement;
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) return;
    if (!getActiveSessionId()) return;
    if (e.key === "F2") { e.preventDefault(); renameSelected(); }
    else if (e.key === "Delete") { e.preventDefault(); deleteSelected(); }
    else if (e.key === "F5") { e.preventDefault(); refresh(); }
    else if (e.key === "Backspace") { e.preventDefault(); goUp(); }
  });
}

function selectedPaths() { return Array.from(state.fileState.selected); }

async function mkdirPrompt() {
  const sid = getActiveSessionId();
  if (!sid) return;
  const name = await promptDialog("文件夹名称", "", "新建文件夹");
  if (!name) return;
  try {
    await api.sftpMkdir(sid, joinRemote(state.fileState.path, name));
    await refresh();
    toast("文件夹已创建", "success");
  } catch (e) { toast("创建失败: " + e, "error"); }
}

async function renameSelected() {
  const sid = getActiveSessionId();
  const paths = selectedPaths();
  if (!sid || paths.length !== 1) { toast("请选择单个文件", "error"); return; }
  const oldPath = paths[0];
  const entry = state.fileState.entries.find((e) => e.path === oldPath);
  const newBase = await promptDialog("新名称", entry ? entry.name : "", "重命名");
  if (!newBase || newBase === (entry && entry.name)) return;
  const dir = oldPath.slice(0, oldPath.lastIndexOf("/")) || "";
  try {
    await api.sftpRename(sid, oldPath, joinRemote(dir, newBase));
    await refresh();
    toast("重命名成功", "success");
  } catch (e) { toast("重命名失败: " + e, "error"); }
}

async function deleteSelected() {
  const sid = getActiveSessionId();
  const paths = selectedPaths();
  if (!sid || !paths.length) { toast("请选择要删除的项", "error"); return; }
  const hasDir = paths.some((p) => {
    const e = state.fileState.entries.find((x) => x.path === p);
    return e && e.is_dir;
  });
  const msg = paths.length === 1 ? "删除「" + paths[0] + "」？" : "删除选中的 " + paths.length + " 项？";
  if (!(await confirmDialog(msg + (hasDir ? "（目录将递归删除）" : "")))) return;
  let ok = 0, fail = 0;
  for (const p of paths) {
    const entry = state.fileState.entries.find((e) => e.path === p);
    try { await api.sftpRemove(sid, p, !!(entry && entry.is_dir)); ok++; } catch { fail++; }
  }
  await refresh();
  toast("删除完成: " + ok + " 成功" + (fail ? ", " + fail + " 失败" : ""), fail ? "error" : "success");
}

async function chmodSelected() {
  const sid = getActiveSessionId();
  const paths = selectedPaths();
  if (!sid || paths.length !== 1) { toast("请选择单个文件", "error"); return; }
  const entry = state.fileState.entries.find((e) => e.path === paths[0]);
  const current = entry ? modeToRwx(entry.mode) : "rwxr-xr-x";
  const input = await promptDialog("权限（rwxrwxrwx 或八进制如 755）", current, "修改权限");
  if (!input) return;
  let mode;
  if (/^[0-7]{3,4}$/.test(input.trim())) mode = parseInt(input.trim(), 8);
  else if (input.trim().length >= 9) mode = rwxToMode(input.trim());
  else { toast("权限格式无效", "error"); return; }
  try {
    await api.sftpChmod(sid, paths[0], mode);
    await refresh();
    toast("权限已修改", "success");
  } catch (e) { toast("权限修改失败: " + e, "error"); }
}

function joinRemote(dir, name) {
  if (!dir || dir === "~") return name.startsWith("/") ? name : "~/" + name;
  return dir.endsWith("/") ? dir + name : dir + "/" + name;
}

async function uploadFiles() {
  const sid = getActiveSessionId();
  if (!sid) { toast("没有活动会话", "error"); return; }
  const paths = await api.pickFiles();
  if (!paths || !paths.length) return;
  const remoteDir = state.fileState.path || "~";
  const files = [];
  for (const p of paths) {
    const isDir = await api.localIsDir(p);
    if (isDir) await collectLocalDir(sid, p, remoteDir, files);
    else files.push({ localPath: p, remotePath: joinRemote(remoteDir, baseName(p)) });
  }
  if (!files.length) { toast("没有可上传的文件", "error"); return; }
  for (const f of files) await uploadOneFile(sid, f.localPath, f.remotePath);
}

async function collectLocalDir(sid, localDir, remoteBase, out) {
  const entries = await api.localListDir(localDir);
  for (const e of entries) {
    const rel = e.path.slice(localDir.length).replace(/^[/\\]/, "");
    const remotePath = joinRemote(remoteBase, rel);
    if (e.is_dir) {
      try { await api.sftpMkdir(sid, remotePath); } catch {}
      await collectLocalDir(sid, e.path, remotePath, out);
    } else {
      out.push({ localPath: e.path, remotePath });
    }
  }
}

async function uploadOneFile(sid, localPath, remotePath) {
  const taskId = "up-" + ++transferSeq + "-" + uid();
  const name = baseName(localPath);
  transfers[taskId] = { name, direction: "upload", total: 0, transferred: 0, status: "running" };
  renderTransfers();
  try {
    const b64 = await api.readLocalFileB64(localPath);
    await api.uploadStart(sid, taskId, remotePath, [b64]);
  } catch (e) {
    transfers[taskId].status = "failed";
    transfers[taskId].error = String(e);
    renderTransfers();
    toast("上传失败 " + name + ": " + e, "error");
  }
}

async function downloadSelected() {
  const sid = getActiveSessionId();
  const paths = selectedPaths();
  if (!sid || !paths.length) { toast("请选择要下载的文件", "error"); return; }
  const downloadDir = loadJSON("newshell.downloadDir", "");
  for (const p of paths) {
    const entry = state.fileState.entries.find((e) => e.path === p);
    if (entry && entry.is_dir) await downloadDir(sid, entry, downloadDir);
    else await downloadFile(sid, p, entry ? entry.name : baseName(p), downloadDir);
  }
}

async function downloadFile(sid, remotePath, name, localDir) {
  let targetDir = localDir;
  if (!targetDir) {
    const picked = await api.pickSave(name);
    if (!picked) return;
    const sep = picked.includes("\\") ? "\\" : "/";
    targetDir = picked.includes(sep) ? picked.slice(0, picked.lastIndexOf(sep)) : ".";
    saveJSON("newshell.downloadDir", targetDir);
  }
  const localPath = joinLocal(targetDir, name);
  const taskId = "down-" + ++transferSeq + "-" + uid();
  transfers[taskId] = { name, direction: "download", total: 0, transferred: 0, status: "running", localPath };
  renderTransfers();
  try { await api.downloadStart(sid, taskId, remotePath); }
  catch (e) {
    transfers[taskId].status = "failed";
    transfers[taskId].error = String(e);
    renderTransfers();
  }
}

async function downloadDir(sid, entry, localDir) {
  let targetRoot = localDir;
  if (!targetRoot) {
    const picked = await api.pickFolder();
    if (!picked) return;
    targetRoot = picked;
    saveJSON("newshell.downloadDir", targetRoot);
  }
  await walkRemoteAndDownload(sid, entry.path, joinLocal(targetRoot, entry.name));
}

async function walkRemoteAndDownload(sid, remotePath, localPath) {
  let entries;
  try { entries = await api.sftpList(sid, remotePath); }
  catch (e) { toast("目录读取失败: " + e, "error"); return; }
  for (const e of entries) {
    const lp = joinLocal(localPath, e.name);
    if (e.is_dir) {
      await walkRemoteAndDownload(sid, e.path, lp);
    } else {
      const taskId = "down-" + ++transferSeq + "-" + uid();
      transfers[taskId] = { name: e.name, direction: "download", total: 0, transferred: 0, status: "running", localPath: lp };
      renderTransfers();
      try { await api.downloadStart(sid, taskId, e.path); }
      catch (err) {
        transfers[taskId].status = "failed";
        transfers[taskId].error = String(err);
        renderTransfers();
      }
    }
  }
}

function joinLocal(dir, name) {
  const sep = dir.includes("\\") ? "\\" : "/";
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

function baseName(p) {
  const parts = p.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || p;
}

function renderTransfers() {
  const bar = $("#transfer-bar");
  const keys = Object.keys(transfers);
  if (!keys.length) { bar.style.display = "none"; bar.innerHTML = ""; return; }
  bar.style.display = "";
  bar.innerHTML = "";
  for (const taskId of keys) {
    const t = transfers[taskId];
    const pct = t.total > 0 ? Math.min(100, Math.round((t.transferred / t.total) * 100)) : 0;
    const statusText = t.status === "done" ? "完成" : t.status === "failed" ? "失败" : t.status === "cancelled" ? "已取消" : pct + "%";
    const fillClass = t.status === "done" ? "done" : t.status === "failed" ? "failed" : "";
    bar.appendChild(el("div", { class: "transfer-item" }, [
      el("span", {}, t.direction === "upload" ? "⬆" : "⬇"),
      el("span", { class: "transfer-name", title: t.name }, t.name),
      el("div", { class: "transfer-progress" }, [
        el("div", { class: "transfer-progress-fill " + fillClass, style: { width: pct + "%" } }),
      ]),
      el("span", { class: "transfer-pct" }, statusText),
      t.status === "running"
        ? el("span", {
            class: "transfer-cancel", title: "取消",
            onclick: () => { if (t.direction === "upload") api.uploadCancel(taskId); else api.downloadCancel(taskId); },
          }, "✕")
        : el("span", {}),
    ]));
  }
}

const TEXT_EXTS = new Set([
  "txt", "md", "log", "sh", "bash", "zsh", "conf", "config", "ini", "yaml", "yml",
  "json", "xml", "html", "htm", "css", "js", "ts", "jsx", "tsx", "py", "rb", "go",
  "rs", "java", "c", "cpp", "h", "hpp", "cs", "php", "sql", "csv", "env", "properties",
  "toml", "gitignore", "dockerfile", "makefile", "service", "socket", "timer",
]);
const MAX_EDIT_SIZE = 5 * 1024 * 1024;

async function openEditor(entry) {
  const sid = getActiveSessionId();
  if (!sid) return;
  if (entry.size > MAX_EDIT_SIZE) { toast("文件过大（>5MB），建议下载后编辑", "error"); return; }
  try {
    const content = await api.sftpReadFile(sid, entry.path);
    if (content.includes("\u0000")) { toast("二进制文件，无法在编辑器中打开", "error"); return; }
    showEditor(sid, entry, content);
  } catch (e) { toast("读取失败: " + e, "error"); }
}

function showEditor(sid, entry, content) {
  const textarea = el("textarea", { class: "editor-textarea", spellcheck: "false" });
  textarea.value = content;
  let dirty = false;
  textarea.addEventListener("input", () => { dirty = true; });
  const save = async () => {
    try {
      await api.sftpWriteFile(sid, entry.path, textarea.value);
      dirty = false;
      toast("已保存并回传", "success");
      refresh();
    } catch (e) { toast("保存失败: " + e, "error"); }
  };
  const tryClose = async () => {
    if (dirty && !(await confirmDialog("有未保存的修改，确定关闭？"))) return;
    overlay.remove();
  };
  const overlay = el("div", { class: "modal-overlay editor-modal" });
  const modal = el("div", { class: "modal" }, [
    el("div", { class: "modal-header" }, [
      el("span", {}, "编辑: " + entry.path),
      el("span", { class: "modal-close", onclick: tryClose }, "✕"),
    ]),
    el("div", { class: "modal-body", style: { flex: "1", padding: "0", display: "flex" } }, textarea),
    el("div", { class: "modal-footer" }, [
      el("span", { style: { marginRight: "auto", color: "var(--text-faint)", fontSize: "11px" } }, "Ctrl+S 保存"),
      el("button", { class: "btn", onclick: tryClose }, "关闭"),
      el("button", { class: "btn btn-primary", onclick: save }, "保存"),
    ]),
  ]);
  overlay.appendChild(modal);
  $("#modal-root").appendChild(overlay);
  textarea.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); save(); }
  });
  textarea.focus();
}
