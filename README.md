# TVBox Spider · 订阅聚合与播放代理

一个**不含任何站源**的 TVBox 订阅管理后端：导入你自己的 TVBox JSON / M3U / TXT 源或 `.py` 站源插件，自动解析、分类、去重，并输出多版本订阅链接（同时支持 **Android 5.0+ 高版本播放器** 与 **Android 4.x 低版本播放器**）。

支持两种部署方式，功能一致：

| 方式 | 说明 |
| --- | --- |
| **Docker**（Python 标准库，零额外服务） | 内置 `.py` 站源插件运行时、管理台、播放代理、播放列表聚合；数据落本地目录 |
| **Cloudflare Workers + KV 或 D1** | 免服务器，把导入的 TVBox JSON / M3U / TXT 源重新输出为订阅；数据存 KV 或 D1 |

> ⚠️ 本项目只提供**程序本体**，不包含任何影视站源、插件或采集接口。你导入的源需自行保证合法合规；仅供技术学习与个人自用，请勿用于商业用途或传播侵权内容。

---

## 功能特性

| 功能 | 说明 |
| --- | --- |
| **多版本订阅** | 同时生成 Android 5.0+ 与 Android 4.x 两套链接，4.x 只保留可直接调用的 HTTP API 站并裁剪为旧客户端兼容结构 |
| **源导入与管理** | 网络 / 本地导入 TVBox JSON、M3U、TXT 及自选 `.py` 插件；自动分类、成人识别与去重 |
| **自定义订阅** | 勾选任意站源生成专属链接，可指定 `spider.jar` |
| **直播源（IPTV）** | 导入 M3U / TXT 直播清单，同名频道跨源合并多线路；清单拉取与线路探测均支持直连 + 代理双通道，失效自动清理 |
| **直播订阅整合** | 输出独立 M3U / TXT / JSON 与分组、频道多源链接，并自动追加到 TVBox 订阅的 `lives` |
| **HLS 广告过滤** | m3u8 经播放代理返回前按关键字丢弃广告切片、移除 `#EXT-X-DISCONTINUITY`，分片与子列表递归重写到代理；管理台可配置规则并在线测试，播放地址追加 `?adblock=false` 可临时关闭 |
| **统一巡检计划** | 点播源与直播源分别设置频率（默认每天北京时间 03:00，支持每日定时 / 固定间隔 / 关闭）；直播线路检测默认关闭，网络直播源每日拉取默认开启 |
| **多仓订阅** | 影视仓 / 月光宝盒 `{"urls":[...]}` 多仓订阅，一键生成器、高低 Android 版本、配置导入导出 |
| **自定义直播分组订阅** | 勾选多个直播分组合并生成 M3U / TXT 订阅，支持高/低版本 |
| **配置导出 / 导入** | 一键打包源、订阅、直播源与设置为 JSON，支持合并 / 覆盖与 Docker ↔ Workers 迁移 |
| **管理台密码** | PBKDF2 加盐哈希 + HMAC HttpOnly Cookie，改密踢出其他设备，登录限速 |
| **公网域名** | 设置一次，订阅、解析与播放代理链接全部切换为该域名 |
| **聚合列表加速** | 并发采集 + 总预算截断 + 缓存后台刷新，慢站不阻塞 |
| **不含站源** | 仓库与镜像不包含任何影视站源或采集脚本 |

---

## 一、Docker 部署（推荐）

### 1. 环境要求

- Docker 20.10+ 与 Docker Compose v2（群晖 / 绿联 / 飞牛等 NAS 的 Docker 套件均支持）
- 宿主机放行 `8901` 端口（默认绑定 `0.0.0.0`；也可只通过反向代理对外暴露）
- 镜像基于 `python:3.11-slim`，仅依赖 `requirements.txt`；拉取慢时可替换为国内镜像源

### 2. 启动容器

```bash
git clone https://github.com/joelee7928/tvbox-spider.git
cd tvbox-spider
cp .env.example .env        # 编辑 .env，至少设置 LAN_HOST 与 ADMIN_PASSWORD
docker compose up -d --build
```

