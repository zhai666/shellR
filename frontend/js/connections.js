// 连接管理：树形展示、新建/编辑/删除、快速连接
import { $, el, uid, toast, confirmDialog, promptDialog, loadJSON, saveJSON } from "./util.js";
import { api } from "./api.js";
import { state } from "./state.js";
import { svg } from "./icons.js";

let onConnectCb = null;

export function initConnections(onConnect) {
  onConnectCb = onConnect;
  $("#btn-new-conn").addEventListener("click", () => openEditor(null, "root"));
  $("#btn-new-folder").addEventListener("click", () => newFolder("root"));
  $("#conn-search").addEventListener("input", renderTree);
  renderTree();
  renderQuickList();
}

export async function reloadConnections() {
  state.connections = await api.loadConnections();
  state.folders = await api.loadFolders();
  renderTree();
  renderQuickList();
}

function renderTree() {
  const tree = $("#conn-tree");
  tree.innerHTML = "";
  const filter = ($("#conn-search").value || "").trim().toLowerCase();

  const matchConn = (c) =>
    !filter ||
    c.name.toLowerCase().includes(filter) ||
    c.host.toLowerCase().includes(filter) ||
    c.user_name.toLowerCase().includes(filter);

  const folderContainsMatch = (folderId) => {
    const direct = state.connections.some((c) => c.parent_id === folderId && matchConn(c));
    if (direct) return true;
    return state.folders
      .filter((f) => f.parent_id === folderId)
      .some((sub) => folderContainsMatch(sub.id));
  };

  const connRow = (c, depth) => {
    const row = el("div", {
      class: "tree-conn",
      style: { paddingLeft: 6 + depth * 14 + "px" },
      title: c.user_name + "@" + c.host + ":" + c.port,
      onclick: () => onConnectCb && onConnectCb(c),
    }, [
      el("span", { class: "conn-icon" }, svg("server")),
      el("span", { class: "tree-conn-info" }, c.name || c.host),
      el("span", { class: "tree-conn-user", style: { marginLeft: "auto" } }, c.user_name),
      el("span", {
        class: "icon-btn", title: "编辑",
        onclick: (e) => { e.stopPropagation(); openEditor(c, c.parent_id || "root"); },
      }, "✎"),
    ]);
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      showConnMenu(e, c);
    });
    return row;
  };

  const renderFolder = (parentId, depth) => {
    const folders = state.folders
      .filter((f) => f.parent_id === parentId)
      .sort((a, b) => (a.order || 0) - (b.order || 0));
    for (const f of folders) {
      if (filter && !folderContainsMatch(f.id)) continue;
      const conns = state.connections
        .filter((c) => c.parent_id === f.id)
        .sort((a, b) => (a.order || 0) - (b.order || 0));
      const folderEl = el("div", { class: "tree-folder" });
      folderEl.appendChild(el("div", {
        class: "tree-folder-header",
        style: { paddingLeft: 6 + depth * 14 + "px" },
      }, [
        el("span", { class: "tree-folder-arrow" }, "▾"),
        el("span", {}, svg("folder") + " " + f.name),
        el("span", { style: { marginLeft: "auto", display: "flex", gap: "2px" } }, [
          el("span", {
            class: "icon-btn", title: "新建连接",
            onclick: (e) => { e.stopPropagation(); openEditor(null, f.id); },
          }, "＋"),
          el("span", {
            class: "icon-btn", title: "删除文件夹",
            onclick: async (e) => {
              e.stopPropagation();
              if (await confirmDialog("删除文件夹「" + f.name + "」及其中的连接？")) {
                await api.deleteFolder(f.id);
                await reloadConnections();
                toast("文件夹已删除", "success");
              }
            },
          }, svg("trash")),
        ]),
      ]));
      for (const c of conns) folderEl.appendChild(connRow(c, depth + 1));
      tree.appendChild(folderEl);
    }
  };

  renderFolder("root", 0);

  const rootConns = state.connections
    .filter((c) => !c.parent_id || c.parent_id === "root")
    .sort((a, b) => (a.order || 0) - (b.order || 0));
  if (rootConns.length || !filter) {
    const rootContainer = el("div", {});
    for (const c of rootConns) rootContainer.appendChild(connRow(c, 0));
    tree.appendChild(rootContainer);
  }

  if (!tree.children.length) {
    tree.appendChild(el("div", {
      style: { color: "var(--text-faint)", padding: "12px", textAlign: "center" },
    }, filter ? "无匹配连接" : "暂无连接，点击 ＋ 新建"));
  }
}

