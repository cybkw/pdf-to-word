# 轻页 · PDF 转 Word

在浏览器里把 PDF 转成可编辑的 Word 文档。支持简体中文和英文扫描件识别、指定页码、批量转换和 ZIP 下载。首次运行即可离线使用，文件始终留在本机。

**[下载离线版 ZIP](https://github.com/cybkw/pdf-to-word/releases/latest/download/pdf-to-word-offline.zip)** · [版本说明](https://github.com/cybkw/pdf-to-word/releases) · [从源码构建](docs/build.md)

完整解压 `pdf-to-word-offline.zip`，双击 `index.html`，使用新版 Microsoft Edge 或 Chrome 打开。请保留同目录下的 `assets` 文件夹和其他文件。

GitHub 的「Code → Download ZIP」和「Source code」仅包含源码，需要先运行 `npm ci` 和 `npm run build` 生成离线资源。

![轻页首页，拖入或选择 PDF 文件](docs/home.png)

## 使用方法

1. 拖入 PDF 或点击「选择 PDF 文件」，支持多选。加密文件需要输入打开密码。
2. 点击文件名预览原文。页码留空表示全部，也可输入 `1-3,5,8`。同一页只导出一次，按原页码升序排列。
3. 点击「开始转换」。默认自动下载，取消勾选后可手动下载。单份输出 DOCX，多份输出 ZIP，同名文档会加序号。
4. 点击「预览文字」核对内容，完整排版请用 Word 打开。点击「重新选择」清空当前列表。

## 适用范围

- 文字页按行写入可编辑段落，保留基本字号、缩进、分页和部分独立插图。Word 按 A4 重新排版，页数可能改变。
- 没有可用文字层的页面会启动简体中文和英文 OCR。识别不到文字时尽量保留页面图片。扫描件质量、手写、倾斜、双栏、表格和图文交叠都会影响结果。含文字层的页面可能跳过图片中的文字。
- 数据只在本机处理。用密码打开的 PDF 导出后，DOCX 和 ZIP 不带密码。请妥善保管下载文件。
- 浏览器内存有限，大文件建议分段转换。识别结果请核对原文。

开发者可查看 [依赖与构建](docs/build.md) 和 [验证记录](ROADMAP.md)。

## 开源许可

项目代码采用 [MIT 许可证](LICENSE)。PDF.js、Tesseract.js、语言模型、字体及 JSZip 等第三方资源沿用各自的许可，详见离线包中的 `assets/NOTICE.txt`。