如需替换基础镜像：

```bash
docker compose build --build-arg PYTHON_IMAGE=docker.m.daocloud.io/library/python:3.11-slim
docker compose up -d
```

### 3. 首次登录与初始化

打开 `http://<宿主机IP>:8901`：

1. 首次访问跳到登录页，输入 `.env` 中的 `ADMIN_PASSWORD`；未设置时会在容器日志打印一次随机初始密码：`docker compose logs tvbox-spider | grep 初始管理密码`。登录后请在「系统设置 → 修改密码」立即改密。
2. 「导入站源」页导入你自己的 TVBox JSON / M3U / TXT 源（网络地址或本地文件拖拽），导入直播清单会自动归入「直播源」。
3. 「订阅地址」页复制订阅链接到 TVBox / Box / OK影视 / FongMi 等客户端；「直播源」页可获取独立直播订阅。
4. 公网访问：在「系统设置 → 公网访问设置」填写完整地址（如 `https://tv.example.com`），订阅、解析与播放代理链接立即切换；也可通过 `PUBLIC_BASE_URL` 环境变量预设（管理台设置优先级更高）。

### 4. 数据持久化与备份

`docker-compose.yml` 默认挂载两个目录：

| 宿主机目录 | 容器内目录 | 内容 |
| --- | --- | --- |
| `./data` | `/data` | `registry.json`、`sources.json`、`subscriptions.json`、`multi_subs.json`、`live_custom_subs.json`、`live_sources.json`、`live_config.json`、`inspect_config.json`、`settings.json`（密码哈希/会话密钥/公网地址）、用户插件、日志 |
| `./custom_plugins` | `/data/plugins_user` | 自选 `.py` 站源插件（可留空） |

```bash
# 备份（建议先停容器，保证一致性）
docker compose stop
tar -czf tvbox-spider-backup-$(date +%F).tar.gz data custom_plugins .env
docker compose start

# 恢复：停容器 → 解压覆盖 → 启动
# 升级：保留 data/ 与 custom_plugins/，只更新代码
git pull && docker compose up -d --build
```

> 升级不会改动已有站源、密码和直播源数据；首次启动会自动补齐 `settings.json` / `inspect_config.json`。

### 5. 反向代理与 HTTPS（Nginx 示例）

需要公网域名时，建议用 Nginx / Caddy 终止 TLS 后转发到 `127.0.0.1:8901`：

```nginx
server {
    listen 443 ssl http2;
    server_name tv.example.com;
    ssl_certificate     /etc/nginx/cert/fullchain.pem;
    ssl_certificate_key /etc/nginx/cert/privkey.pem;
    client_max_body_size 32m;

    location / {
        proxy_pass http://127.0.0.1:8901;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;   # 播放代理 / 直播流不要缓冲
        proxy_read_timeout 300s;
    }
}
```

随后在管理台「系统设置 → 公网访问设置」填写 `https://tv.example.com`（注意带协议、不要带尾部斜杠）。

### 6. 常用运维命令

```bash
docker compose ps                       # 查看状态
docker compose logs -f tvbox-spider     # 实时日志
docker compose restart tvbox-spider     # 重启
docker compose down                     # 停止并移除容器（数据保留）
docker inspect --format '{{.State.Health.Status}}' tvbox-spider   # 健康检查状态
```

