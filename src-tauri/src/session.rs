use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::FileAttributes;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::oneshot;

// ---------------------------------------------------------------------------
// 数据模型
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Connection {
    pub id: String,
    pub name: String,
    pub parent_id: String, // "root" 或文件夹 id
    pub host: String,
    pub port: u32,
    pub user_name: String,
    pub auth_type: String, // "password" | "key"
    pub password: String,  // 存储时加密
    pub private_key: String,
    pub key_passphrase: String,
    pub description: String,
    pub order: i64,
    pub create_time: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Folder {
    pub id: String,
    pub name: String,
    pub parent_id: String,
    pub order: i64,
    pub create_time: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownHost {
    pub host: String,
    pub key: String, // base64 公钥
}

#[derive(Debug, Clone, Serialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_link: bool,
    pub size: u64,
    pub modified: i64, // unix 秒
    pub mode: u32,
    pub uid: u32,
    pub gid: u32,
    pub user: String,
    pub group: String,
}

// ---------------------------------------------------------------------------
// 会话命令
// ---------------------------------------------------------------------------

pub enum SessionCmd {
    TermInput(Vec<u8>),
    Resize { cols: u32, rows: u32 },
    SftpList { path: String, tx: oneshot::Sender<Result<Vec<FileEntry>, String>> },
    SftpMkdir { path: String, tx: oneshot::Sender<Result<(), String>> },
    SftpRemove { path: String, recursive: bool, tx: oneshot::Sender<Result<(), String>> },
    SftpRename { from: String, to: String, tx: oneshot::Sender<Result<(), String>> },
    SftpChmod { path: String, mode: u32, tx: oneshot::Sender<Result<(), String>> },
    SftpReadFile { path: String, tx: oneshot::Sender<Result<String, String>> },
    SftpWriteFile { path: String, content: String, tx: oneshot::Sender<Result<(), String>> },
    SftpCanonicalize { tx: oneshot::Sender<Result<String, String>> },
    Upload {
        task_id: String,
        remote_path: String,
        chunks: Vec<Vec<u8>>,
        total: u64,
        cancel: Arc<AtomicBool>,
    },
    Download {
        task_id: String,
        remote_path: String,
        cancel: Arc<AtomicBool>,
        tx: oneshot::Sender<Result<Vec<u8>, String>>,
    },
    Disconnect,
}

#[derive(Clone)]
pub struct SessionState {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u32,
    pub user: String,
    pub conn: Connection,
    pub cmd_tx: Sender<SessionCmd>,
    pub monitor_cancel: Arc<AtomicBool>,
}

pub struct SessionManager {
    pub sessions: Mutex<HashMap<String, SessionState>>,
}

use std::collections::HashMap;

static MANAGER: OnceLock<SessionManager> = OnceLock::new();

pub fn manager() -> &'static SessionManager {
    MANAGER.get_or_init(|| SessionManager { sessions: Mutex::new(HashMap::new()) })
}

// ---------------------------------------------------------------------------
// 事件发射辅助
// ---------------------------------------------------------------------------

fn emit(app: &AppHandle, event: &str, session_id: &str, payload: serde_json::Value) {
    let _ = app.emit(
        event,
        serde_json::json!({ "sessionId": session_id, "payload": payload }),
    );
}

// ---------------------------------------------------------------------------
// SSH Handler（主机指纹记录）
// ---------------------------------------------------------------------------

pub struct Handler {
    pub host: String,
}

impl russh::client::Handler for Handler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &russh::keys::ssh_key::PublicKey,
    ) -> Result<bool, Self::Error> {
        let key_b64 = base64::engine::general_purpose::STANDARD
            .encode(server_public_key.to_bytes().unwrap_or_default());
        crate::store::add_known_host(&KnownHost {
            host: self.host.clone(),
            key: key_b64,
        });
        Ok(true)
    }
}

// ---------------------------------------------------------------------------
// SSH 连接建立
// ---------------------------------------------------------------------------