function showConnMenu(e, c) {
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
  addItem("连接", () => onConnectCb && onConnectCb(c));
  addItem("编辑", () => openEditor(c, c.parent_id || "root"));
  addItem("复制 SSH 命令", () => {
    navigator.clipboard.writeText("ssh " + c.user_name + "@" + c.host + " -p " + c.port);
    toast("已复制 SSH 命令", "success");
  });
  addItem("删除", async () => {
    if (await confirmDialog("删除连接「" + c.name + "」？")) {
      await api.deleteConnection(c.id);
      await reloadConnections();
      toast("连接已删除", "success");
    }
  }, true);
  const hide = () => { menu.style.display = "none"; document.removeEventListener("click", hide); };
  setTimeout(() => document.addEventListener("click", hide), 0);
}

async function newFolder(parentId) {
  const name = await promptDialog("文件夹名称", "新建文件夹", "新建文件夹");
  if (!name) return;
  const folder = {
    id: uid(), name, parent_id: parentId,
    order: state.folders.length, create_time: Date.now(),
  };
  await api.saveFolder(folder);
  await reloadConnections();
}

export function openEditor(conn, parentId) {
  const isNew = !conn;
  const nameInput = el("input", { type: "text", value: conn ? conn.name : "", placeholder: "我的服务器" });
  const hostInput = el("input", { type: "text", value: conn ? conn.host : "", placeholder: "192.168.1.1 或 example.com" });
  const portInput = el("input", { type: "text", value: conn ? String(conn.port) : "22" });
  const userInput = el("input", { type: "text", value: conn ? conn.user_name : "root" });
  const authSelect = el("select", {}, [
    el("option", { value: "password" }, "密码"),
    el("option", { value: "key" }, "私钥"),
  ]);
  authSelect.value = conn ? conn.auth_type : "password";
  const pwdInput = el("input", { type: "password", placeholder: conn ? "留空则不修改" : "登录密码" });
  const keyInput = el("textarea", {
    rows: "4",
    placeholder: "-----BEGIN OPENSSH PRIVATE KEY-----\n...\n-----END OPENSSH PRIVATE KEY-----",
  });
  if (conn && conn.private_key) keyInput.value = conn.private_key;
  const passInput = el("input", { type: "password", value: conn ? conn.key_passphrase : "", placeholder: "私钥口令（可选）" });
  const descInput = el("input", { type: "text", value: conn ? conn.description : "" });
  const folderSelect = el("select", {}, [el("option", { value: "root" }, "根目录")]);
  for (const f of state.folders) folderSelect.appendChild(el("option", { value: f.id }, f.name));
  folderSelect.value = conn ? (conn.parent_id || "root") : (parentId || "root");

  const pwdRow = el("div", { class: "form-row" }, [el("label", {}, "密码"), pwdInput]);
  const keyRow = el("div", { class: "form-row" }, [el("label", {}, "私钥"), keyInput]);
  const passRow = el("div", { class: "form-row" }, [el("label", {}, "私钥口令"), passInput]);

  const updateAuthVisibility = () => {
    const isPwd = authSelect.value === "password";
    pwdRow.style.display = isPwd ? "" : "none";
    keyRow.style.display = isPwd ? "none" : "";
    passRow.style.display = isPwd ? "none" : "";
  };
  authSelect.addEventListener("change", updateAuthVisibility);
  updateAuthVisibility();

  const overlay = el("div", { class: "modal-overlay" });
  const modal = el("div", { class: "modal" }, [
    el("div", { class: "modal-header" }, [
      el("span", {}, isNew ? "新建连接" : "编辑连接"),
      el("span", { class: "modal-close", onclick: () => overlay.remove() }, "✕"),
    ]),
    el("div", { class: "modal-body" }, [
      el("div", { class: "form-row" }, [el("label", {}, "名称"), nameInput]),
      el("div", { class: "form-row-2col" }, [
        el("div", { class: "form-row" }, [el("label", {}, "主机"), hostInput]),
        el("div", { class: "form-row" }, [el("label", {}, "端口"), portInput]),
      ]),
      el("div", { class: "form-row-2col" }, [
        el("div", { class: "form-row" }, [el("label", {}, "用户名"), userInput]),
        el("div", { class: "form-row" }, [el("label", {}, "认证方式"), authSelect]),
      ]),
      pwdRow, keyRow, passRow,
      el("div", { class: "form-row" }, [el("label", {}, "描述"), descInput]),
      el("div", { class: "form-row" }, [el("label", {}, "所属文件夹"), folderSelect]),
    ]),
    el("div", { class: "modal-footer" }, [
      el("button", { class: "btn", onclick: () => overlay.remove() }, "取消"),
      el("button", {
        class: "btn btn-primary",
        onclick: async () => {
          if (!hostInput.value.trim()) { toast("请填写主机", "error"); return; }
          if (!userInput.value.trim()) { toast("请填写用户名", "error"); return; }
          const name = nameInput.value.trim() || hostInput.value.trim();
          const connection = {
            id: conn ? conn.id : uid(),
            name,
            parent_id: folderSelect.value,
            host: hostInput.value.trim(),
            port: parseInt(portInput.value, 10) || 22,
            user_name: userInput.value.trim(),
            auth_type: authSelect.value,
            password: conn ? conn.password : "",
            private_key: keyInput.value,
            key_passphrase: passInput.value,
            description: descInput.value,
            order: conn ? conn.order : state.connections.length,
            create_time: conn ? conn.create_time : Date.now(),
          };
          let passwordPlain = "";
          if (authSelect.value === "password" && pwdInput.value) passwordPlain = pwdInput.value;
          await api.saveConnection(connection, passwordPlain);
          overlay.remove();
          await reloadConnections();
          toast(isNew ? "连接已创建" : "连接已保存", "success");
        },
      }, "保存"),
    ]),
  ]);
  overlay.appendChild(modal);
  $("#modal-root").appendChild(overlay);
  hostInput.focus();
}

