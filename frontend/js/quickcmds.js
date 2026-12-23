// 快捷命令面板
import { $, el, toast, confirmDialog, promptDialog, loadJSON, saveJSON, uid } from "./util.js";
import { state } from "./state.js";
import { svg } from "./icons.js";

let getActiveSessionId = () => null;

export function initQuickCommands(getSessionId) {
  getActiveSessionId = getSessionId;
  state.quickCommands = loadJSON("newshell.quickCommands", { groups: [] });
  if (!state.quickCommands.groups) state.quickCommands.groups = [];

  $("#qc-new-group").addEventListener("click", newGroup);
  $("#qc-new-cmd").addEventListener("click", () => newCommand(null));
  $("#qc-search").addEventListener("input", render);
  render();
}

function persist() {
  saveJSON("newshell.quickCommands", state.quickCommands);
}

async function newGroup() {
  const name = await promptDialog("分组名称", "默认分类", "新建分组");
  if (!name) return;
  state.quickCommands.groups.push({ id: uid(), name, commands: [] });
  persist();
  render();
}

async function newCommand(groupId) {
  const groups = state.quickCommands.groups;
  if (!groups.length) {
    groups.push({ id: uid(), name: "默认分类", commands: [] });
  }
  const name = await promptDialog("命令名称", "", "新建快捷命令");
  if (!name) return;
  const cmd = await promptDialog("命令内容", "", "命令内容");
  if (!cmd) return;
  const targetGroup = groupId ? groups.find((g) => g.id === groupId) : groups[0];
  targetGroup.commands.push({ id: uid(), name, cmd });
  persist();
  render();
}

function render() {
  const listEl = $("#qc-list");
  listEl.innerHTML = "";
  const filter = ($("#qc-search").value || "").trim().toLowerCase();

  for (const group of state.quickCommands.groups) {
    let commands = group.commands;
    if (filter) {
      commands = commands.filter((c) =>
        c.name.toLowerCase().includes(filter) || c.cmd.toLowerCase().includes(filter)
      );
      if (!commands.length && !group.name.toLowerCase().includes(filter)) continue;
    }
    const groupEl = el("div", { class: "qc-group" });
    groupEl.appendChild(el("div", { class: "qc-group-title" }, [
      el("span", {}, svg("folderOpen") + " " + group.name),
      el("span", { style: { marginLeft: "auto", display: "flex", gap: "2px" } }, [
        el("span", {
          class: "icon-btn", title: "添加命令",
          onclick: () => newCommand(group.id),
        }, "＋"),
        el("span", {
          class: "icon-btn", title: "删除分组",
          onclick: async () => {
            if (await confirmDialog("删除分组「" + group.name + "」？")) {
              state.quickCommands.groups = state.quickCommands.groups.filter((g) => g.id !== group.id);
              persist();
              render();
            }
          },
        }, svg("trash")),
      ]),
    ]));
    for (const c of commands) {
      groupEl.appendChild(el("div", {
        class: "qc-item",
        title: c.cmd,
        onclick: () => sendCommand(c.cmd),
      }, [
        el("span", { class: "qc-item-name" }, c.name),
        el("span", { class: "qc-item-cmd" }, c.cmd),
        el("span", { class: "qc-item-actions" }, [
          el("span", {
            class: "icon-btn", title: "编辑",
            onclick: async (e) => {
              e.stopPropagation();
              const newCmd = await promptDialog("命令内容", c.cmd, "编辑命令");
              if (newCmd !== null) { c.cmd = newCmd; persist(); render(); }
            },
          }, "✎"),
          el("span", {
            class: "icon-btn", title: "删除",
            onclick: (e) => {
              e.stopPropagation();
              group.commands = group.commands.filter((x) => x.id !== c.id);
              persist();
              render();
            },
          }, svg("trash")),
        ]),
      ]));
    }
    listEl.appendChild(groupEl);
  }

  if (!listEl.children.length) {
    listEl.appendChild(el("div", {
      style: { color: "var(--text-faint)", padding: "16px", textAlign: "center" },
    }, "暂无快捷命令，点击 ＋命令 添加"));
  }
}

function sendCommand(cmd) {
  const sid = getActiveSessionId();
  if (!sid) { toast("没有活动会话", "error"); return; }
  const bytes = new TextEncoder().encode(cmd + "\n");
  api_termInput(sid, bytes);
}

// 延迟导入避免循环依赖
import { api } from "./api.js";
function api_termInput(sid, bytes) {
  api.termInput(sid, Array.from(bytes)).catch(() => {});
}