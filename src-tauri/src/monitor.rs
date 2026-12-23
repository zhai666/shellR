use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use russh::ChannelMsg;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::session::Connection;

const COLLECT_SCRIPT: &str = r#"
echo '###CPU###'
head -n 1 /proc/stat 2>/dev/null
echo '###MEM###'
grep -E '^(MemTotal|MemFree|MemAvailable|Buffers|Cached|SwapTotal|SwapFree|Shmem):' /proc/meminfo 2>/dev/null
echo '###LOAD###'
cat /proc/loadavg 2>/dev/null
echo '###UPTIME###'
cat /proc/uptime 2>/dev/null
echo '###NET###'
cat /proc/net/dev 2>/dev/null
echo '###DISK###'
df -Pk 2>/dev/null
echo '###PROC###'
ps -eo pid,ppid,user,pcpu,pmem,rss,stat,comm --sort=-pcpu 2>/dev/null | head -n 51
echo '###PORT###'
ss -tulnp 2>/dev/null || netstat -tulnp 2>/dev/null
echo '###CONN###'
ss -tanp 2>/dev/null | head -n 200 || netstat -tanp 2>/dev/null | head -n 200
echo '###END###'
"#;

const STATIC_SCRIPT: &str = r#"
echo '###OS###'
uname -srm 2>/dev/null
head -n 6 /etc/os-release 2>/dev/null
hostname 2>/dev/null
echo '###CPUINFO###'
lscpu 2>/dev/null | head -n 30 || grep -m 1 'model name' /proc/cpuinfo 2>/dev/null
echo '###IP###'
ip -br addr 2>/dev/null || ifconfig 2>/dev/null
echo '###END###'
"#;

pub async fn run_monitor(
    app: AppHandle,
    conn: Connection,
    session_id: String,
    cancel: Arc<AtomicBool>,
) {
    // 建立监控专用 SSH 连接
    let mut client = match connect_monitor(&conn).await {
        Ok(c) => c,
        Err(_) => return,
    };

    // 静态信息（一次）
    if let Some(info) = exec_collect(&mut client, STATIC_SCRIPT).await {
        let parsed = parse_static(&info);
        let _ = app.emit(
            "monitor-static",
            json!({ "sessionId": session_id, "payload": parsed }),
        );
    }

    let mut interval = tokio::time::interval(tokio::time::Duration::from_secs(2));
    let mut prev_cpu: Option<Vec<u64>> = None;
    let mut prev_net: Option<(HashMap<String, (u64, u64)>, u64)> = None;

    loop {
        interval.tick().await;
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let output = match exec_collect(&mut client, COLLECT_SCRIPT).await {
            Some(o) => o,
            None => continue,
        };
        let sample = parse_sample(&output, prev_cpu.as_ref(), prev_net.as_ref());
        // 更新差值基线
        if let Some(cpu) = sample.get("cpuRaw").and_then(|v| v.as_array()) {
            let nums: Vec<u64> = cpu.iter().filter_map(|v| v.as_u64()).collect();
            if !nums.is_empty() {
                prev_cpu = Some(nums);
            }
        }
        if let Some(net) = sample.get("netRaw").and_then(|v| v.as_object()) {
            let mut map = HashMap::new();
            for (k, v) in net {
                if let (Some(rx), Some(tx)) = (v.get("rx").and_then(|x| x.as_u64()), v.get("tx").and_then(|x| x.as_u64())) {
                    map.insert(k.clone(), (rx, tx));
                }
            }
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            prev_net = Some((map, now));
        }
        let _ = app.emit(
            "monitor-sample",
            json!({ "sessionId": session_id, "payload": sample }),
        );
    }
}

async fn connect_monitor(conn: &Connection) -> Result<russh::client::Handle<crate::session::Handler>, String> {
    let addr = format!("{}:{}", conn.host, conn.port);
    let stream = tokio::net::TcpStream::connect(&addr)
        .await
        .map_err(|e| e.to_string())?;
    let config = std::sync::Arc::new(russh::client::Config::default());
    let handler = crate::session::Handler { host: addr.clone() };
    let mut client = russh::client::connect_stream(config, stream, handler)
        .await
        .map_err(|e| e.to_string())?;
    let password = crate::session::decode_password(&conn.password);
    let status = client
        .authenticate_password(&conn.user_name, &password)
        .await
        .map_err(|e| e.to_string())?;
    if !status.success() {
        return Err("monitor auth failed".into());
    }
    Ok(client)
}

async fn exec_collect(
    client: &mut russh::client::Handle<crate::session::Handler>,
    script: &str,
) -> Option<String> {
    let mut channel = match client.channel_open_session().await {
        Ok(c) => c,
        Err(_) => return None,
    };
    if channel.exec(true, script).await.is_err() {
        return None;
    }
    let mut output = String::new();
    loop {
        match channel.wait().await {
            Some(ChannelMsg::Data { data }) => {
                output.push_str(&String::from_utf8_lossy(&data));
            }
            Some(ChannelMsg::Eof | ChannelMsg::Close) | None => break,
            _ => {}
        }
    }
    if output.is_empty() {
        None
    } else {
        Some(output)
    }
}