### 7. 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `LAN_HOST` | `127.0.0.1` | 对外通告的地址（局域网 IP 或域名），用于生成订阅链接 |
| `PORT` | `8901` | 监听端口（绑定 `0.0.0.0`） |
| `DATA_DIR` | `/data` | 数据目录（`registry.json`、`sources.json`、`subscriptions.json`、`settings.json`、`hjs/` 等） |
| `ADMIN_PASSWORD` | 空 | 管理台初始密码（已存在 `settings.json` 密码后不再生效） |
| `PUBLIC_BASE_URL` | 空 | 公网访问地址（优先级低于管理台里保存的地址） |
| `PLUGIN_DIR` | `app/plugins` | 内置 `.py` 站源目录（挂载你自己的站源脚本时使用） |
| `PLAYLIST_BUDGET` | `90` | 单站拉取播放列表的超时（秒） |
| `PLAYLIST_TOTAL_BUDGET` | `25` | 聚合列表 `/m3u/clean.m3u`、`/json/clean.json` 的**总采集预算**（秒），超预算的慢站直接跳过 |
| `PLAYLIST_WORKERS` | `12` | 聚合列表并发采集线程数 |
| `PLAYLIST_ENTRIES_TTL` | `120` | 聚合列表缓存有效期（秒），过期后先返回旧值再后台刷新 |
| `LIVE_CHECK_INTERVAL` | `3600` | 仅「每隔固定时长」模式使用的默认间隔（秒）；默认按每天北京时间 `03:00` 执行，管理台保存后即时生效 |
| `LIVE_CHECK_TIMEOUT` | `10` | 单条直播线路探测超时（秒），代理重试使用同一超时 |
| `LIVE_DIRECT_TIMEOUT` | `6` | 直连探测超时（秒），超时或失败后再走代理重试 |
| `LIVE_DIRECT` | `1` | `0` 表示跳过直连、直接用代理检测 |
| `LIVE_PROXY` | 空 | 检测代理地址（如 `http://192.168.1.100:7893`，支持 `http://` / `socks5://`）；留空回退到 `PROXY_URLS` 第一条，都没有则仅直连 |
| `LIVE_CHECK_WORKERS` | `16` | 直播线路探测并发数 |
| `LIVE_FAIL_THRESHOLD` | `3` | 线路连续失败多少次后自动删除（频道无线路则删频道，整源全失效则删源） |
| `LIVE_AUTO_CHECK` | `1` | 首次启动时的自动检测开关默认值（`0` 仅手动检测）；之后以管理台「直播源」页保存的设置为准 |
| `LIVE_AUTO_REMOVE` | `1` | 是否自动删除失效线路（`0` 仅标记失效） |
| `CLIENT_HEADER_MODE` | `override` | 请求上游时的客户端头处理：`override` / `merge` / `ignore` |
| `AUTO_SCAN_INTERVAL` | `20` | 自动扫描站源目录间隔（秒） |
| `HEALTH_CHECK_INTERVAL` | `300` | 仅「每隔固定时长」模式下点播源巡检的默认间隔（秒）；默认每天北京时间 `03:00` 执行 |
| `HEALTH_CHECK_TIMEOUT` | `35` | 健康检查超时（秒） |

> 从旧版本升级到本版本：容器里原有的 `registry.json` / `sources.json` / `subscriptions.json` 等数据可直接沿用；首次启动会在数据目录生成 `settings.json`（保存密码哈希、会话密钥、公网地址），不会改动已有站源数据。

### 8. 站源插件（可选）

把你自己的 `.py` 站源脚本放到 `custom_plugins/`（容器内 `/data/plugins_user`），重启后会自动出现在站源列表；也可以在「配置备份 → 导入配置」里导入别人导出的插件配置。**仓库与镜像默认不附带任何 `.py` 站源。**

### 9. 常见问题

| 现象 | 处理 |
| --- | --- |
| 忘记管理密码 | 删除 `data/settings.json` 后重启，日志会打印新的随机初始密码（会同时重置会话密钥） |
| 订阅里出现 `127.0.0.1` | 在 `.env` 设置 `LAN_HOST` 为宿主机 IP，或在「系统设置 → 公网访问地址」填写完整域名后重启 |
| 直播线路检测全部失败 | 检查 `LIVE_PROXY` 或管理台「检测代理」地址是否与容器网络连通，适当调大 `LIVE_DIRECT_TIMEOUT` / `LIVE_CHECK_TIMEOUT` |
| 聚合列表响应慢 | 调小 `PLAYLIST_TOTAL_BUDGET`（默认 25 秒），慢站会被预算截断而不阻塞整体返回 |
| 容器不断重启 | 查看 `docker compose logs tvbox-spider`，确认 `data/` 目录权限可写 |

