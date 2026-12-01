# Docker 部署与服务器备份

CubeReader 用一个容器提供 Web 和 API；已有 Nginx、Caddy 或访问网关负责 HTTPS。发布镜像只提供 `linux/amd64`。以下命令在仓库根目录执行，需要 Docker Engine 和 Compose v2。维护恢复针对服务器备份，不提供笔记冲突处理或内容找回。

## 首次部署

复制 `.env.example` 为 `.env`，在本机编辑：

| 配置                           | 含义                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------ |
| `APP_ORIGIN`                   | 浏览器访问的唯一 HTTPS origin，例如 `https://reader.example.com`，不带末尾斜线或路径 |
| `APP_PASSWORD`                 | 书库密码；空值关闭认证                                                               |
| `SESSION_SECRET`               | 启用密码时配置至少 32 字节的随机值；在本机生成并填写，不提交或放进日志               |
| `CUBEREADER_DATA_DIR`          | 宿主机数据目录，建议绝对路径                                                         |
| `PUID` / `PGID`                | 数据目录所有者的数字 UID/GID，默认 `1000:1000`                                       |
| `LISTEN_ADDRESS` / `HOST_PORT` | 默认 `127.0.0.1:8787`；反代在其他主机时配置对应私有地址和网络访问规则                |
| `CUBEREADER_IMAGE`             | 镜像版本，默认 `cubereader-oss:local`                                   |

`DATA_DIR`、`PORT`、`BIND_HOST` 是本地 Node 配置；Compose 内固定为 `/data`、`8787`、`0.0.0.0`。所有大小配置以 MiB 为单位。ZIP 预算须满足 XML ≤ 单条目 ≤ 总解压大小。

首次部署从当前源码构建镜像。Linux / NAS 上创建数据目录，数字应与实际配置一致：

```sh
sudo install -d -o 1000 -g 1000 -m 0750 /srv/cubereader/data
docker compose config --quiet
docker compose build reader
docker compose up -d --no-build --wait reader
curl --fail http://127.0.0.1:8787/api/v1/health
```

在 `.env` 中将 `CUBEREADER_DATA_DIR` 设为上述目录。已有目录先检查所有权，仅修正应用目录内有问题的路径。不要通过 root 运行或 `chmod 777` 绕过权限错误。镜像使用非 root 用户、只读根目录、空 capabilities 和 `/tmp` tmpfs；上传临时文件放在 `/data/tmp`。

同一数据目录只能有一个服务或维护进程。入口使用内核 `flock`；锁冲突退出码为 `73`。进程退出会自动释放锁，不删除 `.reader.lock`。

需要自行从源码构建时，在 `.env` 设置 `CUBEREADER_IMAGE=cubereader:local`，执行 `docker compose build reader`，再执行相同的 `up -d --no-build --wait reader`。

## Wikipedia 出站代理

百科请求由 CubeReader 服务端发出。NAS 无法直连 `zh.wikipedia.org` 时，可使用 NAS 上已有的 HTTP 代理，在部署目录的 `.env` 设置：

```dotenv
CUBEREADER_PROXY_URL=http://host.docker.internal:7890
CUBEREADER_NO_PROXY=localhost,127.0.0.1,::1
```

将 `7890` 替换为实际代理端口。Compose 将 `host.docker.internal` 映射到 Docker 宿主机；代理须监听容器可达的宿主机地址，并允许 CubeReader 所在 Docker 网络访问。容器中的 `127.0.0.1` 指向容器本身，不能用它连接 NAS 的代理。代理在另一台设备时，填写该设备的可达地址。

