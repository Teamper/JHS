# 开发与发布

## 分支与构建

`develop` 用于 7.0 开发及 RC 准备，`main` 对应正式发行。基础测试支持 Node.js 20，完整开发检查和浏览器项目使用 Node.js 22 或更新版本。

```powershell
npm ci
npm ci --prefix tests/browser
npm run check
```

| 命令 | 结果 |
| --- | --- |
| `npm run build` | 生成 `dist/dev/JHS-7.0.dev.user.js`，可用于本地测试 |
| `npm run build:dev:deliver` | 同时生成根目录和 dist 内的 Dev 脚本 |
| `npm run check:dev:delivery` | 用根目录 Dev 脚本记录的版本和构建标识重建，核对完整 SHA-256 |
| `node scripts/check-dev-delivery.mjs JHS-7.0.dev.user.js --freeze` | 从当前源码重建并核对交付脚本的完整 SHA-256，在忽略目录冻结候选 |
| `npm run build:extension` | 生成 `dist/extension/dev`，供 Chrome / Edge 加载 |
| `npm run build:android` | 构建 Kotlin / Compose 调试 APK |
| `npm run check:android` | 运行 Android 单元测试并构建调试 APK |

用户脚本由源码构建。日常 Dev 构建与正式版产物分别使用各自的命令。用 `document.documentElement.getAttribute("data-jhs-dev-build")` 核对当前页加载的 Dev 构建。

## 代码职责

先看 [运行时与代码职责](architecture/ownership.md) 和 [功能与路由](architecture/feature-matrix.md)。Feature 声明依赖、站点、路由和生命周期。业务状态、设置和凭证分别由 StateService、SettingsService 和 CredentialService 管理；平台存储经 StorageService 端口接入。第三方解析变化应补固定 HTML 样本。

## 验证

- `npm run check` 覆盖单元测试、构建、类型、架构、集成和发布契约。GitHub 正式版和 Dev 默认压缩静态资源。写入前按 UTF-8 字节检查，超过 2 MB 预警，达到 3 MB 提醒重点审查，超过 5 MB 拒绝写入。相对仓库内同渠道安装包增长超过 100 KB 时另行预警。1 MB 按 1,000,000 字节计算。商店发布仍需单独满足目标平台的体积和可读性要求。`npm run analyze:bundle` 用于查看静态资源和模块贡献。
- 测量多标签页时先执行 `npm run build:dev`，再运行 `npm run profile:tabs -- 10`。追加 `--concurrent` 可让同源 JavDB 标签页在准备完成后同时注入，观察各页存储锁累计等待时间和脚本同步插入耗时。传输耗时是注入总时间扣除同步插入后的余量，包含测试工具读盘、编解码及调度开销。可用 `JHS_TEST_BUNDLE_PATH` 指定对照包。脚本使用 Playwright Chromium，交替打开 JavDB、JavBus 离线详情页，统计各页引导耗时、模拟请求、长任务、内联样式字节、JS 堆及 3 秒空闲窗口的任务用时。堆和任务指标包含测试页面及依赖，不能视作插件独占内存、CPU 利用率或发布门禁。
- 先执行 `npm run build:dev`，再分别运行 `npm --prefix tests/browser run test:startup` 和 `npm --prefix tests/browser run test:functional`。Windows 本地默认用已安装的 Edge，设置 `$env:JHS_BROWSER_CHANNEL = 'chrome'` 可切换到已安装的 Chrome。功能回归的 `firefox-controls` 项目和视觉门禁分别需要已有的 Playwright Firefox 与 Chromium。Ubuntu CI 使用 Chromium 和 Firefox，独立保留启动和功能结果。
- `npm run check:visual` 使用仓库锁定的 Playwright Chromium。Windows CI 会把系统菜单字体对齐为 Microsoft YaHei UI，本地可用 `./tests/browser/scripts/configure-visual-font.ps1 -CheckOnly` 核对。审阅实际截图、基线和差异后，仅更新预期变化的基线。
- `npm run check:performance:serial` 按当前参考值记录固定环境下的 P50/P95。隔离机器负载及报告目录，保留实际采样、阈值和结果。说明样本、真实账号和实机分别覆盖了哪些场景。

用 `JHS_TEST_BUNDLE_PATH` 指定冻结包，使用 `JHS_BROWSER_OUTPUT_DIR` 和 `JHS_BROWSER_REPORT_DIR` 分开保存证据。

### 扩展开发预览

`npm run build:extension` 构建 Manifest V3 开发扩展。用 Chrome 或 Edge 的扩展管理页加载 `dist/extension/dev`。扩展有独立工作台、跨站本地数据库和侧栏，使用用户授权的站点访问与连接。可用便携备份在不同安装之间迁移数据。

`npm run check:extension:chrome` 或 `npm run check:extension:edge` 在已安装的浏览器中使用隔离配置，验证扩展加载、重启后数据和模拟 WebDAV。7.0 RC 流程交付用户脚本，扩展预览由本地构建提供。

### 页面诊断

打开正在运行 JHS 的页面，在控制台按需开始采样，操作结束后停止并读取快照。

```javascript
const diagnostics = window.jhsDiagnostics;
diagnostics.startPerformanceCapture();
// 操作页面后读取统计。
diagnostics.stopPerformanceCapture();
console.log(diagnostics.performanceSnapshot());
```

## 发行

RC 候选构建、核验和标签流程见 [RC 发布流程](../release-notes/README.md#70-rc-候选与发布)。正式版本获确认后，同步更新 `package.json`、`package-lock.json`、`src/main.js` 和 CHANGELOG，执行 `npm run build:release` 生成正式用户脚本。`main` 收到递增的正式版本且四个 CI 作业通过后，由工作流创建标签和 GitHub Release。

7.0.3 正式版说明见 [CHANGELOG](../CHANGELOG.md#703---2026-12-18) 和 [发布说明](../release-notes/7.0.3.md)。RC1 以 6.5.2 为基点，后续 RC 与同系列上一候选比较。升版时同步更新 [README 的安装口径](../README.md#安装与更新) 和 [Sleazy Fork 中文介绍](sleazyfork.zh-CN.md)。Android APK 有独立的 [构建与真机验收](../apps/android/README.md)。