async fn connect_ssh(
    host: &str,
    port: u32,
    user: &str,
    password: &str,
    private_key: &str,
    passphrase: &str,
) -> Result<russh::client::Handle<Handler>, String> {
    let config = Arc::new(russh::client::Config::default());
    let addr = format!("{}:{}", host, port);
    let stream = tokio::net::TcpStream::connect(&addr)
        .await
        .map_err(|e| format!("TCP 连接失败 {}: {}", addr, e))?;

    let handler = Handler { host: addr.clone() };
    let mut handle = russh::client::connect_stream(config, stream, handler)
        .await
        .map_err(|e| format!("SSH 握手失败: {}", e))?;

    // 认证
    if !private_key.trim().is_empty() {
        let key = russh::keys::ssh_key::PrivateKey::from_openssh(private_key)
            .map_err(|e| format!("私钥解析失败: {}", e))?;
        let key = if key.is_encrypted() {
            key.decrypt(passphrase)
                .map_err(|e| format!("私钥解密失败（口令错误？）: {}", e))?
        } else {
            key
        };
        let key = russh::keys::PrivateKeyWithHashAlg::new(Arc::new(key), None);
        let result = handle
            .authenticate_publickey(user, key)
            .await
            .map_err(|e| format!("私钥认证失败: {}", e))?;
        if !result.success() {
            return Err("私钥认证被拒绝".into());
        }
    } else {
        let result = handle
            .authenticate_password(user, password)
            .await
            .map_err(|e| format!("认证失败: {}", e))?;
        if !result.success() {
            return Err("密码认证被拒绝".into());
        }
    }

    Ok(handle)
}

// ---------------------------------------------------------------------------
// 会话线程
// ---------------------------------------------------------------------------

pub fn spawn_session(app: AppHandle, conn: Connection, password: String) -> Result<String, String> {
    let session_id = format!("sess-{}", rand_str(8));
    let sid = session_id.clone();
    let (cmd_tx, cmd_rx) = mpsc::channel::<SessionCmd>();

    let state = SessionState {
        id: session_id.clone(),
        name: conn.name.clone(),
        host: conn.host.clone(),
        port: conn.port,
        user: conn.user_name.clone(),
        conn: conn.clone(),
        cmd_tx: cmd_tx.clone(),
        monitor_cancel: Arc::new(AtomicBool::new(false)),
    };
    manager().sessions.lock().unwrap().insert(session_id.clone(), state);

    std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(session_main(app, conn, password, sid, cmd_rx));
    });

    Ok(session_id)
}

