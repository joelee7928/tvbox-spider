# TVBox Spider · 手机版（Android + Termux）

> 来源项目：https://github.com/joelee7928/tvbox-spider（公开、MIT 协议）
> 这是一个**不含任何站源**的 TVBox 订阅聚合与播放代理后端：导入你自己的
> TVBox JSON / M3U / TXT 源或 `.py` 站源插件，自动解析、分类、去重，
> 输出多版本订阅链接。

本包做的是：**把上面这个原本跑在 Docker / NAS 上的 Python 服务，
改成可以在 Android 手机上跑的版本**。服务本身是纯 Python
（`app/main.py` 用 Python 标准库 `ThreadingHTTPServer`，监听
`0.0.0.0:8901`），不需要 Docker，所以在手机上用 Termux 就能跑。

## 重要说明：这不是一个编译好的 APK

- 本包**没有、也不声称有一个 APK 文件**。在这台机器上没有 Java /
  Android SDK / Docker，编不出原生 APK。
- 手机上的实际做法是 **Android + Termux**：Termux 提供 Android 上的
  Python 环境，直接运行原项目代码。
- 如果你确实想要一个真正的 APK（点开就能跑服务、有图标和前后台
  管理界面），那是另外一个更大的工程，需要 Android Studio +
  Chaquopy / Kotlin 打包，本包不包含它，也不假装它已经做完了。
- **仅限 Android。iPhone 不能这样跑 Python 服务**，没有对应的
  Termux / 后台 Python 运行方式，本包不适用于 iPhone。

## 文件清单

| 文件 | 作用 |
| --- | --- |
| `termux-install.sh` | 手机端一键安装脚本（在 Termux 里运行） |
| `boot/tvbox-boot.sh` | Termux:Boot 开机自启脚本，安装脚本会自动复制到 `~/.termux/boot/tvbox.sh` |
| `launcher/index.html` | 手机浏览器里打开的控制页，可“添加到主屏幕”当快捷 App 用 |
| `launcher/manifest.json` | 上面控制页的 PWA 清单 |
| `launcher/README.md` | 控制页的使用说明 |

安装脚本会做这些事（都在手机 Termux 里）：

1. 检查是否在 Termux 环境；
2. `pkg install python git`，并装 `libxml2 / libxslt / libffi / openssl`；
3. 克隆（或更新）`https://github.com/joelee7928/tvbox-spider.git` 到
   `~/tvbox-spider`；
4. `pip install -r requirements.txt`（`requests / pycryptodome /
   cryptography / lxml / zstandard / urllib3`）；
5. 生成数据目录 `~/tvbox-data`，首次运行时在 `~/tvbox-spider/.env`
   生成一个随机初始管理密码（已存在 `.env` 时不覆盖）；
6. 生成管理命令 `~/bin/tvbox`：`start | stop | restart | status |
   logs | open`，并复制开机自启脚本。

原项目代码本身没有被改动，数据和代码是分开的：代码在
`~/tvbox-spider`，数据（站源、订阅、设置、密码哈希、日志、用户插件）
在 `~/tvbox-data`。

## 准备工作

1. **手机：Android 手机**，和电视 / TVBox 在**同一个 Wi-Fi** 下。
2. **安装 Termux**：从 **F-Droid**（推荐）或 GitHub Releases 下载，
   不要用应用商店里很久没更新的旧版本。装好后打开一次，执行
   `termux-setup-storage`（按提示授权）。
3. **电池优化**：在系统设置里把 Termux 设为「不受电池优化限制」，
   并尽量让 Termux 保持在前台 / 通知栏常驻。否则 Android 会在后台
   杀掉服务，订阅链接就打不开了。这是手机跑服务最常见的失败原因，
   不是程序 bug。
4. **开机自启（可选）**：另装 **Termux:Boot**，必须和 Termux 同一个
   下载渠道，否则不生效。

## 安装步骤

### 1. 把安装脚本传到手机

任选一种：

- 把 `termux-install.sh` 通过聊天 / 文件传输发到手机，存到 Termux
  能访问的位置（例如手机内部存储的 `Download` 目录，Termux 里对应
  `~/storage/downloads/`）；
- 或在电脑上把本包传到一个你自己的文件托管处，再在 Termux 里
  `curl` 下载（不要把脚本贴到不明来源的网页上执行）。

### 2. 在 Termux 里运行

```bash
# 如果脚本在 Download 里：
cp ~/storage/downloads/termux-install.sh ~/termux-install.sh
cd ~
bash termux-install.sh
```

脚本跑完会打印初始管理密码，**记下来**，首次登录后立刻在管理台
「系统设置 → 修改密码」里改掉。

### 3. 启动服务

```bash
tvbox start
tvbox status
```

看到类似输出就是成功了：

```text
启动成功：http://192.168.1.10:8901
订阅示例：http://192.168.1.10:8901/clean.json
```

上面 `192.168.1.10` 是你手机当时的局域网 IP，换 Wi-Fi / 重连后会变，
以 `tvbox status` 实际显示的为准。

### 4. 打开管理台

- 在手机浏览器打开 `http://<手机局域网 IP>:8901`，输入管理密码登录。
- 或在 Termux 里执行 `tvbox open`，自动用浏览器打开。

首次登录后：

1. 「导入站源」页导入你自己的 TVBox JSON / M3U / TXT 源
   （网络地址或本地文件拖拽），导入直播清单会自动归入「直播源」。
2. 「订阅地址」页复制订阅链接，填到 TVBox / Box / OK影视 /
   FongMi 等客户端。
3. 公网访问（可选）：在「系统设置 → 公网访问设置」填写完整地址
   （如 `https://tv.example.com`），订阅、解析与播放代理链接会
   全部切换为该域名。没有域名就留空，只在局域网用。

