# React + shadcn/ui 前端

React 19、TypeScript、Vite、Tailwind CSS 4、shadcn/ui。组件位于 `src/components/ui/`，配置在 `components.json`，可继续使用 shadcn CLI 添加组件。

工作台将直播间连接、音色与倍速配置、评论和播报控制整合在同一页。完整音色库和克隆管理可在工作台展开；商品资料保持独立页面。布局、配色和响应式 CSS 保存在 `src/styles.css`。shadcn 组件已按原设计定制。

`src/App.tsx` 通过 shadcn Button、Input、Textarea、Label、Card、Badge、Table 组成控制台。`src/console.js` 保留经过迁移的交互控制器，负责接口请求、表单值、FAQ、日志及 SSE；初始 React 挂载后，由该控制器维护表单值，防止后台状态更新覆盖未保存内容。

在项目根目录：

```powershell
npm run dev
npm run build
```

开发前端优先使用 `127.0.0.1:5173`，后端优先使用 `127.0.0.1:8765`；根目录启动器自动选择空闲端口并配置代理。请使用后端启动日志输出的完整令牌链接进入页面。生产构建输出到本目录 `dist/`。
