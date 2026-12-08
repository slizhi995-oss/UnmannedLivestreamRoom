# 迁移前界面基线

`legacy-ui/` 中的三个文件是迁移前网页控制台的只读测试快照，不参与前端构建或应用运行。

`npm run test:ui` 启动隔离的测试后端，通过同一份状态分别渲染旧界面与 React / shadcn 界面，对比六个页面的截图、控件位置、尺寸和字体，并测试保存、FAQ 编辑、问答、日志导出及 SSE 更新期间保留未保存内容。

结果输出到根目录 `artifacts/migration-ui/`。若缺少浏览器，先运行 `npx playwright install chromium`。