---

## 二、Cloudflare Workers 部署（KV 或 D1）

Workers 版位于 `worker/`，纯 ES Module、无第三方依赖，样式与管理台复用 Docker 版（`node worker/sync-assets.mjs` 内联 `app/ui/app.css`），免服务器、按请求计费。

### 1. 环境要求

- Cloudflare 账号（免费版即可）
- Node.js 22+ 与 npm/npx
- 已安装 Wrangler（用 `npx wrangler` 无需全局安装）

### 2. 登录与准备

```bash
cd worker
npx wrangler login           # 浏览器授权 Cloudflare 账号
node sync-assets.mjs         # 生成 src/assets.js（已随仓库提供，改动 app/ui/app.css 后重新执行）
```

### 3. 创建存储（KV / D1 二选一）

| 存储 | 适合场景 | 说明 |
| --- | --- | --- |
| **KV**（默认） | 个人自用、源数量不多 | 创建简单、免费额度充足；最终一致性（写入后约 60 秒内全球生效） |
| **D1** | 源较多、并发写频繁 | SQLite 强一致，支持并发写；需先执行建表 SQL |

**方式 A：KV**

```bash
npx wrangler kv namespace create TVBOX_KV
# 把输出中的 id 填入 wrangler.toml：
# [[kv_namespaces]]
# binding = "KV"
# id = "<上一步输出的 id>"
```

**方式 B：D1**

```bash
npx wrangler d1 create tvbox-spider
npx wrangler d1 execute tvbox-spider --file=schema/d1.sql --remote
# 把输出中的 database_id 填入 wrangler.toml，并注释掉 [[kv_namespaces]]：
# [[d1_databases]]
# binding = "DB"
# database_name = "tvbox-spider"
# database_id = "<上一步输出的 database_id>"
```

> 两种存储二选一即可，同时保留配置时优先使用 D1；切换存储后需重新导入配置（见第 7 节）。

### 4. 设置管理密码与检测参数

```bash
npx wrangler secret put ADMIN_PASSWORD     # 推荐：加密保存初始密码，不要写进 wrangler.toml
```

- 不设置密码时首次访问会随机生成并打印到 `wrangler tail` 日志，登录后再到「系统设置 → 修改密码」设定。
- 可选 `[vars]`：`PUBLIC_BASE_URL`（公网地址）、`LIVE_CHECK_TIMEOUT`（默认 8 秒）、`LIVE_CHECK_WORKERS`（默认 8）、`LIVE_FAIL_THRESHOLD`（默认 3）、`LIVE_AUTO_REMOVE`（默认 1）。

### 5. 部署与验证

```bash
npx wrangler deploy          # 或 npm run deploy（会先同步样式再部署）
npx wrangler tail            # 实时查看 Worker 日志（含随机初始密码与报错）
curl https://<你的子域>.workers.dev/health
node test/worker.test.mjs    # 123 项全流程回归（Node 22+，内存 KV 模拟）
```

访问 `https://<你的子域>.workers.dev`，登录后在「导入站源」添加自己的源，在「订阅地址」复制链接。

### 6. 绑定自定义域名

**控制台操作**：Cloudflare Dashboard → Workers & Pages → 选中 `tvbox-spider` → Settings → Triggers → Custom Domains → Add Custom Domain，按提示添加 `tv.example.com`（同 zone 会自动创建 DNS 记录）。

**或写入 `wrangler.toml` 后重新部署**：

```toml
[[routes]]
pattern = "tv.example.com"
zone_name = "example.com"
```

绑定成功后到管理台「系统设置 → 公网访问设置」填 `https://tv.example.com`，订阅内所有地址（含 `lives`、播放代理、解析接口）随即切换为该域名。

### 7. 从 Docker 版迁移配置

1. 在 Docker 版管理台「配置备份 → 导出配置文件」，得到 `tvbox-spider-config-*.json`。
2. 在 Workers 版管理台「配置备份 → 导入配置」上传该文件，选择 `merge`（补充）或 `replace`（覆盖）。
3. 自动迁移透传站、外部 API 站与直播站；`.py` 插件在 Workers 上无法执行，导入时会提示跳过数量。导入前会自动备份原配置到 `backup_pre_import`。

