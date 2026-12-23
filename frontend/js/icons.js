// 内联 SVG 图标（纯 ASCII，避免 emoji 编码问题）
// 所有图标使用 currentColor，随文字颜色变化
const P = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';

export const ICONS = {
  folder: `<svg viewBox="0 0 24 24" ${P}><path d="M3 6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`,
  folderOpen: `<svg viewBox="0 0 24 24" ${P}><path d="M3 6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v1H3z"/><path d="M3 10h18l-2 9H5z"/></svg>`,
  server: `<svg viewBox="0 0 24 24" ${P}><rect x="3" y="4" width="18" height="7" rx="1"/><rect x="3" y="13" width="18" height="7" rx="1"/><circle cx="7" cy="7.5" r="0.5" fill="currentColor"/><circle cx="7" cy="16.5" r="0.5" fill="currentColor"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" ${P}><path d="M4 7h16"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/><path d="M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" ${P}><rect x="5" y="11" width="14" height="9" rx="1"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>`,
  clock: `<svg viewBox="0 0 24 24" ${P}><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/></svg>`,
  pencil: `<svg viewBox="0 0 24 24" ${P}><path d="M4 20l4-1L20 7l-3-3L5 16z"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" ${P}><path d="M12 5v14M5 12h14"/></svg>`,
  arrowUp: `<svg viewBox="0 0 24 24" ${P}><path d="M12 19V5M5 12l7-7 7 7"/></svg>`,
  arrowLeft: `<svg viewBox="0 0 24 24" ${P}><path d="M19 12H5M12 19l-7-7 7-7"/></svg>`,
  arrowDown: `<svg viewBox="0 0 24 24" ${P}><path d="M12 5v14M5 12l7 7 7-7"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" ${P}><path d="M20 11a8 8 0 1 0-2 6"/><path d="M20 5v6h-6"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" ${P}><rect x="9" y="9" width="11" height="11" rx="1"/><path d="M5 15V5a1 1 0 0 1 1-1h9"/></svg>`,
  close: `<svg viewBox="0 0 24 24" ${P}><path d="M6 6l12 12M18 6L6 18"/></svg>`,
  file: `<svg viewBox="0 0 24 24" ${P}><path d="M6 3h8l5 5v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5"/></svg>`,
  fileText: `<svg viewBox="0 0 24 24" ${P}><path d="M6 3h8l5 5v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/></svg>`,
  fileCode: `<svg viewBox="0 0 24 24" ${P}><path d="M6 3h8l5 5v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5"/><path d="M10 13l-2 2 2 2M14 13l2 2-2 2"/></svg>`,
  fileImage: `<svg viewBox="0 0 24 24" ${P}><rect x="4" y="5" width="16" height="14" rx="1"/><circle cx="9" cy="10" r="1.5"/><path d="M4 17l5-4 4 3 3-2 4 3"/></svg>`,
  fileArchive: `<svg viewBox="0 0 24 24" ${P}><rect x="4" y="4" width="16" height="5" rx="1"/><path d="M6 9v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V9"/><path d="M11 13h2"/></svg>`,
  terminal: `<svg viewBox="0 0 24 24" ${P}><rect x="3" y="4" width="18" height="16" rx="1"/><path d="M7 9l3 3-3 3M13 15h4"/></svg>`,
  info: `<svg viewBox="0 0 24 24" ${P}><circle cx="12" cy="12" r="9"/><path d="M12 8h.01M12 11v5"/></svg>`,
  send: `<svg viewBox="0 0 24 24" ${P}><path d="M9 10L5 14l4 4"/><path d="M5 14h9a5 5 0 0 0 5-5V4"/></svg>`,
  link: `<svg viewBox="0 0 24 24" ${P}><path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1"/><path d="M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/></svg>`,
  chevronDown: `<svg viewBox="0 0 24 24" ${P}><path d="M6 9l6 6 6-6"/></svg>`,
  chevronRight: `<svg viewBox="0 0 24 24" ${P}><path d="M9 6l6 6-6 6"/></svg>`,
  goto: `<svg viewBox="0 0 24 24" ${P}><path d="M5 12h14M13 6l6 6-6 6"/></svg>`,
  sun: `<svg viewBox="0 0 24 24" ${P}><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/></svg>`,
  moon: `<svg viewBox="0 0 24 24" ${P}><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>`,
};

// 返回 SVG 字符串（含尺寸）
export function svg(name, size = 15) {
  const body = ICONS[name] || ICONS.file;
  return body.replace("<svg ", `<svg width="${size}" height="${size}" style="vertical-align:-2px" `);
}

// 返回 SVG DOM 元素
export function iconEl(name, size = 15) {
  const span = document.createElement("span");
  span.className = "svg-icon";
  span.innerHTML = svg(name, size);
  return span;
}

// 将静态 HTML 中带 data-icon 的元素填充为 SVG 图标
export function hydrateIcons(root = document) {
  for (const el of root.querySelectorAll("[data-icon]")) {
    const name = el.getAttribute("data-icon");
    el.insertBefore(iconEl(name, 14), el.firstChild);
  }
}