async fn session_main(
    app: AppHandle,
    conn: Connection,
    password: String,
    session_id: String,
    mut cmd_rx: mpsc::Receiver<SessionCmd>,
) {
    emit(&app, "session-status", &session_id, serde_json::json!({ "status": "connecting" }));

    // 主 SSH 连接（终端）
    let handle = match connect_ssh(
        &conn.host,
        conn.port,
        &conn.user_name,
        &password,
        &conn.private_key,
        &conn.key_passphrase,
    )
    .await
    {
        Ok(h) => h,
        Err(e) => {
            emit(&app, "session-status", &session_id, serde_json::json!({ "status": "error", "message": e }));
            emit(&app, "term-data", &session_id, serde_json::json!({ "data": format!("\r\n\x1b[31m{}\x1b[0m\r\n", e) }));
            cleanup(&session_id);
            return;
        }
    };

    // 打开 Shell 通道
    let channel = match handle.channel_open_session().await {
        Ok(c) => c,
        Err(e) => {
            emit(&app, "session-status", &session_id, serde_json::json!({ "status": "error", "message": format!("打开通道失败: {}", e) }));
            cleanup(&session_id);
            return;
        }
    };
    let _ = channel
        .request_pty(true, "xterm-256color", 120, 40, 0, 0, &[])
        .await;
    if channel.request_shell(true).await.is_err() {
        emit(&app, "session-status", &session_id, serde_json::json!({ "status": "error", "message": "请求 Shell 失败" }));
        cleanup(&session_id);
        return;
    }

    // 拆分读写半通道，避免借用冲突
    let (mut read_half, write_half) = channel.split();
    let mut reader = read_half.make_reader();

    // 注入 OSC 7 工作目录跟踪：每次提示符前输出当前目录，前端据此同步文件面板
    let setup =
        "PROMPT_COMMAND='printf \"\\033]7;file://%s\\007\" \"$PWD\"'; printf \"\\033]7;file://%s\\007\" \"$PWD\"\n";
    let _ = write_half.data(setup.as_bytes()).await;

    // SFTP 连接（独立 SSH 连接）
    let mut sftp: Option<SftpSession> = None;
    if let Ok(sftp_handle) = connect_ssh(
        &conn.host,
        conn.port,
        &conn.user_name,
        &password,
        &conn.private_key,
        &conn.key_passphrase,
    )
    .await
    {
        if let Ok(sftp_channel) = sftp_handle.channel_open_session().await {
            let sftp_channel = sftp_channel;
            if sftp_channel.request_subsystem(true, "sftp").await.is_ok() {
                let stream = sftp_channel.into_stream();
                sftp = SftpSession::new(stream).await.ok();
            }
        }
    }

    emit(&app, "session-status", &session_id, serde_json::json!({ "status": "connected" }));

    // 启动监控
    let monitor_cancel = {
        let mgr = manager();
        let st = mgr
            .sessions
            .lock()
            .unwrap()
            .get(&session_id)
            .map(|s| s.monitor_cancel.clone());
        st.unwrap_or_else(|| Arc::new(AtomicBool::new(false)))
    };
    let mon_app = app.clone();
    let mon_conn = conn.clone();
    let mon_sid = session_id.clone();
    let mon_cancel = monitor_cancel.clone();
    std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(crate::monitor::run_monitor(mon_app, mon_conn, mon_sid, mon_cancel));
    });

    // 主循环
    let mut term_out_buf: Vec<u8> = Vec::with_capacity(8192);
    let mut tick = tokio::time::interval(tokio::time::Duration::from_millis(50));

    loop {
        tokio::select! {
            read_res = reader.read_buf(&mut term_out_buf) => {
                match read_res {
                    Ok(0) | Err(_) => {
                        break;
                    }
                    Ok(_) => {
                        if term_out_buf.len() >= 4096 {
                            let data = std::mem::take(&mut term_out_buf);
                            let s = String::from_utf8_lossy(&data).to_string();
                            emit(&app, "term-data", &session_id, serde_json::json!({ "data": s }));
                        }
                    }
                }
            }
            _ = tick.tick() => {
                if !term_out_buf.is_empty() {
                    let data = std::mem::take(&mut term_out_buf);
                    let s = String::from_utf8_lossy(&data).to_string();
                    emit(&app, "term-data", &session_id, serde_json::json!({ "data": s }));
                }
            }
            cmd = recv_cmd(&mut cmd_rx) => {
                match cmd {
                    None => break,
                    Some(SessionCmd::TermInput(data)) => {
                        let _ = write_half.data(data.as_slice()).await;
                    }
                    Some(SessionCmd::Resize { cols, rows }) => {
                        let _ = write_half.window_change(cols, rows, 0, 0).await;
                    }
                    Some(SessionCmd::SftpList { path, tx }) => {
                        let r = handle_list(&mut sftp, &path).await;
                        let _ = tx.send(r);
                    }
                    Some(SessionCmd::SftpMkdir { path, tx }) => {
                        let r = handle_mkdir(&mut sftp, &path).await;
                        let _ = tx.send(r);
                    }
                    Some(SessionCmd::SftpRemove { path, recursive, tx }) => {
                        let r = handle_remove(&mut sftp, &path, recursive).await;
                        let _ = tx.send(r);
                    }
                    Some(SessionCmd::SftpRename { from, to, tx }) => {
                        let r = handle_rename(&mut sftp, &from, &to).await;
                        let _ = tx.send(r);
                    }
                    Some(SessionCmd::SftpChmod { path, mode, tx }) => {
                        let r = handle_chmod(&mut sftp, &path, mode).await;
                        let _ = tx.send(r);
                    }
                    Some(SessionCmd::SftpReadFile { path, tx }) => {
                        let r = handle_read_file(&mut sftp, &path).await;
                        let _ = tx.send(r);
                    }
                    Some(SessionCmd::SftpWriteFile { path, content, tx }) => {
                        let r = handle_write_file(&mut sftp, &path, &content).await;
                        let _ = tx.send(r);
                    }
                    Some(SessionCmd::SftpCanonicalize { tx }) => {
                        let r = match sftp.as_mut() {
                            Some(s) => s.canonicalize("~").await.map_err(|e| e.to_string()),
                            None => Err("SFTP 未连接".into()),
                        };
                        let _ = tx.send(r);
                    }
                    Some(SessionCmd::Upload { task_id, remote_path, chunks, total, cancel }) => {
                        handle_upload(&app, &session_id, &mut sftp, &task_id, &remote_path, chunks, total, cancel).await;
                    }
                    Some(SessionCmd::Download { task_id, remote_path, cancel, tx }) => {
                        let r = handle_download(&app, &session_id, &mut sftp, &task_id, &remote_path, cancel).await;
                        let _ = tx.send(r);
                    }
                    Some(SessionCmd::Disconnect) => break,
                }
            }
        }
    }

    // 刷新剩余缓冲
    if !term_out_buf.is_empty() {
        let s = String::from_utf8_lossy(&term_out_buf).to_string();
        emit(&app, "term-data", &session_id, serde_json::json!({ "data": s }));
    }

    monitor_cancel.store(true, Ordering::Relaxed);
    cleanup(&session_id);
    emit(&app, "session-status", &session_id, serde_json::json!({ "status": "disconnected" }));
}

