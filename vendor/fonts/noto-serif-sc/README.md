# 内置思源宋体

应用字体 ID 为 `app-cjk-serif`，界面名称为“思源宋体”，CSS family 别名为 `CubeReader Noto Serif SC`。使用 Noto Serif SC 正常字重 400，未修改字体二进制，不依赖运行时字体 CDN。

## 来源与许可

- 固定 npm 包：`@fontsource/noto-serif-sc@5.3.0`。
- 下载来源：[npm 原始包](https://registry.npmjs.org/@fontsource/noto-serif-sc/-/noto-serif-sc-5.3.0.tgz)。
- 上游字体：[google/fonts](https://github.com/google/fonts)。包内元数据记录版本 v35，日期 2026-01-07。
- 许可证：OFL-1.1，原文保留为 [LICENSE](LICENSE)，并随应用发布为 `/assets/fonts/OFL.txt`。
- 原包的 `400.css` 与 `metadata.json` 保存在本目录，保留子集范围和来源信息。

包完整性已校验：

```text
sha512-0/zaEFkidiWldE62rTeD74x8ygUsQvejiSNtO0LQxQk3qpaHnlMZ3w4C7yH80B4KTIg8VKeFP4oSgwWMchY9+g==
```

## 文件与验证

`400.css` 引用的全部 101 个 WOFF2 子集已纳入，合计 3,180,564 字节。文件按 SHA-256 重命名后保存在 `apps/web/public/assets/fonts/`。

[资源清单](../../../apps/web/src/reader/fonts/noto-serif-sc.json) 逐项保存原包相对文件名、公开 URL、字节数、SHA-256 和 unicode-range。`tests/unit/fonts.test.ts` 校验清单覆盖原 CSS 的全部子集、资源内容及哈希，不以一个入口 CSS 代替字体字节验证。

以后更新字体时，应固定包版本并核验包完整性，保留对应许可和来源元数据，按原 CSS 重新生成全部子集清单和内容哈希文件。随后运行字体单元测试、浏览器字体/离线用例及正常生产构建，更新本记录。常规安装与构建不下载字体。

## 阅读与离线生命周期

Service Worker 将字体和许可证纳入版本化预缓存，核心应用壳与字体就绪状态分别检查。宿主以同源请求读取资源，每次新会话首次使用时验证 HTTP 状态、WOFF2 头、大小和 SHA-256；读取最多并发 8 项，支持取消与 12 秒超时。

适配器将已验证字节转换为该阅读会话拥有的 Blob URL，注入 `@font-face`，等待章节字体完成加载后恢复语义位置并重绘 Overlay。章节继续使用 `font-src data: blob:`，不扩展为任意网络来源。

同一会话复用已取得的 Blob URL，避免频繁换字体反复下载；该引擎及其章节销毁后回收。偏好只存字体 ID，资源不写入 EPUB、业务 outbox 或同步数据。加载失败回退到系统宋体，UI 显示实际状态并可重试。
