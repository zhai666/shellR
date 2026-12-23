// Tauri IPC 封装
// 依赖 tauri.conf.json 中 app.withGlobalTauri = true 注入的 window.__TAURI__

const TAIURI = () => window.__TAURI__;

export async function invoke(cmd, args = {}) {
  const t = TAIURI();
  if (!t || !t.core) {
    throw new Error("Tauri API 未就绪（window.__TAURI__ 不可用）");
  }
  return t.core.invoke(cmd, args);
}

export function listen(event, handler) {
  const t = TAIURI();
  return t.event.listen(event, (e) => handler(e.payload, e));
}

// 连接管理
export const api = {
  loadConnections: () => invoke("load_connections"),
  saveConnection: (conn, passwordPlain) => invoke("save_connection", { conn, passwordPlain }),
  deleteConnection: (id) => invoke("delete_connection", { id }),
  loadFolders: () => invoke("load_folders"),
  saveFolder: (folder) => invoke("save_folder", { folder }),
  deleteFolder: (id) => invoke("delete_folder", { id }),
  listKnownHosts: () => invoke("list_known_hosts"),
  removeKnownHost: (host) => invoke("remove_known_host", { host }),

  // 会话
  connect: (params) => invoke("connect", { params }),
  connectById: (connectionId) => invoke("connect_by_id", { connectionId }),
  disconnect: (sessionId) => invoke("disconnect", { sessionId }),
  termInput: (sessionId, data) => invoke("term_input", { sessionId, data }),
  termResize: (sessionId, cols, rows) => invoke("term_resize", { sessionId, cols, rows }),
  getHomeDir: (sessionId) => invoke("get_home_dir", { sessionId }),

  // SFTP
  sftpList: (sessionId, path) => invoke("sftp_list", { sessionId, path }),
  sftpMkdir: (sessionId, path) => invoke("sftp_mkdir", { sessionId, path }),
  sftpRemove: (sessionId, path, recursive) => invoke("sftp_remove", { sessionId, path, recursive }),
  sftpRename: (sessionId, from, to) => invoke("sftp_rename", { sessionId, from, to }),
  sftpChmod: (sessionId, path, mode) => invoke("sftp_chmod", { sessionId, path, mode }),
  sftpReadFile: (sessionId, path) => invoke("sftp_read_file", { sessionId, path }),
  sftpWriteFile: (sessionId, path, content) => invoke("sftp_write_file", { sessionId, path, content }),

  // 传输
  uploadStart: (sessionId, taskId, remotePath, chunksB64) =>
    invoke("upload_start", { sessionId, taskId, remotePath, chunks: chunksB64 }),
  uploadCancel: (taskId) => invoke("upload_cancel", { taskId }),
  downloadStart: (sessionId, taskId, remotePath) =>
    invoke("download_start", { sessionId, taskId, remotePath }),
  downloadCancel: (taskId) => invoke("download_cancel", { taskId }),

  // 本地文件
  pickFiles: () => invoke("pick_files_dialog"),
  pickSave: (defaultName) => invoke("pick_save_dialog", { defaultName }),
  pickFolder: () => invoke("pick_folder_dialog"),
  readLocalFileB64: (path) => invoke("read_local_file_base64", { path }),
  writeLocalFileB64: (path, dataB64) => invoke("write_local_file_base64", { path, dataBase64: dataB64 }),
  localIsDir: (path) => invoke("local_is_dir", { path }),
  localListDir: (path) => invoke("local_list_dir", { path }),
};