/// 阻塞直到有命令或通道断开（空时轮询让出，避免忙等）
async fn recv_cmd(rx: &mut mpsc::Receiver<SessionCmd>) -> Option<SessionCmd> {
    loop {
        match rx.try_recv() {
            Ok(cmd) => return Some(cmd),
            Err(mpsc::TryRecvError::Empty) => {
                tokio::time::sleep(tokio::time::Duration::from_millis(10)).await;
            }
            Err(mpsc::TryRecvError::Disconnected) => return None,
        }
    }
}

fn cleanup(session_id: &str) {
    if let Ok(mut mgr) = manager().sessions.lock() {
        mgr.remove(session_id);
    }
}

/// 通过 exec `echo $HOME` 检测家目录（比 SFTP canonicalize 更可靠）
pub async fn detect_home(conn: &Connection) -> Result<String, String> {
    let password = decode_password(&conn.password);
    let mut handle = connect_ssh(
        &conn.host,
        conn.port,
        &conn.user_name,
        &password,
        &conn.private_key,
        &conn.key_passphrase,
    )
    .await?;
    let mut channel = handle.channel_open_session().await.map_err(|e| e.to_string())?;
    channel.exec(true, "echo $HOME").await.map_err(|e| e.to_string())?;
    let mut out = String::new();
    loop {
        match channel.wait().await {
            Some(russh::ChannelMsg::Data { data }) => {
                out.push_str(&String::from_utf8_lossy(&data));
            }
            Some(russh::ChannelMsg::Eof | russh::ChannelMsg::Close) | None => break,
            _ => {}
        }
    }
    let home = out.trim().to_string();
    if home.is_empty() {
        Err("empty home".into())
    } else {
        Ok(home)
    }
}

// ---------------------------------------------------------------------------
// SFTP 操作处理
// ---------------------------------------------------------------------------

fn join_path(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{}{}", dir, name)
    } else {
        format!("{}/{}", dir, name)
    }
}