### 8. 定时巡检（Cron Triggers）

`wrangler.toml` 已配置：

```toml
[triggers]
crons = ["0 19 * * *"]       # UTC 19:00 = 北京时间次日 03:00
```

- 每天到点自动刷新全部**网络直播源**清单（`auto_refresh`，默认开启，与健康检测解耦，保留已知线路健康状态）；可在管理台「直播源」页关闭「每天自动拉取清单」，或手动点「拉取全部网络直播源」。
- 线路可用性检测默认关闭，需勾选「定时自动检测」（`auto_check`）后才执行；修改执行时间点需改 `crons` 后重新 `npx wrangler deploy`。
- 「导入站源」与「直播源」页均支持按订阅勾选批量删除（`POST /sources/batch_delete`、`POST /live_sources/batch_delete`）与全部清除（`DELETE /sources`、`DELETE /live_sources`）。
- 本地调试定时任务：`npx wrangler dev --test-scheduled`，再请求 `http://localhost:8787/__scheduled?cron=0+19+*+*+*`。
- 免费版 Worker 单次执行有时间与 CPU 限制，直播源很多时建议把「并发」调小（如 4~8）。

### 9. 差异、限制与排错

- 不支持执行 `.py` 站源插件，只处理 TVBox JSON / M3U / TXT 源；无点播源 `.py` 巡检。
- Workers 的 `fetch` 不支持任意 HTTP 代理，直播线路检测**仅直连**；需要代理回退请使用 Docker 版。
- `/p/<base64url>` 与 `/proxy?url=` 为通用播放代理（透传 Range，支持 m3u8 / ts 拖动）。
- 「配置备份」的导入前自动备份保存在 Worker 存储的 `backup_pre_import` 键中（保留最近一次）。
- 排错：`npx wrangler tail` 查看实时错误；`npx wrangler kv key list --binding KV --remote` 或 `npx wrangler d1 execute tvbox-spider --command "SELECT name FROM sqlite_master" --remote` 确认存储状态。

---

## 三、订阅链接说明

| 订阅 | 高版本（Android 5.0+） | Android 4.x |
| --- | --- | --- |
| 纯净版（不含成人站） | `/hi/clean.json` | `/a4/clean.json` |
| 完整版（含成人站） | `/hi/full.json` | `/a4/full.json` |
| 通用兼容版（剔除 jar 透传站） | `/hi/compat.json` | `/a4/compat.json` |
| Box 专用（每站 jar） | `/hi/box.json` | `/a4/box.json` |
| 自定义订阅 | `/sub/<id>.json` | `/a4/sub/<id>.json` |
| 拼接参数生成 | `/custom.json?ids=站源id1,站源id2&spider=&title=` | 同左，前缀加 `/a4` |

- 前缀 `/hi`（或 `/modern`）强制高版本，`/a4`（或 `/android4x`）强制 Android 4.x；**前缀优先级高于 query**。
- Android 4.x 订阅会自动剔除 `csp_*`、`./js/drpy2.min.js`、`/hjs/...` 等依赖新版脚本运行时 / `spider.jar` 的站源，只保留 `type=1` 且 `api` 为 `http(s)://` 的 HTTP API 站，避免低版本把脚本标识当接口请求导致加载异常；高版本订阅不受影响。
- 根路径 `/clean.json`、`/full.json`、`/compat.json`、`/box.json`、`/tvbox.json` 默认等同高版本。
- 也可用 query 指定：`?client=a4`（或 `?av=a4`），或 `?mode=full`、`?spider=...`、`?title=...`、`?box=1`。
- 别名：`/tvbox-a4.json` = 4.x 纯净版，`/tvbox-hi.json` = 高版本纯净版，`/android4x.json` = 4.x 纯净版；中文别名 `/纯净版.json`、`/完整版.json`、`/通用版.json`、`/Box.json`。
- 公开接口（播放器可直接访问，无需登录）：全部订阅路径、`/p/` 播放代理、`/live/`、`/parse`、`/health`、`/multi.json`、`/multi/<id>.json`；管理台 `/` 与 `/plugins`、`/sources`、`/subscriptions`、`/multi_subs`、`/settings`、`/config/*` 需要登录。

