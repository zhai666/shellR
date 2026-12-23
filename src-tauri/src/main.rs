// Release 构建隐藏控制台窗口（仅 Windows GUI 子系统）
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod monitor;
mod session;
mod store;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use serde::Deserialize;
use tauri::Emitter;
use tokio::sync::oneshot;

use session::{Connection, Folder, KnownHost, SessionCmd};

fn main() {
    run()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            // 连接管理
            load_connections,
            save_connection,
            delete_connection,
            load_folders,
            save_folder,
            delete_folder,
            list_known_hosts,
            remove_known_host,
            // 会话
            connect,
            connect_by_id,
            disconnect,
            term_input,
            term_resize,
            get_home_dir,
            // SFTP
            sftp_list,
            sftp_mkdir,
            sftp_remove,
            sftp_rename,
            sftp_chmod,
            sftp_read_file,
            sftp_write_file,
            upload_start,
            upload_cancel,
            download_start,
            download_cancel,
            // 本地文件对话框与读写
            pick_files_dialog,
            pick_save_dialog,
            pick_folder_dialog,
            read_local_file_base64,
            write_local_file_base64,
            local_is_dir,
            local_list_dir,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

// ---------------------------------------------------------------------------
// 连接管理命令
// ---------------------------------------------------------------------------

#[tauri::command]
fn load_connections() -> Vec<Connection> {
    store::list_connections()
}

#[tauri::command]
fn save_connection(conn: Connection, password_plain: String) -> Result<(), String> {
    let mut conn = conn;
    conn.password = session::encode_password(&password_plain);
    store::upsert_connection(conn);
    Ok(())
}

#[tauri::command]
fn delete_connection(id: String) -> Result<(), String> {
    store::delete_connection(&id);
    Ok(())
}

#[tauri::command]
fn load_folders() -> Vec<Folder> {
    store::list_folders()
}

#[tauri::command]
fn save_folder(folder: Folder) -> Result<(), String> {
    store::upsert_folder(folder);
    Ok(())
}

#[tauri::command]
fn delete_folder(id: String) -> Result<(), String> {
    store::delete_folder(&id);
    Ok(())
}

#[tauri::command]
fn list_known_hosts() -> Vec<KnownHost> {
    store::list_known_hosts()
}

#[tauri::command]
fn remove_known_host(host: String) -> Result<(), String> {
    store::remove_known_host(&host);
    Ok(())
}

// ---------------------------------------------------------------------------
// 会话命令
// ---------------------------------------------------------------------------

fn get_session_cmd(session_id: &str) -> Result<session::SessionState, String> {
    let mgr = session::manager();
    let sessions = mgr.sessions.lock().unwrap();
    sessions
        .get(session_id)
        .cloned()
        .ok_or_else(|| format!("会话不存在: {}", session_id))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectParams {
    pub connection_id: String,
    pub name: String,
    pub host: String,
    pub port: u32,
    pub user_name: String,
    pub auth_type: String,
    pub password: String,
    pub private_key: String,
    pub key_passphrase: String,
}

#[tauri::command]
fn connect(app: tauri::AppHandle, params: ConnectParams) -> Result<String, String> {
    let conn = Connection {
        id: params.connection_id,
        name: params.name,
        parent_id: String::new(),
        host: params.host,
        port: params.port,
        user_name: params.user_name,
        auth_type: params.auth_type,
        password: session::encode_password(&params.password),
        private_key: params.private_key,
        key_passphrase: params.key_passphrase,
        description: String::new(),
        order: 0,
        create_time: now_millis(),
    };
    let password = session::decode_password(&conn.password);
    session::spawn_session(app, conn, password)
}

/// 通过已保存的连接 ID 连接（密码/私钥从存储中解密）
#[tauri::command]
fn connect_by_id(app: tauri::AppHandle, connection_id: String) -> Result<String, String> {
    let conns = store::list_connections();
    let conn = conns
        .into_iter()
        .find(|c| c.id == connection_id)
        .ok_or_else(|| "连接不存在".to_string())?;
    let password = session::decode_password(&conn.password);
    session::spawn_session(app, conn, password)
}

#[tauri::command]
fn disconnect(session_id: String) -> Result<(), String> {
    let st = get_session_cmd(&session_id)?;
    let _ = st.cmd_tx.send(SessionCmd::Disconnect);
    Ok(())
}

#[tauri::command]
fn term_input(session_id: String, data: Vec<u8>) -> Result<(), String> {
    let st = get_session_cmd(&session_id)?;
    let _ = st.cmd_tx.send(SessionCmd::TermInput(data));
    Ok(())
}

#[tauri::command]
fn term_resize(session_id: String, cols: u32, rows: u32) -> Result<(), String> {
    let st = get_session_cmd(&session_id)?;
    let _ = st.cmd_tx.send(SessionCmd::Resize { cols, rows });
    Ok(())
}

#[tauri::command]
async fn get_home_dir(session_id: String) -> Result<String, String> {
    // 通过 exec `echo $HOME` 解析家目录
    let st = get_session_cmd(&session_id)?;
    match session::detect_home(&st.conn).await {
        Ok(home) => Ok(home),
        Err(_) => Ok(format!("/home/{}", st.user)),
    }
}

// ---------------------------------------------------------------------------
// SFTP 命令
// ---------------------------------------------------------------------------

#[tauri::command]
async fn sftp_list(session_id: String, path: String) -> Result<Vec<session::FileEntry>, String> {
    let st = get_session_cmd(&session_id)?;
    let (tx, rx) = oneshot::channel();
    st.cmd_tx
        .send(SessionCmd::SftpList { path, tx })
        .map_err(|_| "会话已关闭")?;
    rx.await.map_err(|_| "会话已关闭")?
}

#[tauri::command]
async fn sftp_mkdir(session_id: String, path: String) -> Result<(), String> {
    let st = get_session_cmd(&session_id)?;
    let (tx, rx) = oneshot::channel();
    st.cmd_tx
        .send(SessionCmd::SftpMkdir { path, tx })
        .map_err(|_| "会话已关闭")?;
    rx.await.map_err(|_| "会话已关闭")?
}

#[tauri::command]
async fn sftp_remove(session_id: String, path: String, recursive: bool) -> Result<(), String> {
    let st = get_session_cmd(&session_id)?;
    let (tx, rx) = oneshot::channel();
    st.cmd_tx
        .send(SessionCmd::SftpRemove { path, recursive, tx })
        .map_err(|_| "会话已关闭")?;
    rx.await.map_err(|_| "会话已关闭")?
}

#[tauri::command]
async fn sftp_rename(session_id: String, from: String, to: String) -> Result<(), String> {
    let st = get_session_cmd(&session_id)?;
    let (tx, rx) = oneshot::channel();
    st.cmd_tx
        .send(SessionCmd::SftpRename { from, to, tx })
        .map_err(|_| "会话已关闭")?;
    rx.await.map_err(|_| "会话已关闭")?
}

#[tauri::command]
async fn sftp_chmod(session_id: String, path: String, mode: u32) -> Result<(), String> {
    let st = get_session_cmd(&session_id)?;
    let (tx, rx) = oneshot::channel();
    st.cmd_tx
        .send(SessionCmd::SftpChmod { path, mode, tx })
        .map_err(|_| "会话已关闭")?;
    rx.await.map_err(|_| "会话已关闭")?
}

#[tauri::command]
async fn sftp_read_file(session_id: String, path: String) -> Result<String, String> {
    let st = get_session_cmd(&session_id)?;
    let (tx, rx) = oneshot::channel();
    st.cmd_tx
        .send(SessionCmd::SftpReadFile { path, tx })
        .map_err(|_| "会话已关闭")?;
    rx.await.map_err(|_| "会话已关闭")?
}

#[tauri::command]
async fn sftp_write_file(session_id: String, path: String, content: String) -> Result<(), String> {
    let st = get_session_cmd(&session_id)?;
    let (tx, rx) = oneshot::channel();
    st.cmd_tx
        .send(SessionCmd::SftpWriteFile { path, content, tx })
        .map_err(|_| "会话已关闭")?;
    rx.await.map_err(|_| "会话已关闭")?
}

// ---------------------------------------------------------------------------
// 传输命令
// ---------------------------------------------------------------------------

#[tauri::command]
fn upload_start(
    session_id: String,
    task_id: String,
    remote_path: String,
    chunks: Vec<String>, // base64
) -> Result<(), String> {
    let st = get_session_cmd(&session_id)?;
    let decoded: Vec<Vec<u8>> = chunks
        .iter()
        .map(|c| {
            use base64::Engine;
            base64::engine::general_purpose::STANDARD
                .decode(c)
                .unwrap_or_default()
        })
        .collect();
    let total: u64 = decoded.iter().map(|c| c.len() as u64).sum();
    let cancel = Arc::new(AtomicBool::new(false));
    let cancel_clone = cancel.clone();
    // 保存 cancel 引用以便取消
    cancel_registry().lock().unwrap().insert(task_id.clone(), cancel_clone);

    let _ = st.cmd_tx.send(SessionCmd::Upload {
        task_id,
        remote_path,
        chunks: decoded,
        total,
        cancel,
    });
    Ok(())
}

#[tauri::command]
fn upload_cancel(task_id: String) -> Result<(), String> {
    if let Some(cancel) = cancel_registry().lock().unwrap().get(&task_id) {
        cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
fn download_start(
    app: tauri::AppHandle,
    session_id: String,
    task_id: String,
    remote_path: String,
) -> Result<(), String> {
    let st = get_session_cmd(&session_id)?;
    let cancel = Arc::new(AtomicBool::new(false));
    cancel_registry()
        .lock()
        .unwrap()
        .insert(task_id.clone(), cancel.clone());
    let (tx, rx) = oneshot::channel();
    let task_id_for_event = task_id.clone();
    let _ = st.cmd_tx.send(SessionCmd::Download {
        task_id,
        remote_path,
        cancel,
        tx,
    });
    // 在后台线程等待结果并通过事件返回
    std::thread::spawn(move || {
        match rx.block_on_recv() {
            Ok(Ok(data)) => {
                use base64::Engine;
                let b64 = base64::engine::general_purpose::STANDARD.encode(&data);
                let _ = app.emit(
                    "download-result",
                    serde_json::json!({
                        "taskId": task_id_for_event,
                        "sessionId": session_id,
                        "data": b64,
                        "error": ""
                    }),
                );
            }
            Ok(Err(e)) => {
                let _ = app.emit(
                    "download-result",
                    serde_json::json!({
                        "taskId": task_id_for_event,
                        "sessionId": session_id,
                        "data": "",
                        "error": e
                    }),
                );
            }
            Err(_) => {}
        }
    });
    Ok(())
}

#[tauri::command]
fn download_cancel(task_id: String) -> Result<(), String> {
    if let Some(cancel) = cancel_registry().lock().unwrap().get(&task_id) {
        cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 本地文件对话框与读写
// ---------------------------------------------------------------------------

#[tauri::command]
async fn pick_files_dialog(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .add_filter("所有文件", &["*"])
        .pick_files(move |paths| {
            let _ = tx.send(
                paths
                    .map(|p| {
                        p.into_iter()
                            .map(|fp| fp.to_string())
                            .collect()
                    }),
            );
        });
    rx.await
        .map_err(|_| "对话框错误".to_string())
        .map(|opt| opt.unwrap_or_default())
}

#[tauri::command]
async fn pick_save_dialog(app: tauri::AppHandle, default_name: String) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(default_name)
        .add_filter("所有文件", &["*"])
        .pick_file(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });
    rx.await.map_err(|_| "对话框错误".to_string())
}

#[tauri::command]
async fn pick_folder_dialog(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = oneshot::channel();
    app.dialog().file().pick_folder(move |path| {
        let _ = tx.send(path.map(|p| p.to_string()));
    });
    rx.await.map_err(|_| "对话框错误".to_string())
}

#[tauri::command]
fn read_local_file_base64(path: String) -> Result<String, String> {
    use base64::Engine;
    let bytes = std::fs::read(&path).map_err(|e| format!("读取失败: {}", e))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[tauri::command]
fn write_local_file_base64(path: String, data_base64: String) -> Result<(), String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&data_base64)
        .map_err(|e| format!("解码失败: {}", e))?;
    std::fs::write(&path, bytes).map_err(|e| format!("写入失败: {}", e))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalEntry {
    name: String,
    path: String,
    is_dir: bool,
    size: u64,
}

#[tauri::command]
fn local_is_dir(path: String) -> bool {
    std::fs::metadata(&path).map(|m| m.is_dir()).unwrap_or(false)
}

#[tauri::command]
fn local_list_dir(path: String) -> Result<Vec<LocalEntry>, String> {
    let mut out = Vec::new();
    let rd = std::fs::read_dir(&path).map_err(|e| format!("读取目录失败: {}", e))?;
    for entry in rd.flatten() {
        let p = entry.path();
        let meta = entry.metadata().ok();
        let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        out.push(LocalEntry {
            name: entry.file_name().to_string_lossy().to_string(),
            path: p.to_string_lossy().to_string(),
            is_dir,
            size: meta.as_ref().map(|m| m.len()).unwrap_or(0),
        });
    }
    Ok(out)
}

// 取消注册表
fn cancel_registry() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

// oneshot rx 的 block_on 辅助
trait RxExt {
    fn block_on_recv(self) -> Result<Result<Vec<u8>, String>, tokio::sync::oneshot::error::RecvError>;
}

impl RxExt for oneshot::Receiver<Result<Vec<u8>, String>> {
    fn block_on_recv(
        self,
    ) -> Result<Result<Vec<u8>, String>, tokio::sync::oneshot::error::RecvError> {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(self)
    }
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}