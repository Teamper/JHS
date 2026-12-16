# JHS 浏览器扩展（隔离目录）

本目录隔离维护 Chrome / Edge 浏览器扩展实现，与根目录 `src/` 下的主油猴脚本源码解耦，与 `apps/android/` 并列归档在 `apps/` 下。

## 目录结构

- `src/app/`：扩展后台（`background.js`）、内容脚本（`content.js`）、offscreen domain（`domain.js`）、工作台壳层与视图（`shell.js`、`workbench-views.js`、`movie-drawer.js`、`remote-runtime.js`、`vendors.js`）。
- `src/platform/`：扩展侧 RPC 客户端、网络代理、对话框适配器与样式（`client.js`、`http-adapter.js`、`network.js`、`dialog-adapter.js`、`shell.css`）。
- `src/contracts/`：扩展消息协议与类型声明（`extension-protocol.js`、`extension.d.ts`、`extension-vendors.d.ts`）。
- `src/services/`：扩展远端设置适配器（`extension-settings-service.js`）。
- `tests/`：扩展协议、网络与详情抽屉单元测试。

## 常用命令（在仓库根目录执行）

- 构建开发扩展包：`npm run build:extension`（输出至 `dist/extension/dev`）
- Edge 冒烟验证：`npm run check:extension:edge`
- Chrome 冒烟验证：`npm run check:extension:chrome`
- 运行扩展单元测试：`npm run test -- apps/extension/tests/`