### 多仓订阅链接（影视仓 / 月光宝盒等）

管理台「订阅地址」页提供**一键生成器**：选择预设（全部可用 / 纯净组合 / 仅本服务版本 / 仅自建订阅 / 仅网络源），点「一键生成多仓链接」即可从当前订阅与网络源自动汇总，立即给出高版本与 Android 4.x 双链接（可一键复制）；重复生成相同内容会复用已有链接，不会创建重复项。需要精细控制时可展开「自定义勾选生成」手动勾选与追加外部仓。生成结果为影视仓 / 月光宝盒格式：

```json
{"urls": [{"name": "纯净版", "url": "https://tvbox.yeu.loc.cc/clean.json"}, {"name": "外部线路", "url": "https://example.com/tv.json"}]}
```

| 链接 | 说明 |
| --- | --- |
| `/multi/<id>.json` | 高版本多仓（内部子仓保持高版本链接） |
| `/a4/multi/<id>.json` | Android 4.x 多仓（内部子仓自动改写为 `/a4/` 前缀，外部仓不变） |
| `/multi.json?urls=<JSON数组或逗号分隔>` / `?u=...` | 无状态临时生成，同样支持 `/a4/` 前缀 |

- 管理接口：`GET /multi_subs`、`POST /multi_subs`（`{name, items:[{name,url}]}`，支持本站相对路径如 `/clean.json` 与外部 `http(s)` 地址，最多 50 个）、`DELETE /multi_subs/<id>`、`POST /multi_subs/quick`（`{mode: all|clean|versions|subs|net, name?, extra?}` 一键生成）。
- **多仓配置独立导入 / 导出**：`GET /multi_subs/export`（可加 `?id=` 只导出单条）导出 `tvbox-spider-multi` 配置包；`POST /multi_subs/import` 支持合并 / 覆盖导入，兼容本工具导出包、影视仓/月光宝盒 `{"urls":[...]}` 多仓链接与每行「名称|地址」的纯文本。管理台提供对应按钮与文件选择；多仓配置也随全量配置导出 / 导入一起备份。

### 直播源订阅链接（公开，无需登录）

| 链接 | 说明 |
| --- | --- |
| `/live.m3u` | 全部直播源按频道合并、多线路聚合的 M3U 播放列表（通用播放器直播源） |
| `/live.txt` | TVBox TXT 直播格式（`分组,#genre#` + `频道名,线路地址`，同频道多线路并列） |
| `/live.json` | 结构化接口：统计、分组链接、每个频道的多线路链接与线路健康状态 |
| `/live/group/<key>.m3u` | 单个直播分组的多线路订阅（TVBox 订阅 `lives` 里每个分组指向这里） |
| `/live/ch/<id>.m3u` | 单个频道的多源订阅：把所有直播源里的同名频道线路聚合在一起 |
| `/live/custom/<id>.m3u` / `.txt` | 自定义分组订阅：勾选多个分组合并生成（管理台「直播源 → 自定义分组订阅」创建，支持 M3U / TVBox TXT、纯净 / 完整；加 `/a4` 前缀同样可用） |
| `/live/custom.m3u?groups=<key1,key2>` | 无状态即时自定义订阅：按分组 key 合并，`/live/custom.txt` 输出 TXT 格式 |

