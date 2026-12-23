// 服务器监控侧栏
import { $, $$, el, toast, formatSize, formatRate, formatUptime, confirmDialog } from "./util.js";
import { api, listen } from "./api.js";
import { state } from "./state.js";

const MAX_POINTS = 90;

// 读取 CSS 变量（用于图表随主题变色）
function cssVar(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

export function initMonitor() {
  $("#mon-copy-ip").addEventListener("click", () => {
    const ip = $("#mon-ip").textContent;
    if (ip && ip !== "-") { navigator.clipboard.writeText(ip); toast("IP 已复制", "success"); }
  });
  $("#mon-sysinfo").addEventListener("click", showSysInfo);
  $("#proc-search").addEventListener("input", renderProcesses);

  for (const btn of $$(".mon-tab")) {
    btn.addEventListener("click", () => {
      for (const b of $$(".mon-tab")) b.classList.toggle("active", b === btn);
      const t = btn.dataset.mtab;
      $("#mon-chart").style.display = t === "chart" ? "" : "none";
      $("#mon-proc").style.display = t === "proc" ? "" : "none";
      $("#mon-net").style.display = t === "net" ? "" : "none";
      if (t === "chart") drawCharts();
    });
  }

  listen("monitor-sample", (evt) => onSample(evt.payload));
  listen("monitor-static", (evt) => onStatic(evt.payload));

  window.addEventListener("resize", drawCharts);
}

export function resetMonitor() {
  state.monitor.samples = [];
  state.monitor.latest = null;
  state.monitor.staticInfo = null;
  $("#mon-ip").textContent = "-";
  $("#mon-uptime").textContent = "-";
  $("#mon-load").textContent = "-";
  setGauge("cpu", 0, "0%");
  setGauge("mem", 0, "0%");
  setGauge("swap", 0, "0%");
  $("#disk-tbody").innerHTML = "";
  $("#proc-tbody").innerHTML = "";
  $("#port-tbody").innerHTML = "";
  $("#conn-tbody").innerHTML = "";
  drawCharts();
}

export function setMonitorSession(sessionId, ip) {
  state.monitor.sessionId = sessionId;
  state.monitor.samples = [];
  if (ip) $("#mon-ip").textContent = ip;
}

function onStatic(payload) {
  state.monitor.staticInfo = payload;
}

function onSample(sample) {
  state.monitor.latest = sample;
  state.monitor.samples.push(sample);
  if (state.monitor.samples.length > MAX_POINTS) state.monitor.samples.shift();
  updateGauges(sample);
  drawCharts();
  renderDisks(sample.disks || []);
  renderProcesses();
  renderNetwork(sample.ports || [], sample.connections || []);
}

// 紧凑尺寸（无空格、单字母单位），用于侧栏单行显示
function compactSize(bytes) {
  if (bytes == null || isNaN(bytes)) return "-";
  const units = ["B", "K", "M", "G", "T"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const num = v === 0 ? "0" : v >= 100 ? v.toFixed(0) : v.toFixed(1);
  return num + units[i];
}

function setGauge(name, percent, text) {
  const bar = $("#mon-" + name + "-bar");
  const val = $("#mon-" + name + "-val");
  if (bar) {
    bar.style.width = Math.min(100, percent) + "%";
    bar.className = "mon-bar-fill" + (percent >= 90 ? " crit" : percent >= 70 ? " warn" : "");
  }
  if (val) val.textContent = text;
}

function updateGauges(s) {
  setGauge("cpu", s.cpu || 0, (s.cpu || 0).toFixed(0) + "%");
  const memPct = s.memPercent || 0;
  setGauge("mem", memPct, memPct.toFixed(0) + "%");
  const memVal = $("#mon-mem-val");
  if (memVal) memVal.textContent = compactSize(s.memUsed || 0) + "/" + compactSize(s.memTotal || 0);
  const swapPct = s.swapPercent || 0;
  setGauge("swap", swapPct, swapPct.toFixed(0) + "%");
  const swapVal = $("#mon-swap-val");
  if (swapVal) swapVal.textContent = compactSize(s.swapUsed || 0) + "/" + compactSize(s.swapTotal || 0);

  $("#mon-uptime").textContent = formatUptime(s.uptime);
  const load = s.load || [];
  let loadText = load.length >= 3 ? load.map((x) => x.toFixed(2)).join(" / ") : "-";
  // 负载 ÷ CPU 核数 = 容量占用百分比
  const cores = state.monitor.staticInfo && state.monitor.staticInfo.cores;
  if (cores && load.length) {
    loadText += " (" + ((load[0] / cores) * 100).toFixed(0) + "%)";
  }
  $("#mon-load").textContent = loadText;
}

// ---------- 图表 ----------

export function drawCharts() {
  drawLineChart("#chart-cpu", [
    { data: state.monitor.samples.map((s) => s.cpu || 0), color: "#4a9eff", label: "CPU" },
  ], 0, 100, "%");
  drawLineChart("#chart-mem", [
    { data: state.monitor.samples.map((s) => s.memPercent || 0), color: "#4caf50", label: "内存" },
  ], 0, 100, "%");
  drawLineChart("#chart-net", [
    { data: state.monitor.samples.map((s) => (s.netRxRate || 0) / 1024), color: "#26c6da", label: "下载" },
    { data: state.monitor.samples.map((s) => (s.netTxRate || 0) / 1024), color: "#ffa726", label: "上传" },
  ], 0, null, " KB/s");
}

function drawLineChart(selector, series, min, max, unit) {
  const canvas = $(selector);
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = rect.width || 260;
  const h = rect.height || 70;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  // 背景（随主题）
  ctx.fillStyle = cssVar("--bg-panel", "#1a1b1e");
  ctx.fillRect(0, 0, w, h);

  // 计算 Y 轴范围
  let yMax = max;
  if (yMax == null) {
    yMax = 1;
    for (const s of series) {
      for (const v of s.data) if (v > yMax) yMax = v;
    }
    yMax = yMax * 1.2 || 1;
  }
  const yMin = min || 0;

  // 网格线（随主题）
  ctx.strokeStyle = cssVar("--border", "#2b2d30");
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    const y = (h / 4) * i;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const n = MAX_POINTS;
  const step = w / (n - 1);
  const pad = 4;

  for (let si = 0; si < series.length; si++) {
    const s = series[si];
    if (!s.data.length) continue;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let started = false;
    const offset = n - s.data.length;
    for (let i = 0; i < s.data.length; i++) {
      const x = (offset + i) * step;
      const v = s.data[i];
      const y = h - pad - ((v - yMin) / (yMax - yMin)) * (h - pad * 2);
      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // 当前值标签（多序列时纵向错开，避免重叠）
    const last = s.data[s.data.length - 1];
    ctx.fillStyle = s.color;
    ctx.font = "10px monospace";
    const label = (s.label || "") + " " + (last >= 100 ? last.toFixed(0) : last.toFixed(1)) + (unit || "");
    ctx.fillText(label, 4, 12 + si * 12);
  }
}

// ---------- 磁盘 ----------

function renderDisks(disks) {
  const tbody = $("#disk-tbody");
  tbody.innerHTML = "";
  for (const d of disks) {
    const usage = d.usage || 0;
    const cls = usage >= 90 ? "crit" : usage >= 70 ? "warn" : "";
    const tr = el("tr", {}, [
      el("td", { title: d.mount }, d.mount),
      el("td", {}, formatSize(d.avail) + "/" + formatSize(d.total)),
      el("td", {}, [
        el("span", { class: "disk-usage-bar" }, [
          el("span", { class: "disk-usage-fill " + cls, style: { width: Math.min(100, usage) + "%", display: "block" } }),
        ]),
        usage.toFixed(0) + "%",
      ]),
    ]);
    tbody.appendChild(tr);
  }
}

// ---------- 进程 ----------

let procSortKey = "cpu";
let procSortAsc = false;

function renderProcesses() {
  const s = state.monitor.latest;
  if (!s || !s.processes) return;
  const filter = ($("#proc-search").value || "").trim().toLowerCase();
  let procs = s.processes;
  if (filter) {
    procs = procs.filter((p) =>
      p.comm.toLowerCase().includes(filter) ||
      p.user.toLowerCase().includes(filter) ||
      String(p.pid).includes(filter)
    );
  }
  procs = [...procs].sort((a, b) => {
    let r = 0;
    if (procSortKey === "cpu") r = (a.cpu || 0) - (b.cpu || 0);
    else if (procSortKey === "mem") r = (a.mem || 0) - (b.mem || 0);
    else if (procSortKey === "pid") r = parseInt(a.pid) - parseInt(b.pid);
    return procSortAsc ? r : -r;
  });

  const tbody = $("#proc-tbody");
  tbody.innerHTML = "";
  for (const p of procs.slice(0, 100)) {
    const tr = el("tr", {}, [
      el("td", {}, String(p.pid)),
      el("td", {}, p.user),
      el("td", {}, (p.cpu || 0).toFixed(1)),
      el("td", {}, (p.mem || 0).toFixed(1)),
      el("td", { title: p.comm }, p.comm),
      el("td", {}, [
        el("span", {
          class: "proc-kill", title: "结束进程",
          onclick: () => killProcess(p),
        }, "✕"),
      ]),
    ]);
    tbody.appendChild(tr);
  }
}

async function killProcess(p) {
  const sid = state.monitor.sessionId;
  if (!sid) return;
  if (!(await confirmDialog("结束进程 " + p.comm + " (PID " + p.pid + ")？"))) return;
  // 通过会话执行 kill 命令
  const bytes = new TextEncoder().encode("kill -15 " + p.pid + "\n");
  try {
    await api.termInput(sid, Array.from(bytes));
    toast("已发送 SIGTERM 到 PID " + p.pid, "success");
  } catch (e) {
    toast("发送失败: " + e, "error");
  }
}

// ---------- 网络 ----------

function renderNetwork(ports, conns) {
  const portTbody = $("#port-tbody");
  portTbody.innerHTML = "";
  for (const p of ports.slice(0, 100)) {
    portTbody.appendChild(el("tr", {}, [
      el("td", {}, p.proto),
      el("td", { title: p.localAddr }, p.localAddr),
      el("td", {}, p.state),
      el("td", {}, p.process || "-"),
    ]));
  }
  const connTbody = $("#conn-tbody");
  connTbody.innerHTML = "";
  for (const c of conns.slice(0, 100)) {
    connTbody.appendChild(el("tr", {}, [
      el("td", {}, c.proto),
      el("td", { title: c.local }, c.local),
      el("td", { title: c.remote }, c.remote),
      el("td", {}, c.state),
    ]));
  }
}

// ---------- 系统信息 ----------

async function showSysInfo() {
  const info = state.monitor.staticInfo || {};
  const s = state.monitor.latest || {};
  const lines = [
    "主机名: " + (info.hostname || "-"),
    "操作系统: " + (info.osName || "-"),
    "内核: " + (info.kernel || "-"),
    "架构: " + (info.arch || "-"),
    "CPU 型号: " + (info.cpuModel || "-"),
    "CPU 核数: " + (info.cores || "-"),
    "内存总量: " + formatSize(s.memTotal || 0),
    "交换总量: " + formatSize(s.swapTotal || 0),
    "运行时间: " + formatUptime(s.uptime),
    "负载: " + (s.load || []).map((x) => x.toFixed(2)).join(" / "),
    "",
    "网卡信息:",
    ...(info.netInfo || []),
  ];
  const pre = el("pre", { class: "sysinfo-pre" }, lines.join("\n"));
  const overlay = el("div", { class: "modal-overlay" });
  const modal = el("div", { class: "modal", style: { minWidth: "520px" } }, [
    el("div", { class: "modal-header" }, [
      el("span", {}, "系统信息"),
      el("span", { class: "modal-close", onclick: () => overlay.remove() }, "✕"),
    ]),
    el("div", { class: "modal-body" }, pre),
    el("div", { class: "modal-footer" }, [
      el("button", {
        class: "btn",
        onclick: () => { navigator.clipboard.writeText(lines.join("\n")); toast("已复制", "success"); },
      }, "复制全部"),
      el("button", { class: "btn btn-primary", onclick: () => overlay.remove() }, "关闭"),
    ]),
  ]);
  overlay.appendChild(modal);
  $("#modal-root").appendChild(overlay);
}