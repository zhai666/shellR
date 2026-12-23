# shellR

一个SSH 运维客户端，基于 [Tauri v2](https://tauri.app) + Rust + [xterm.js](https://xtermjs.org) 构建，体积小、启动快。支持 SSH 终端、SFTP 文件管理和服务器资源监控。

![shellR 截图](assets/screenshot.png)

## 功能

### 连接管理
- 连接以文件夹分组管理，支持搜索
- 认证方式：密码 / 私钥（russh 纯 Rust 实现，无外部依赖）
- 密码本地加密存储，支持 known_hosts 管理
- 快速连接列表，双击即连

### 终端
- 多标签页会话，基于 xterm.js（含搜索、超链接插件）
- 命令栏：Enter 发送、Alt+↑ 历史、Tab 补全
- 常用命令分组收藏，一键发送

### SFTP 文件管理
- 远程文件浏览：上传、下载、新建目录、重命名、删除、权限（chmod）
- 文件排序、显示隐藏文件、路径跳转
- 传输任务进度条，可随时取消

### 服务器监控
- CPU / 内存 / 交换分区实时占用与历史曲线
- 进程列表（可搜索、可结束进程）
- 网络：监听端口与活动连接
- 磁盘使用情况、系统运行时间、负载

## 下载安装

从 [Releases](https://github.com/zhai666/shellR/releases) 或仓库中的安装包直接安装：

- `shellR_0.1.0_x64-setup.exe` — Windows x64 安装包，下载后运行即可

## 从源码构建

需要 [Rust](https://rustup.rs)、[Node.js](https://nodejs.org) 和 Tauri 的前置依赖（Windows 上还需 WebView2 与 MSVC 构建工具）。

```bash
# 安装前端依赖
npm install

# 开发模式运行
npx tauri dev

# 打包安装包
npx tauri build
```

## 技术栈

| 层 | 技术 |
| --- | --- |
| 应用壳 | Tauri v2 |
| 后端 | Rust（russh / russh-sftp / tokio） |
| 前端 | 原生 HTML/CSS/JS + xterm.js |

## 许可证

见 [LICENSE](LICENSE)。