- 管理台「直播源 → 自定义分组订阅」可勾选任意分组、填写名称与格式后一键生成，结果保存在 `live_custom_subs`（Workers 版存 D1/KV `live_custom_subs` 键，Docker 版存 `data/live_custom_subs.json`），随全量配置导出 / 导入一起备份；API：`GET/POST /live_custom_subs`、`DELETE /live_custom_subs/<id>`。
- 加 `?mode=full` 可包含被识别为成人 / 敏感的频道（默认 `clean` 过滤）。
- 所有 TVBox 订阅（`/clean.json`、`/a4/clean.json`、`/full.json`、`/compat.json`、`/box.json` 等，自定义订阅除外）会自动在 `lives` 追加上述分组链接：`{"name": 分组名, "type": 0, "url": "<base>/live/group/<key>.m3u", "playerType": 1, "group": 分组名}`；Android 4.x 版输出老客户端原生嵌套格式 `[{group:"直播", channels:[{name, urls:[...]}]}]`（不含 `type` 键，兼容 takagen99/Box / OLD-TV 等）。
- 检测为**双通道**：每条线路先直连探测（`LIVE_DIRECT_TIMEOUT` 秒），失败后再经检测代理重试（`LIVE_PROXY`，或管理台「直播源」页保存的 `data/live_config.json`，优先于环境变量）；任一通道成功即判 `ok`，并在线路记录里标明 `via=direct|proxy`，两条都失败时 `error` 会同时给出「直连 …；代理 …」两段原因。管理台可随时修改代理地址、是否先直连、并发数 `workers`、超时 `timeout`。管理台「直播源」页保存的代理同样用于**网络直播源清单的添加与刷新**：先直连拉取，失败（网络异常或 HTTP ≥400）再经代理重试，任一通道成功即可导入，并在源记录中标记 `fetch_via=direct|proxy`（Cloudflare Workers 版不支持代理回退，仅直连）。
- 统一巡检计划（点播源 + 直播源）：管理台「系统运维 → 巡检计划」可分别设定两类的巡检频率，默认执行时间均为**每天北京时间凌晨 3:00**；点播巡检默认开启，**直播线路检测默认关闭**（`auto_check`，避免误判批量清理，需手动勾选开启）；网络直播源清单拉取 `auto_refresh` 默认开启，与线路检测解耦。支持「每天固定时间（HH:MM）」「每隔固定时长（5 分钟 ~ 7 天）」或关闭，保存后立即生效无需重启，并显示下次执行时间与最近巡检结果。计划保存在 `data/inspect_config.json`；直播源页的频率设置与此处同步。API：`GET /inspect/config`、`POST /inspect/config`（`{"target":"vod|live", "auto_check":true, "schedule_mode":"daily|interval", "check_time":"03:00", "interval_seconds":3600}`）。定时任务在单线程中按各自计划依次触发，检测过程中修改配置会即时重排。
- 管理接口（需登录）：`GET /live_sources`（列表 / 统计 / 分组 / 链接 / 检测配置 / `custom_subs`）、`POST /live_sources/config`（JSON：`proxy` / `direct` / `direct_timeout` / `timeout` / `workers` / `auto_refresh` 以及巡检频率字段，落盘 `live_config.json` / `inspect_config.json`）、`POST /live_sources`（JSON `{url,name}` 添加网络源或 `{content,filename,name}` 添加本地内容，或 multipart 文件上传）、`DELETE /live_sources/<id>`、`POST /live_sources/batch_delete`（`{ids:[...]}` 勾选删除）、`DELETE /live_sources`（全部清除）、`POST /live_sources/refresh_all`（拉取全部网络源清单）、`POST /live_sources/<id>/check`（`?force=1` 阈值按 1 处理即立即清理）、`POST /live_sources/<id>/refresh`（网络源重新拉取并保留已知健康状态和原 ID）、`POST /live_sources/check_all`（检测全部）。点播导入源支持 `POST /sources/batch_delete`（`{ids:[...]}`）与 `DELETE /sources`（全部清除）。
- 导入自动识别：`POST /sources/import` 传入 M3U 或 TVBox TXT 直播列表时直接归入直播源（返回 `kind=live`）；传入带 `lives` 的 TVBox JSON 时会把其中的远程直播清单 / 内嵌频道迁移为直播源并从外部源条目中移除（返回 `migrated_lives`）。

---

## 四、配置文件导出 / 导入