// ---------------------------------------------------------------------------
// 解析
// ---------------------------------------------------------------------------

fn section(output: &str, name: &str) -> String {
    let start = format!("###{}###", name);
    let end = "###END###";
    match output.find(&start) {
        Some(s) => {
            let rest = &output[s + start.len()..];
            match rest.find(end) {
                Some(e) => rest[..e].trim().to_string(),
                None => rest.trim().to_string(),
            }
        }
        None => String::new(),
    }
}

fn parse_static(output: &str) -> Value {
    let os = section(output, "OS");
    let cpuinfo = section(output, "CPUINFO");
    let ip = section(output, "IP");
    let mut os_name = String::new();
    let mut kernel = String::new();
    let mut arch = String::new();
    let mut hostname = String::new();
    for (i, line) in os.lines().enumerate() {
        if i == 0 {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 3 {
                kernel = parts[1].to_string();
                arch = parts[2].to_string();
            }
        } else if line.contains("PRETTY_NAME") {
            os_name = line
                .split('=')
                .nth(1)
                .map(|s| s.trim_matches('"').to_string())
                .unwrap_or_default();
        } else if i == 2 {
            hostname = line.trim().to_string();
        }
    }
    let mut cpu_model = String::new();
    let mut cores = 0u32;
    for line in cpuinfo.lines() {
        if line.contains("Model name") || line.contains("model name") {
            cpu_model = line.split(':').nth(1).map(|s| s.trim().to_string()).unwrap_or_default();
        }
        if line.starts_with("CPU(s):") || line.starts_with("CPU(s) :") {
            cores = line.split(':').nth(1).and_then(|s| s.trim().parse().ok()).unwrap_or(0);
        }
    }
    json!({
        "osName": os_name,
        "kernel": kernel,
        "arch": arch,
        "hostname": hostname,
        "cpuModel": cpu_model,
        "cores": cores,
        "netInfo": ip.lines().collect::<Vec<_>>(),
    })
}

