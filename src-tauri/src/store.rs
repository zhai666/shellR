use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use crate::session::{Connection, Folder, KnownHost};

struct StoreState {
    dir: PathBuf,
    connections: Mutex<Vec<Connection>>,
    folders: Mutex<Vec<Folder>>,
    known_hosts: Mutex<Vec<KnownHost>>,
    loaded: Mutex<bool>,
}

static STORE: OnceLock<StoreState> = OnceLock::new();

pub fn store() -> &'static StoreState {
    STORE.get_or_init(|| {
        let dir = data_dir();
        let _ = fs::create_dir_all(&dir);
        StoreState {
            dir,
            connections: Mutex::new(Vec::new()),
            folders: Mutex::new(Vec::new()),
            known_hosts: Mutex::new(Vec::new()),
            loaded: Mutex::new(false),
        }
    })
}

fn data_dir() -> PathBuf {
    let base = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
    let new = base.join("shellR");
    let old = base.join("NewShell");
    // 一次性迁移旧数据目录
    if !new.exists() && old.exists() {
        let _ = std::fs::rename(&old, &new);
    }
    new
}

pub fn ensure_loaded() {
    let st = store();
    let mut loaded = st.loaded.lock().unwrap();
    if *loaded {
        return;
    }
    *loaded = true;
    drop(loaded);

    let conn_path = st.dir.join("connections.json");
    if let Ok(data) = fs::read_to_string(&conn_path) {
        if let Ok(list) = serde_json::from_str::<Vec<Connection>>(&data) {
            *st.connections.lock().unwrap() = list;
        }
    }
    let folder_path = st.dir.join("folders.json");
    if let Ok(data) = fs::read_to_string(&folder_path) {
        if let Ok(list) = serde_json::from_str::<Vec<Folder>>(&data) {
            *st.folders.lock().unwrap() = list;
        }
    }
    let kh_path = st.dir.join("known_hosts.json");
    if let Ok(data) = fs::read_to_string(&kh_path) {
        if let Ok(list) = serde_json::from_str::<Vec<KnownHost>>(&data) {
            *st.known_hosts.lock().unwrap() = list;
        }
    }
}

fn save_connections() {
    let st = store();
    let list = st.connections.lock().unwrap();
    let data = serde_json::to_string_pretty(&*list).unwrap_or_default();
    let path = st.dir.join("connections.json");
    let tmp = st.dir.join("connections.json.tmp");
    let _ = fs::write(&tmp, data);
    let _ = fs::rename(&tmp, &path);
}

fn save_folders() {
    let st = store();
    let list = st.folders.lock().unwrap();
    let data = serde_json::to_string_pretty(&*list).unwrap_or_default();
    let path = st.dir.join("folders.json");
    let tmp = st.dir.join("folders.json.tmp");
    let _ = fs::write(&tmp, data);
    let _ = fs::rename(&tmp, &path);
}

fn save_known_hosts() {
    let st = store();
    let list = st.known_hosts.lock().unwrap();
    let data = serde_json::to_string_pretty(&*list).unwrap_or_default();
    let path = st.dir.join("known_hosts.json");
    let tmp = st.dir.join("known_hosts.json.tmp");
    let _ = fs::write(&tmp, data);
    let _ = fs::rename(&tmp, &path);
}

// ---------------------------------------------------------------------------
// 连接 CRUD
// ---------------------------------------------------------------------------

pub fn list_connections() -> Vec<Connection> {
    ensure_loaded();
    store().connections.lock().unwrap().clone()
}

pub fn list_folders() -> Vec<Folder> {
    ensure_loaded();
    store().folders.lock().unwrap().clone()
}

pub fn upsert_connection(conn: Connection) {
    ensure_loaded();
    let mut list = store().connections.lock().unwrap();
    match list.iter_mut().find(|c| c.id == conn.id) {
        Some(existing) => *existing = conn,
        None => list.push(conn),
    }
    drop(list);
    save_connections();
}

pub fn delete_connection(id: &str) {
    ensure_loaded();
    let mut list = store().connections.lock().unwrap();
    list.retain(|c| c.id != id);
    drop(list);
    save_connections();
}

pub fn upsert_folder(folder: Folder) {
    ensure_loaded();
    let mut list = store().folders.lock().unwrap();
    match list.iter_mut().find(|f| f.id == folder.id) {
        Some(existing) => *existing = folder,
        None => list.push(folder),
    }
    drop(list);
    save_folders();
}

pub fn delete_folder(id: &str) {
    ensure_loaded();
    let mut list = store().folders.lock().unwrap();
    list.retain(|f| f.id != id);
    drop(list);
    save_folders();
    // 删除文件夹下的连接
    let mut conns = store().connections.lock().unwrap();
    conns.retain(|c| c.parent_id != id);
    drop(conns);
    save_connections();
}

// ---------------------------------------------------------------------------
// known_hosts
// ---------------------------------------------------------------------------

pub fn known_hosts_host() -> String {
    // 由调用方在闭包中设置；此处返回占位（实际使用 add_known_host 直接写入）
    String::new()
}

pub fn add_known_host(kh: &KnownHost) {
    ensure_loaded();
    let mut list = store().known_hosts.lock().unwrap();
    if let Some(existing) = list.iter_mut().find(|k| k.host == kh.host) {
        existing.key = kh.key.clone();
    } else {
        list.push(kh.clone());
    }
    drop(list);
    save_known_hosts();
}

pub fn lookup_known_host(host: &str, key: &str) -> Option<bool> {
    ensure_loaded();
    let list = store().known_hosts.lock().unwrap();
    list.iter().find(|k| k.host == host).map(|k| k.key == key)
}

pub fn list_known_hosts() -> Vec<KnownHost> {
    ensure_loaded();
    store().known_hosts.lock().unwrap().clone()
}

pub fn remove_known_host(host: &str) {
    ensure_loaded();
    let mut list = store().known_hosts.lock().unwrap();
    list.retain(|k| k.host != host);
    drop(list);
    save_known_hosts();
}