- 导出：管理台「配置备份 → 导出配置文件」或 `GET /config/export`（需登录），得到 `tvbox-spider-config-<时间>.json`。
- 内容：`schema=tvbox-spider-config`、`version=1`、`settings`（公网地址 / 分类覆盖）、`sources`、`subscriptions`、`live_sources`（直播源及其频道 / 线路健康状态）、`live_config`（直播检测代理 / 并发 / 超时）、`inspect_config`（点播源 / 直播源巡检计划）、`adfilter`（广告过滤规则，双端通用）；Docker 版额外包含 `registry`、`state`、`files`（`plugins_user` 下的 `.py` 插件 base64）。**不会导出密码哈希与会话密钥。**

> 广告过滤规则在 Docker 版可用自定义 Python 代码扩展；Cloudflare Workers 运行时禁止动态执行代码，因此 Workers 版仅提供关键字 / 极短切片 / `#EXT-X-DISCONTINUITY` 规则配置，其余行为一致。
- 导入：`POST /config/import`（multipart：`file` + `mode=merge|replace`，或直接 POST JSON）。`merge` 只补充不存在的源 / 订阅 / 直播源（直播源按 id 与网络地址去重）；`replace` 完全替换。导入前自动备份当前配置。
- Docker ↔ Workers：Workers 版可直接导入 Docker 版导出的配置，自动迁移透传站（client）、外部 API 站（api）、直播站（live_ref / 自建 m3u 直播），并在结果里告知跳过了多少个 `.py` 站点。

---

## 五、目录结构

```
tvbox-spider/
├── Dockerfile / docker-compose.yml / .env.example
├── app/
│   ├── main.py            # HTTP 服务、订阅生成、播放代理、登录鉴权、配置导入导出、播放列表聚合
│   ├── dashboard.py       # 管理台 HTML 渲染
│   ├── settings.py        # 密码哈希 / 会话令牌 / 公网地址持久化
│   ├── adfilter.py        # 广告过滤
│   ├── live_sources.py    # 直播源：M3U/TXT 解析、按频道多线路聚合、线路探测与自动清理、订阅渲染
│   ├── ui/                # app.css / app.js（Workers 版复用）
│   ├── base/spider.py     # 内置 spider
│   └── plugins/           # 站源目录（仓库为空，仅 .gitkeep）
└── worker/
    ├── wrangler.toml      # Workers 配置（KV / D1 二选一）
    ├── schema/d1.sql      # D1 建表语句
    ├── sync-assets.mjs    # 同步 app.css → src/assets.js
    ├── src/
    │   ├── index.js       # Worker 入口
    │   ├── app.js         # 路由 / 登录 / 订阅 / 配置导入导出 / 代理
    │   ├── core.js        # 源解析、订阅生成（含 Android 4.x）、配置导入导出
    │   ├── live.js        # 直播源（Workers 版）：解析 / 聚合 / 线路探测与自动清理 / 订阅渲染
    │   ├── adfilter.js    # HLS 广告过滤（Workers 版）：规则过滤 + m3u8 代理重写
    │   ├── auth.js        # WebCrypto PBKDF2 + HMAC 会话
    │   ├── store.js       # KV / D1 存储适配
    │   ├── ui.js          # 登录页 + 管理台单页
    │   └── assets.js      # 由 sync-assets.mjs 生成
    └── test/worker.test.mjs
```

---

## 六、本地开发与测试

```bash
# Docker 版（不依赖 Docker，直接跑 Python 服务）
cd app && DATA_DIR=../data PORT=8901 ADMIN_PASSWORD=devpassword python main.py

# Workers 版
cd worker && node test/worker.test.mjs        # 123 项断言
```

---

## 免责声明

本项目仅用于学习与研究 HTTP 代理、订阅格式转换与 Serverless 部署，**不提供、不内嵌、不推荐任何影视源**。使用者需自行确保所导入的源与内容符合当地法律法规，因使用本项目产生的任何后果由使用者自行承担。

## License

[MIT](./LICENSE) — 允许自由使用、修改与分发（含商用），仅需保留版权声明；软件按「原样」提供，不附带任何担保。
