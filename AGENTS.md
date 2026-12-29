# pdf-to-word 项目规范

本地 HTML 工具。浏览器解析 PDF、识别扫描页、导出可编辑 DOCX。

- index.html、样式与应用脚本为直接运行的入口。assets/ 放构建出的本地依赖。
- docs/ 保存依赖与许可说明。使用说明见 README.md，验证状态见 ROADMAP.md。
- 用 npm ci 安装开发依赖。更改依赖后运行 npm run build。
- 运行时不得引入联网请求或上传用户文件。必须用 file:// 和浏览器离线模式检查转换，验证生成的 DOCX 文本和分页。
