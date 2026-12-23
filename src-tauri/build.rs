use std::path::{Path, PathBuf};

fn main() {
    ensure_mingw_in_path();
    tauri_build::build()
}

/// windows-gnu 目标下 tauri-build 会调用 `windres` 编译资源文件，
/// 而 windres 预处理需要 gcc。若当前 PATH 中找不到 gcc，则把常见的
/// MinGW bin 目录前置到 PATH，保证 windres / gcc 可被找到。
fn ensure_mingw_in_path() {
    if find_in_path("gcc.exe").is_some() {
        return;
    }
    for dir in mingw_candidates() {
        if dir.join("gcc.exe").is_file() {
            let current = std::env::var_os("PATH").unwrap_or_default();
            if let Ok(new_path) = std::env::join_paths(
                std::iter::once(dir.clone()).chain(std::env::split_paths(&current)),
            ) {
                std::env::set_var("PATH", new_path);
            }
            return;
        }
    }
}

fn find_in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|p| p.is_file())
}

fn mingw_candidates() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = std::env::var_os("USERPROFILE") {
        let home = Path::new(&home);
        dirs.push(home.join("mingw64").join("bin"));
        dirs.push(home.join("mingw32").join("bin"));
    }
    if let Some(home) = std::env::var_os("HOME") {
        let home = Path::new(&home);
        dirs.push(home.join("mingw64").join("bin"));
    }
    dirs.push(PathBuf::from("C:/mingw64/bin"));
    dirs.push(PathBuf::from("C:/msys64/mingw64/bin"));
    dirs.push(PathBuf::from("C:/msys64/ucrt64/bin"));
    dirs
}