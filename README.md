# CubeReader OSS

CubeReader 是一款 EPUB 阅读器。Android 版可以直接导入手机上的书，离线阅读、划线、记笔记并保存阅读位置。需要跨设备续读时，可以连接自托管的 CubeReader OSS 服务端。服务端同时提供 Web 阅读器和可离线使用的 PWA。

## 在 Android 上阅读

1. 打开应用，在书架右上角点 **＋** 选择 EPUB。也可以从文件管理器用 CubeReader OSS 打开书籍。
2. 点击封面开始阅读。正文、封面、笔记、阅读统计和进度保存在应用私有目录。思源宋体和霞鹜文楷随包提供，听书使用 Android 已安装的离线语音。
3. 在 **我的 → 设备与连接** 中可以设置音量键翻页、屏幕常亮和进度同步。同步地址留空即可完全在本机使用。

公开版的 Android 应用 ID 为 `com.cubereader.android.oss`，可与原版并存。构建环境和 APK 路径见 [Android 构建说明](apps/android/README.md)。

## 跨设备续读

在各设备上导入同一个 EPUB，然后在 Android 的 **我的 → 设备与连接** 填写服务器根地址，例如 `https://reader.example.com`，点 **保存并同步**。服务端启用了书库密码时，管理员需另外设置 `PROGRESS_SYNC_TOKEN`（可用 `openssl rand -hex 32` 生成），在手机上填写这个专用令牌。令牌只授权读写进度，使用 HTTPS 传输。

手机按文件 SHA-256 匹配书籍，只交换阅读位置和读完标记。两台手机之间同步时可以使用空的服务器书库；若要在 Web 上续读，把同一文件导入 Web 书架，再同步一次即可。重新导出或修改过的 EPUB 会被识别为另一本书。各设备应开启系统自动校时，进度按最近一次阅读操作的时间合并，允许主动往回读。

进入应用、导入书籍及翻页后会触发同步，也可以在书架手动刷新。断网时可以继续阅读，恢复连接后可再次同步。清空服务器地址并保存即可关闭同步。

## 运行 Web 和服务端

需要 Node.js 22.12 或以上及 pnpm 11。开发环境在本机使用 SQLite 保存数据。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开 `http://localhost:5173`。服务端提供 EPUB 导入和管理、多设备书库同步、批注、笔记、阅读统计、MDX 词典、维基百科查询及可选的 MiMo 在线听书。书籍和词典由使用者自行导入。

自托管可以从当前代码构建 Docker 镜像。HTTPS 反向代理、环境变量、备份和恢复见 [部署说明](docs/deployment.md)。

## 项目结构

| 目录 | 内容 |
| --- | --- |
| `apps/android` | Kotlin、Jetpack Compose、Room 和 WebView 阅读器 |
| `apps/web` | Web/PWA 客户端和 Android 共用的 EPUB 排版引擎 |
| `apps/server` | 书库、认证、同步、文件存储和维护命令 |
| `packages/shared` | API、数据结构和校验规则 |

## 许可证

项目自有代码采用 [MIT 许可证](LICENSE)。

第三方阅读引擎、字体和测试书样使用各自的许可证。见 [foliate-js](vendor/foliate-js/LICENSE)、[思源宋体](vendor/fonts/noto-serif-sc/LICENSE)、[霞鹜文楷](vendor/fonts/lxgw-wenkai/LICENSE) 和 [测试素材说明](tests/fixtures/epub/README.md)。