function getQuickList() { return loadJSON("newshell.quick", []); }

export function addToQuick(conn) {
  const list = getQuickList().filter((q) => q.id !== conn.id);
  list.unshift({ id: conn.id, name: conn.name, host: conn.host, user: conn.user_name });
  saveJSON("newshell.quick", list.slice(0, 20));
  renderQuickList();
}

export function renderQuickList() {
  const listEl = $("#quick-list");
  listEl.innerHTML = "";
  const list = getQuickList();
  if (!list.length) {
    listEl.appendChild(el("div", {
      style: { color: "var(--text-faint)", padding: "4px 6px", fontSize: "11px" },
    }, "暂无"));
    return;
  }
  for (const q of list) {
    listEl.appendChild(el("div", {
      class: "quick-item",
      onclick: () => {
        const conn = state.connections.find((c) => c.id === q.id);
        if (conn && onConnectCb) onConnectCb(conn);
        else toast("连接配置不存在", "error");
      },
    }, [
      el("span", {}, svg("server")),
      el("span", {
        style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
      }, q.name || q.host),
      el("span", {
        class: "icon-btn", style: { marginLeft: "auto" },
        onclick: (e) => {
          e.stopPropagation();
          saveJSON("newshell.quick", getQuickList().filter((x) => x.id !== q.id));
          renderQuickList();
        },
      }, "✕"),
    ]));
  }
}