async fn handle_list(sftp: &mut Option<SftpSession>, path: &str) -> Result<Vec<FileEntry>, String> {
    let sftp = sftp.as_mut().ok_or("SFTP 未连接")?;
    let read_dir = sftp.read_dir(path).await.map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for entry in read_dir {
        let meta = entry.metadata();
        let file_type = entry.file_type();
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        out.push(FileEntry {
            name: entry.file_name(),
            path: entry.path(),
            is_dir: file_type.is_dir(),
            is_link: file_type.is_symlink(),
            size: meta.len(),
            modified,
            mode: meta.permissions.unwrap_or(0),
            uid: meta.uid.unwrap_or(0),
            gid: meta.gid.unwrap_or(0),
            user: meta.user.clone().unwrap_or_else(|| meta.uid.map(|u| u.to_string()).unwrap_or_default()),
            group: meta.group.clone().unwrap_or_else(|| meta.gid.map(|g| g.to_string()).unwrap_or_default()),
        });
    }
    Ok(out)
}

async fn handle_mkdir(sftp: &mut Option<SftpSession>, path: &str) -> Result<(), String> {
    let sftp = sftp.as_mut().ok_or("SFTP 未连接")?;
    sftp.create_dir(path).await.map_err(|e| e.to_string())
}

async fn handle_remove(sftp: &mut Option<SftpSession>, path: &str, recursive: bool) -> Result<(), String> {
    let sftp = sftp.as_mut().ok_or("SFTP 未连接")?;
    if recursive {
        remove_recursive(sftp, path).await
    } else {
        let meta = sftp.metadata(path).await.map_err(|e| e.to_string())?;
        if meta.is_dir() {
            sftp.remove_dir(path).await.map_err(|e| e.to_string())
        } else {
            sftp.remove_file(path).await.map_err(|e| e.to_string())
        }
    }
}

fn remove_recursive<'a>(
    sftp: &'a mut SftpSession,
    path: &'a str,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>> {
    Box::pin(async move {
        let meta = sftp.metadata(path).await.map_err(|e| e.to_string())?;
        if meta.is_dir() {
            let read_dir = sftp.read_dir(path).await.map_err(|e| e.to_string())?;
            let names: Vec<String> = read_dir.map(|e| e.file_name()).collect();
            for name in names {
                remove_recursive(sftp, &join_path(path, &name)).await?;
            }
            sftp.remove_dir(path).await.map_err(|e| e.to_string())
        } else {
            sftp.remove_file(path).await.map_err(|e| e.to_string())
        }
    })
}

async fn handle_rename(sftp: &mut Option<SftpSession>, from: &str, to: &str) -> Result<(), String> {
    let sftp = sftp.as_mut().ok_or("SFTP 未连接")?;
    sftp.rename(from, to).await.map_err(|e| e.to_string())
}

async fn handle_chmod(sftp: &mut Option<SftpSession>, path: &str, mode: u32) -> Result<(), String> {
    let sftp = sftp.as_mut().ok_or("SFTP 未连接")?;
    let mut attr = FileAttributes::default();
    attr.permissions = Some(mode);
    sftp.set_metadata(path, attr).await.map_err(|e| e.to_string())
}

async fn handle_read_file(sftp: &mut Option<SftpSession>, path: &str) -> Result<String, String> {
    let sftp = sftp.as_mut().ok_or("SFTP 未连接")?;
    let buf = sftp.read(path).await.map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&buf).to_string())
}