### 5. （可选）把控制页加到主屏幕

见 `launcher/README.md`。简单说：把 `launcher/` 里的
`index.html` 和 `manifest.json` 传到手机（或用电脑开一个静态
文件服务），在手机浏览器打开 `index.html`，填好手机局域网 IP，
再用浏览器菜单「添加到主屏幕」。它只是一个快捷控制页，**不是
服务本身**——服务还是要靠 Termux 里的 `tvbox start` 跑起来。

## 订阅地址示例

把 `<IP>` 换成手机实际局域网 IP，端口默认 `8901`：

| 用途 | 地址 |
| --- | --- |
| 管理台 | `http://<IP>:8901/` |
| 纯净版订阅（不含成人站） | `http://<IP>:8901/clean.json` |
| 完整版订阅（含成人站） | `http://<IP>:8901/full.json` |
| 高版本（Android 5.0+）纯净版 | `http://<IP>:8901/hi/clean.json` |
| 低版本（Android 4.x）纯净版 | `http://<IP>:8901/a4/clean.json` |
| 健康检查 | `http://<IP>:8901/health` |

原项目还提供 `/compat.json`、`/box.json`、`/custom.json?ids=…`、
自定义订阅 `/sub/<id>.json`、多仓订阅与直播订阅，具体以管理台
「订阅地址」页显示的为准。

## 导入你自己的源（重要）

**本项目、本包都不含任何站源、插件或采集接口。**

- 你导入的源必须是你自己合法获得的，仅供技术学习与个人自用，
  不要用于商业用途或传播侵权内容。
- 导入方式：管理台「导入站源」支持网络地址或本地文件（TVBox
  JSON、M3U、TXT）；自选 `.py` 站源插件放到 `~/tvbox-data/plugins_user`
 （对应原项目 `custom_plugins/`），重启后出现在站源列表。
- Cloudflare Workers 版不支持执行 `.py` 插件；手机 Termux 版跑的是
  Docker 版同款 Python 服务，支持 `.py` 插件。

## 常用命令

```bash
tvbox start     # 启动服务
tvbox stop      # 停止服务
tvbox restart   # 重启服务
tvbox status    # 查看是否在运行、当前地址，并拉一次 /health
tvbox logs      # 实时看日志（Ctrl+C 退出）
tvbox open      # 浏览器打开管理台
```

服务日志在 `~/tvbox-data/server.log`，进程号在
`~/tvbox-data/server.pid`。

## 备份与恢复

数据都在 `~/tvbox-data`，代码在 `~/tvbox-spider`，升级只更新代码、
保留数据。

```bash
# 备份（建议先停服务）
tvbox stop
tar -czf tvbox-backup-$(date +%F).tar.gz -C ~ tvbox-data tvbox-spider/.env
tvbox start

# 恢复：把备份解压回 ~，再启动
# tar -xzf tvbox-backup-YYYY-MM-DD.tar.gz -C ~
# tvbox start

# 升级代码（保留数据与密码）
cd ~/tvbox-spider && git pull && tvbox restart
```

## 排错

| 现象 | 处理 |
| --- | --- |
| `tvbox start` 后打不开管理台 | 先看 `tvbox status` 和 `tvbox logs`；确认手机和电视在同一 Wi-Fi，地址用的是手机当前局域网 IP，不是 `127.0.0.1`（`127.0.0.1` 只能本机访问） |
| 订阅里出现 `127.0.0.1` | 在 `.env` 里把 `LAN_HOST` 改成手机局域网 IP，或在管理台「系统设置 → 公网访问地址」填完整域名，重启服务 |
| 服务过一会儿自己停了 | 几乎总是电池优化 / 后台被杀：把 Termux 设为不受电池优化限制，保持 Termux 前台运行；不要用系统“一键清理”清掉它 |
| 换了 Wi-Fi 后地址变了 | 局域网 IP 是路由器分配的，换网会变。重新执行 `tvbox restart`（启动命令会重新取 wlan0 的 IP），再用新地址填订阅；或在路由器里给手机绑一个固定 IP |
| 忘记管理密码 | 删掉 `~/tvbox-data/settings.json` 后重启，日志会打印新的随机初始密码（同时会重置会话密钥），登录后立即改密 |
| 端口被占 / 想换端口 | 改 `~/tvbox-spider/.env` 里的 `PORT`，再 `tvbox restart`；订阅地址里的端口也要跟着改 |
| 直播线路检测全部失败 | 检查管理台「检测代理」地址是否与手机网络连通，适当调大检测超时；不需要代理时留空只走直连 |
| 聚合列表响应慢 | 在管理台或 `.env` 调小 `PLAYLIST_TOTAL_BUDGET`（默认 25 秒），慢站会被预算截断而不阻塞整体返回 |

## 验证记录

- 在本机（Linux VM，Python 3.12）用虚拟环境执行
  `pip install -r requirements.txt` 成功；
  以 `DATA_DIR=/tmp/tvbox-data PORT=8901 LAN_HOST=127.0.0.1
  ADMIN_PASSWORD=Test1234` 启动 `python -u app/main.py`，
  `GET http://127.0.0.1:8901/health` 返回 **200 OK**，
   body 中 `ok: true`、`base: http://127.0.0.1:8901`。
  这验证的是**服务端代码本身能跑**，不是在真机 Termux 上跑通——
  真机首次安装请按上面步骤走一遍 `tvbox status` 确认。
- 本轮没有在真机上重新跑安装脚本，也没有编出 APK（见开头说明）。
  脚本为文本文件，安装前请先在手机上自行确认内容再执行。

## 免责

本包只提供程序本体的手机部署方式，不包含任何影视站源、插件或
采集接口。你导入的源需自行保证合法合规，仅供技术学习与个人自用。
