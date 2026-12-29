# 依赖与构建

开发环境为 Node.js 24、npm 和本机 Edge。开发依赖首次安装需联网，最终用户无需安装这些工具。

1. 在项目根目录运行 `npm ci`，随后运行 `npm run build` 生成本地脚本与第三方许可。
2. 运行 `npm test`，通过 Playwright 在 Edge 离线模式下直接打开文件。测试涵盖 OCR、三种转换模式、混合页数、段落和网格表格，以及任务暂停、取消、重试、批量下载、大文件分片读取和异常恢复。样例和截图写入项目下忽略的临时目录。可设置环境变量 `HTML` 指向解压后的 index.html，复测打包产物。
3. 运行 `npm run pack:offline` 生成 `pdf-to-word-offline.zip`。解压后从 index.html 启动。

PDF.js 解析和渲染 PDF，esbuild 将模块转为本地脚本。字符映射、字体和 WebAssembly 数据从本地资源读取。Tesseract.js 工作线程打包了识别核心及简体中文和英文模型，遇到扫描页才加载。JSZip 写入 Office Open XML 文档和批量压缩包。依赖版本见 package-lock.json，分发许可见构建产物 assets/NOTICE.txt。
