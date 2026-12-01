# EPUB fixtures

`pnpm fixtures` 可重建书样和 SHA-256 清单。正文与图片由仓库脚本生成，不包含第三方书籍；生成内容按 CC0-1.0 提供。`typography-overlay.epub` 内嵌的 Noto Serif SC 字体按 OFL-1.1 提供，许可证随书嵌入。默认不导入用户书架。

`chinese.epub` 和 `english-epub2.epub` 用于导入、元信息、封面、删除恢复与浏览器管理流程，原有哈希保持不变。恶意路径、CRC 错误、大图、DTD、超量 ZIP 等异常样例由测试临时生成。

`typography-overlay.epub` 是排版、Overlay 与性能的固定 EPUB 3 书样，含中文长章、英文、图片、多级目录、脚注、Ruby、表格、代码和书内字体。生成逻辑位于 `tests/helpers/typographyEpub.ts`，内嵌字体来自随包字体清单，不在生成时联网。

- 大小：24,801 字节。
- SHA-256：`7d2b8b253833f173689109e8ff114733e4a365bab6b10c44e0db9624bdc55d34`。
- 完整清单：[manifest.json](manifest.json)。

这些可复现书样用于自动化回归，不代替真实出版物兼容集、近 100 MB 文件或 iPhone/iPad 真机验收。