fn parse_sample(
    output: &str,
    prev_cpu: Option<&Vec<u64>>,
    prev_net: Option<&(HashMap<String, (u64, u64)>, u64)>,
) -> Value {
    // CPU
    let cpu_section = section(output, "CPU");
    let mut cpu_percent = 0.0f64;
    let mut cpu_raw: Vec<u64> = Vec::new();
    if let Some(line) = cpu_section.lines().find(|l| l.starts_with("cpu ")) {
        let nums: Vec<u64> = line
            .split_whitespace()
            .skip(1)
            .filter_map(|s| s.parse().ok())
            .collect();
        if let Some(prev) = prev_cpu {
            let total: u64 = nums.iter().sum();
            let prev_total: u64 = prev.iter().sum();
            let idle = nums.get(3).map(|x| x + nums.get(4).unwrap_or(&0)).unwrap_or(0);
            let prev_idle = prev.get(3).map(|x| x + prev.get(4).unwrap_or(&0)).unwrap_or(0);
            let dt = total.saturating_sub(prev_total);
            let di = idle.saturating_sub(prev_idle);
            if dt > 0 {
                cpu_percent = ((dt - di) as f64 / dt as f64) * 100.0;
            }
        }
        cpu_raw = nums;
    }

    // MEM
    let mem_section = section(output, "MEM");
    let mut mem_total = 0u64;
    let mut mem_avail = 0u64;
    let mut swap_total = 0u64;
    let mut swap_free = 0u64;
    for line in mem_section.lines() {
        let mut parts = line.split_whitespace();
        let key = parts.next().unwrap_or("").trim_end_matches(':');
        let val = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
        match key {
            "MemTotal" => mem_total = val,
            "MemAvailable" => mem_avail = val,
            "SwapTotal" => swap_total = val,
            "SwapFree" => swap_free = val,
            _ => {}
        }
    }
    let mem_used = mem_total.saturating_sub(mem_avail);
    let mem_percent = if mem_total > 0 {
        (mem_used as f64 / mem_total as f64) * 100.0
    } else {
        0.0
    };
    let swap_used = swap_total.saturating_sub(swap_free);
    let swap_percent = if swap_total > 0 {
        (swap_used as f64 / swap_total as f64) * 100.0
    } else {
        0.0
    };

    // LOAD / UPTIME
    let load_section = section(output, "LOAD");
    let load: Vec<f64> = load_section
        .split_whitespace()
        .take(3)
        .filter_map(|s| s.parse().ok())
        .collect();
    let uptime_section = section(output, "UPTIME");
    // /proc/uptime 首字段带小数（如 "259200.42"），需先按 f64 解析再取整
    let uptime_secs: u64 = uptime_section
        .split_whitespace()
        .next()
        .and_then(|s| s.parse::<f64>().ok())
        .map(|f| f as u64)
        .unwrap_or(0);

    // NET
    let net_section = section(output, "NET");
    let mut net_map: HashMap<String, (u64, u64)> = HashMap::new();
    for line in net_section.lines() {
        if !line.contains(':') {
            continue;
        }
        let mut parts = line.split(':');
        let iface = parts.next().unwrap_or("").trim().to_string();
        if iface == "lo" || iface.is_empty() {
            continue;
        }
        let nums: Vec<u64> = parts
            .next()
            .unwrap_or("")
            .split_whitespace()
            .filter_map(|s| s.parse().ok())
            .collect();
        if nums.len() >= 9 {
            net_map.insert(iface, (nums[0], nums[8]));
        }
    }
    let mut rx_rate = 0.0f64;
    let mut tx_rate = 0.0f64;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    if let Some((prev_map, prev_time)) = prev_net {
        let dt = now.saturating_sub(*prev_time);
        if dt > 0 {
            let mut cur_rx = 0u64;
            let mut cur_tx = 0u64;
            let mut prev_rx = 0u64;
            let mut prev_tx = 0u64;
            for (k, (rx, tx)) in &net_map {
                cur_rx += rx;
                cur_tx += tx;
                if let Some((prx, ptx)) = prev_map.get(k) {
                    prev_rx += prx;
                    prev_tx += ptx;
                }
            }
            rx_rate = cur_rx.saturating_sub(prev_rx) as f64 / (dt as f64 / 1000.0);
            tx_rate = cur_tx.saturating_sub(prev_tx) as f64 / (dt as f64 / 1000.0);
        }
    }

    // DISK
    let disk_section = section(output, "DISK");
    let mut disks: Vec<Value> = Vec::new();
    for line in disk_section.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 6 {
            continue;
        }
        let fs_name = cols[0];
        if fs_name.starts_with("tmpfs") || fs_name.starts_with("devtmpfs") || fs_name.starts_with("overlay") || fs_name.starts_with("shm") {
            continue;
        }
        let total_kb: u64 = cols[1].parse().unwrap_or(0);
        let used_kb: u64 = cols[2].parse().unwrap_or(0);
        let avail_kb: u64 = cols[3].parse().unwrap_or(0);
        let mount = cols[5..].join(" ");
        let usage = if total_kb > 0 {
            (used_kb as f64 / total_kb as f64) * 100.0
        } else {
            0.0
        };
        disks.push(json!({
            "mount": mount,
            "total": total_kb * 1024,
            "used": used_kb * 1024,
            "avail": avail_kb * 1024,
            "usage": usage,
        }));
    }

    // PROC
    let proc_section = section(output, "PROC");
    let mut processes: Vec<Value> = Vec::new();
    for line in proc_section.lines().skip(1) {
        // ps 输出有前导空格，用 split_whitespace 避免列错位
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 9 {
            continue;
        }
        processes.push(json!({
            "pid": cols[0],
            "ppid": cols[1],
            "user": cols[2],
            "cpu": cols[3].parse::<f64>().unwrap_or(0.0),
            "mem": cols[4].parse::<f64>().unwrap_or(0.0),
            "rss": cols[5].parse::<u64>().unwrap_or(0),
            "stat": cols[6],
            "comm": cols[8..].join(" "),
        }));
    }

    // PORT / CONN
    let port_section = section(output, "PORT");
    let mut ports: Vec<Value> = Vec::new();
    for line in port_section.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 6 {
            continue;
        }
        ports.push(json!({
            "proto": cols[0],
            "local": format!("{}:{}", cols[4].rsplit(':').next().unwrap_or(""), cols[4].rsplit(':').next().unwrap_or("")),
            "localAddr": cols[4],
            "state": if cols[0].contains("udp") { "UDP" } else { "LISTEN" },
            "process": extract_process(&cols[cols.len() - 1]),
        }));
    }
    let conn_section = section(output, "CONN");
    let mut conns: Vec<Value> = Vec::new();
    for line in conn_section.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 5 {
            continue;
        }
        conns.push(json!({
            "proto": cols[0],
            "local": cols[3],
            "remote": cols[4],
            "state": cols[1],
            "process": if cols.len() > 5 { extract_process(cols[5]) } else { String::new() },
        }));
    }

    json!({
        "timestamp": now,
        "cpu": cpu_percent,
        "cpuRaw": cpu_raw,
        "memTotal": mem_total * 1024,
        "memUsed": mem_used * 1024,
        "memPercent": mem_percent,
        "swapTotal": swap_total * 1024,
        "swapUsed": swap_used * 1024,
        "swapPercent": swap_percent,
        "load": load,
        "uptime": uptime_secs,
        "netRxRate": rx_rate,
        "netTxRate": tx_rate,
        "netRaw": net_map.iter().map(|(k, v)| (k.clone(), json!({ "rx": v.0, "tx": v.1 }))).collect::<serde_json::Map<_, _>>(),
        "disks": disks,
        "processes": processes,
        "ports": ports,
        "connections": conns,
    })
}

fn extract_process(s: &str) -> String {
    // 从 users:(("sshd",pid=123,fd=3)) 提取
    if let Some(start) = s.find("((\"") {
        let rest = &s[start + 3..];
        if let Some(end) = rest.find('"') {
            return rest[..end].to_string();
        }
    }
    s.to_string()
}