Compose 把 `CUBEREADER_PROXY_URL` 传给 `HTTP_PROXY`、`HTTPS_PROXY`，并启用 `NODE_USE_ENV_PROXY=1`；留空时使用直连。应用专用变量避免把管理电脑上的代理地址误传入容器。本机地址通过 `NO_PROXY` 保持直连。Compose 还会把 `api.xiaomimimo.com` 固定追加到 `NO_PROXY`，即使 Wikipedia 使用代理，在线听书请求仍直接连接 MiMo。此功能使用 [Node 内置环境代理支持](https://nodejs.org/api/cli.html#node_use_env_proxy1)，Node 22 需要 22.21.0 或更新版本；可用 `docker compose exec reader node --version` 检查实际运行版本。

已有部署需要先将上述环境变量映射和 `extra_hosts` 配置同步到 NAS 的 Compose，再修改 `.env`。应用配置后只重建 reader：

```sh
docker compose config --quiet
docker compose up -d --no-deps --no-build --pull never --wait reader
```

容器重建后需重新登录。在书中选中“相对论”并点击“查百科”，确认返回摘要，再检查“其他相关条目”与返回词典。健康接口成功仅证明书库服务正常，不能证明 Wikipedia 可达。清空 `CUBEREADER_PROXY_URL` 并重新创建容器可恢复直连。

本地 Node 开发或 HTTPS 预览使用 `NODE_USE_ENV_PROXY=1`、`HTTP_PROXY`、`HTTPS_PROXY`、`NO_PROXY`，代理地址填本机实际可达地址；`CUBEREADER_PROXY_URL` 仅由 Docker Compose 读取。

## 可选听书服务

听书由 CubeReader 服务端调用小米 `mimo-v2.5-tts`。浏览器始终访问同源 CubeReader API，API Key 不会发送给浏览器；当前朗读片段会发送到小米在线服务。MiMo 故障、内容审核、额度或外网问题只影响听书，不影响文字阅读。

MiMo 的固定 API 域名在 Compose 中强制加入 `NO_PROXY`，不会经过为 Wikipedia 配置的 `CUBEREADER_PROXY_URL`。本地开发如自行启用环境代理，也应将 `api.xiaomimimo.com` 加入 `NO_PROXY`。

在 Xiaomi MiMo 开放平台创建 API Key，将它只写入部署机器的 `.env`，然后重新创建 reader 容器：

```sh
MIMO_API_KEY=sk-实际密钥
docker compose config --quiet
docker compose up -d --force-recreate reader
```

空的 `MIMO_API_KEY` 会禁用听书。服务端最多接受 13 个同时合成请求；每段总截止时间为 60 秒。成功 WAV 按模型、提示版本、音色和正文散列缓存在 `DATA_DIR/tts-cache`，上限 1 GiB；文件名不包含正文，缓存不进入书库备份。缓存写入失败不会影响书籍存储或本次已生成音频。

全部预置项均可选择：`mimo_default`、冰糖、茉莉、苏打、白桦、Mia、Chloe、Milo、Dean。默认选用冰糖；旧 Kokoro 女声续听记录迁移到冰糖，男声迁移到白桦，并从原句开头继续。

`GET /api/v1/tts/status` 继承书库登录状态，只报告是否配置及音色清单，不会为状态检查发送正文或调用 MiMo。注销、阅读路由离开、服务器历史切换时会停止当前听书会话。

回滚时清空 `MIMO_API_KEY` 并重新创建 reader，即可关闭听书而不影响书籍、批注、阅读进度或续听记录。若要恢复旧 Kokoro 实现，需要回滚到包含该服务的旧版应用镜像；不要移动已经发布的版本标签。首版不提供整书离线音频；真实 MiMo 首音、内容审核、iPhone 锁屏和后台连续播放仍需单独验收。

## HTTPS 反向代理

Nginx 示例放入已有 HTTPS `server`，保留自己的域名和证书配置：

```nginx
server_name reader.example.com;

location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_request_buffering off;
    client_max_body_size 301m;
    client_body_timeout 60s;
    proxy_send_timeout 660s;
    proxy_read_timeout 660s;
}
```

Caddy 示例：

```caddyfile
reader.example.com {
    request_body {
        max_size 316M
    }
    reverse_proxy 127.0.0.1:8787 {
        transport http {
            response_header_timeout 660s
        }
    }
}
```

示例为默认 300 MiB EPUB 上限预留 multipart 开销。修改应用上传限额后同步调整代理；应用仍限制上传总时长 10 分钟、空闲 30 秒和校验 60 秒。不要缓存 `/api/`，不要改写 Origin 或放宽应用返回的 CSP。写请求的 Origin 必须与 `APP_ORIGIN` 一致。

生产 Cookie 为 `__Host-reader_session`，带 `Secure`、`HttpOnly`、`SameSite=Strict`，有效期七天。服务器重启会使内存会话失效，需要重新登录；本机书籍、笔记和下载继续保留。PWA 需要受浏览器信任的 HTTPS 证书。

## 完整备份与只读校验

备份包含服务器已收到的书籍、笔记、位置、阅读时长及同步记录。离线设备尚未提交的内容不在服务器备份里。

先停机，再复制完整目录；不要只复制运行中的 `reader.db`，仍存在的 WAL/SHM 也要保留。将 `reader_data` 改为实际配置路径：

```sh
set -e
reader_data=/srv/cubereader/data
reader_backup=/srv/cubereader/backups/reader-$(date +%Y%m%dT%H%M%S)
mkdir -p /srv/cubereader/backups
test ! -e "$reader_backup"
docker compose stop --timeout 30 reader
docker compose ps --all reader
sudo cp -a "$reader_data" "$reader_backup"
docker compose up -d --no-build --wait reader
```

确认 `ps` 显示已退出，且停机日志有 `server.stopped`。复制失败时命令停止，不覆盖原目录，也不覆盖已有备份。如果备份时存在 `.restore-in-progress.json`，应先完成那次维护；不能把中途状态当成正常备份。

校验可以使用单独的临时数据目录，保持正常书库在线：

```sh
reader_check=/srv/cubereader/verify-work
sudo install -d -o 1000 -g 1000 -m 0750 "$reader_check"
CUBEREADER_DATA_DIR="$reader_check" docker compose -p cubereader-verify run --rm --no-deps \
  -v "$reader_backup:/restore:ro" \
  reader node /app/apps/server/dist/maintenance.js verify --source /restore
```

`verify` 只读取源备份；SQLite 的打开、WAL 回放和旧 schema 迁移都在临时副本上完成。它检查 migration 历史、SQLite 完整性与外键、EPUB 大小及 SHA-256、封面路径和 WebP 文件头。JSON 结果包含各类记录数量和文件校验数量；失败返回非零码。临时目录需至少数据库文件两倍加 32 MiB 的可用空间。

## 恢复与中断续作

先在独立数据目录和独立 HTTPS 入口演练，确认书籍、笔记、位置及文件可用，再处理正式目录。下面是对当前 Compose 数据目录执行恢复的命令，必须先停服务：

```sh
docker compose stop --timeout 30 reader
docker compose run --rm --no-deps -v "$reader_backup:/restore:ro" \
  reader node /app/apps/server/dist/maintenance.js restore --source /restore
docker compose up -d --no-build --wait reader
```

仅在恢复命令退出 `0` 且返回 `status: complete` 后执行启动。源目录以只读方式挂载，不能与目标目录重叠或包含符号链接。恢复前需额外可用空间至少为备份文件两倍加 32 MiB；原数据继续占用空间。

恢复先生成 `restoreId` 和新的 `syncEpoch`，原子写入 `.restore-in-progress.json`，然后依次执行：复制校验 → 保存原数据 → 安装备份 → 更新历史标识 → 最终校验。原数据保留在返回结果的 `previous` 路径。只有最终校验和落盘完成才移除维护标记。

中断后原样重试，保持同一源挂载路径和备份内容：

```sh
docker compose run --rm --no-deps -v "$reader_backup:/restore:ro" \
  reader node /app/apps/server/dist/maintenance.js restore --source /restore --resume
```

续作复用同一次操作的 epoch。源已变化或部分安装不一致时会拒绝继续，保留标记与工作区。不要手工删标记，也不要把数据库直接复制回活动目录；普通启动不能可靠识别绕过维护流程的旧快照。

若备份在复制校验阶段失败、尚未开始替换，可用标记中的 `restoreId` 取消：

```sh
docker compose run --rm --no-deps reader node /app/apps/server/dist/maintenance.js \
  cancel-restore --id <restoreId>
```

已经进入替换阶段的操作只能续作，不能取消。恢复完成后若要退回原数据，保持服务停止，将该次返回的 `previous` 路径作为新的恢复源：

```sh
docker compose run --rm --no-deps reader node /app/apps/server/dist/maintenance.js \
  restore --source /data/tmp/restore-<restoreId>/previous
```

这会生成另一个新 epoch。确认恢复结果并保存所需备份后，显式清理指定操作保留的原数据；命令保留 `operation.json` 回执：

```sh
docker compose stop --timeout 30 reader
docker compose run --rm --no-deps reader node /app/apps/server/dist/maintenance.js \
  cleanup-restore --id <restoreId>
docker compose up -d --no-build --wait reader
```

新 epoch 下，旧设备会暂停同步并保留自己的笔记、草稿和队列。旧操作不会自动跨历史重发。可以从设备设置导出本机记录，核对后使用新的浏览器资料连接恢复后的书库；清理旧设备数据不属于自动恢复流程。

## 升级与版本回退

升级前保存浏览器编辑并完成同步，记录当前镜像 ID，按上述流程做停机备份。在 `.env` 把 `CUBEREADER_IMAGE` 改为新 Release 的固定版本标签，执行 `docker compose build reader`，再执行 `docker compose up -d --no-build --wait reader`。

自行构建时也使用独立镜像标签保留上一版本，例如：

```sh
docker build --build-arg BUILD_REVISION=<source-revision> -t cubereader:<new-tag> .
```

将 `.env` 中 `CUBEREADER_IMAGE` 改为新标签，再执行 `docker compose up -d --no-build --wait reader`。`BUILD_REVISION` 写入镜像标签；改变它会重新执行应用构建，Service Worker 使用该次构建生成的独立应用版本。镜像不包含 `.env` 或用户数据。

浏览器发现新应用后显示“更新应用”。其他页面有未保存编辑、正在上传或下载时会阻止激活；处理完这些任务再更新。更新保留 IndexedDB 中的书籍、笔记和下载，普通镜像升级不轮换服务器 epoch。

启动会检查数据库的 migration 历史，只接受当前构建已知的迁移前缀。不认识新 schema 的旧镜像会拒绝启动，不能靠换回标签直接降级数据库。需要回退数据时，使用兼容目标备份 schema 且支持本维护协议的镜像运行 `restore`；这属于服务器历史恢复，会生成新 epoch。不要编辑 migration 记录强行通过。

## 运行检查与自动化

正常停机先拒绝新请求，取消未提交上传，最多排空 HTTP 连接 10 秒，再关闭 SQLite。Compose 给进程 30 秒退出时间。实际磁盘满、只读或 SQLite IO 错误返回可重试的 `503 STORAGE_UNAVAILABLE`；修复存储后，健康检查成功才继续接受业务写入。

日常检查包括健康接口、实际登录和一本书的打开。维护验收还应检查备份中的笔记、位置、阅读时长、EPUB/封面和旧设备保留状态。健康接口成功本身不能证明备份可恢复。

容器验收使用自制 EPUB、独立 Compose 项目、临时卷、证书和浏览器资料；结束后清理自己创建的资源。先安装 Playwright 浏览器并准备两个不同构建：

```sh
pnpm exec playwright install chromium firefox webkit
docker build --build-arg BUILD_REVISION=test-before -t cubereader:m8-dev .
docker build --build-arg BUILD_REVISION=test-after -t cubereader:m8-update .
pnpm test:container
```

可用 `CUBEREADER_TEST_IMAGE` 和 `CUBEREADER_TEST_UPDATE_IMAGE` 指定镜像。远程 Docker 或本机 Colima 自动端口转发不可用时，可让测试建立独立 SSH 转发，例如：

```sh
CUBEREADER_TEST_SSH_HOST=colima \
CUBEREADER_TEST_SSH_CONFIG="$HOME/.colima/ssh_config" \
pnpm test:container
```

该通道不复用 SSH 控制连接，结束时自动关闭，不修改 Docker/Colima 配置。当前实际结果与边界见 [M8 验证记录](validation/m8-deployment.md)。

### Cloudflare Tunnel 与离线资源

CubeReader 的 Service Worker 对应用壳和内置字体执行 SHA-256 完整性检查。反向代理必须保留发布资源的原始字节；注入脚本会导致首次离线安装失败，同时显示“离线启动暂不可用”和“内置阅读字体缓存未就绪”。

2026-09-11 实测 `reader.example.com` 的 `/index.html?__WB_REVISION__=276969117cf68cff8b05d87529b30860` 被 Cloudflare 注入 `/cdn-cgi/challenge-platform/` 脚本。原版本的预期 SHA-256 为 `l6ZQpZnr2Ia7AS+5XRo7CYmb0/50HlXlf7p+G/IW1yg=`；移除注入片段后与该哈希完全一致。浏览器还记录了 Web Analytics beacon 被 CSP 拒绝，首次注册后没有活动 Service Worker。

静态响应现在带 `Cache-Control: no-transform`，保留资源原有的缓存时长和 SRI 校验。[Cloudflare 官方文档](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/)说明此指令可阻止 JavaScript Detections 注入。部署后需核对公网响应仍带该指令，并确认 HTML 不再插入检测脚本。若仍有 Web Analytics 自动注入，为 `reader.example.com` 关闭自动 beacon 注入或使用对应的排除规则；无需关闭 Tunnel 或放宽应用 CSP。

恢复原始资源后，在 PWA“管理下载”中重新准备离线资源，再检查两个状态均就绪、断网重开书架和已下载书籍。不要通过删除 PWA 或清空站点数据排障，以免移除本机书籍和未同步记录。