async fn handle_write_file(sftp: &mut Option<SftpSession>, path: &str, content: &str) -> Result<(), String> {
    let sftp = sftp.as_mut().ok_or("SFTP 未连接")?;
    let mut file = sftp.create(path).await.map_err(|e| e.to_string())?;
    file.write_all(content.as_bytes()).await.map_err(|e| e.to_string())?;
    file.shutdown().await.map_err(|e| e.to_string())?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn handle_upload(
    app: &AppHandle,
    session_id: &str,
    sftp: &mut Option<SftpSession>,
    task_id: &str,
    remote_path: &str,
    chunks: Vec<Vec<u8>>,
    total: u64,
    cancel: Arc<AtomicBool>,
) {
    let sftp = match sftp.as_mut() {
        Some(s) => s,
        None => {
            emit(app, "transfer", session_id, serde_json::json!({
                "taskId": task_id, "transferred": 0, "total": total, "status": "failed", "error": "SFTP 未连接"
            }));
            return;
        }
    };
    let mut file = match sftp.create(remote_path).await {
        Ok(f) => f,
        Err(e) => {
            emit(app, "transfer", session_id, serde_json::json!({
                "taskId": task_id, "transferred": 0, "total": total, "status": "failed", "error": e.to_string()
            }));
            return;
        }
    };
    let mut transferred: u64 = 0;
    for chunk in chunks {
        if cancel.load(Ordering::Relaxed) {
            let _ = file.shutdown().await;
            emit(app, "transfer", session_id, serde_json::json!({
                "taskId": task_id, "transferred": transferred, "total": total, "status": "cancelled", "error": ""
            }));
            return;
        }
        if file.write_all(&chunk).await.is_err() {
            emit(app, "transfer", session_id, serde_json::json!({
                "taskId": task_id, "transferred": transferred, "total": total, "status": "failed", "error": "写入失败"
            }));
            return;
        }
        transferred += chunk.len() as u64;
        emit(app, "transfer", session_id, serde_json::json!({
            "taskId": task_id, "transferred": transferred, "total": total, "status": "running", "error": ""
        }));
    }
    let _ = file.shutdown().await;
    emit(app, "transfer", session_id, serde_json::json!({
        "taskId": task_id, "transferred": transferred, "total": total, "status": "done", "error": ""
    }));
}

async fn handle_download(
    app: &AppHandle,
    session_id: &str,
    sftp: &mut Option<SftpSession>,
    task_id: &str,
    remote_path: &str,
    cancel: Arc<AtomicBool>,
) -> Result<Vec<u8>, String> {
    let sftp = sftp.as_mut().ok_or("SFTP 未连接")?;
    let mut file = sftp.open(remote_path).await.map_err(|e| e.to_string())?;
    let size = file.metadata().await.map(|m| m.len()).unwrap_or(0);
    let mut buf = Vec::new();
    let mut chunk = vec![0u8; 64 * 1024];
    let mut transferred: u64 = 0;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        let n = file.read(&mut chunk).await.map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        transferred += n as u64;
        emit(app, "transfer", session_id, serde_json::json!({
            "taskId": task_id, "transferred": transferred, "total": size, "status": "running", "error": ""
        }));
    }
    Ok(buf)
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

pub fn rand_str(len: usize) -> String {
    use rand::Rng;
    const CHARS: &[u8] = b"abcdefghijkmnopqrstuvwxyz23456789";
    let mut rng = rand::thread_rng();
    (0..len)
        .map(|_| CHARS[rng.gen_range(0..CHARS.len())] as char)
        .collect()
}

const SECRET_KEY: &[u8] = b"newshell-secret-key-2024";

pub fn decode_password(enc: &str) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(enc)
        .ok()
        .and_then(|bytes| {
            let decrypted: Vec<u8> = bytes
                .iter()
                .enumerate()
                .map(|(i, b)| b ^ SECRET_KEY[i % SECRET_KEY.len()])
                .collect();
            String::from_utf8(decrypted).ok()
        })
        .unwrap_or_else(|| enc.to_string())
}

pub fn encode_password(plain: &str) -> String {
    use base64::Engine;
    let encrypted: Vec<u8> = plain
        .bytes()
        .enumerate()
        .map(|(i, b)| b ^ SECRET_KEY[i % SECRET_KEY.len()])
        .collect();
    base64::engine::general_purpose::STANDARD.encode(encrypted)
}

#[allow(dead_code)]
fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}