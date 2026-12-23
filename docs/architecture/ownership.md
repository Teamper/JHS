# JHS 7.0 运行时与代码职责

共享业务位于 `src/core`、`src/services`、`src/integrations` 和 `src/contracts`。应用入口装配服务和平台端口，Feature 管理贡献、命令和实例生命周期，View 用宿主 DOM 或原生控件渲染。平台和应用依赖共享模块，共享模块通过契约接收存储、网络、导航和界面能力。旧插件名仅由 `runtimeLookup` 提供给外部兼容入口，内部 Feature 通过能力与命令协作。功能和路由对应 [Feature Matrix](feature-matrix.md)。

| 入口 | 装配和生命周期 | 存储及外部依赖 |
| --- | --- | --- |
| Userscript | `src/main.js` → `bootstrapJhs` → `createAppContext` | `JAV-JHS/appData`、GM 请求和加密凭证，站点 DOM 由 HostAdapter 读写 |
| Chrome / Edge 扩展 | `apps/extension/src/app` 的 content 和工作台经类型化 RPC 调用 offscreen domain，service worker 协调网络、任务和恢复 | 扩展来源的 IndexedDB，平台网络适配器和同一套状态、同步与备份服务 |
| Android APK | `apps/android/app` 的 `AppGraph` 装配仓库与 ViewModel，类型安全 Navigation Compose 管理页面生命周期 | Room / SQLite FTS5、DataStore、WorkManager、AndroidKeyStore、按站点隔离的 WebView 与 OkHttp |

`packages/shared-core` 保留 JavaScript 核心的导出边界。`packages/shared-parsers` 用可注入的 DOM 解析器共享站点解析，浏览器用宿主 DOM，Node 契约测试用 Cheerio。Android 使用 Kotlin 实现同一数据与站点合同，由仓库固定夹具核对。模块地图见 [Android 工程](../../apps/android/README.md)。

Android 各 `feature:*` 的 ViewModel 管理界面状态与事件，`design-system` 提供 Material 3 主题、共用控件和根级玻璃层。`core:data` 将 Room、DataStore 和各业务服务装配为响应式仓库。`core:cloud` 管理 115 / 123 协议与回执，`core:sync` 管理便携数据、历史恢复及合并，`app` 以 WorkManager 调度自动同步。`core:network` 的诊断缓冲区接收固定事件与状态码，由「我的」页提供查看和复制。

| 职责 | 归属 |
| --- | --- |
| 依赖装配、贡献启停与命令 | `createAppContext`、`FeatureRuntime`、`CommandRegistry` |
| 番号身份、原生页面与外部协议 | `movie-identity`、HostAdapter、Integration 和 Provider |
| 作品标记、演员、黑名单、评分与崩溃恢复 | `StateService`、领域仓库与 `StorageMutationCoordinator` |
| 生命周期、请求取消、缓存与 URL 信任 | `LifecycleScope`、`HttpService`、`CacheService`、`ExternalUrlPolicy` |
| 设置、规则和备份 | `SettingsService`、`KeywordRulesService`、`PortableBackupService`、`CloudBackupService` |
| 115 离线、核验、匹配与整理上传 | `OfflineService`、`OneOneFiveVerifyService`、`OneOneFiveTaskLookup`、`OneOneFiveLoginStatus`、`OneOneFiveMatchService`、`OfflineVerificationHandoff`、`MovieScrapePlanService`、`MovieNfoUploadService`、`MovieArtworkService`、`FileUploadService` |
| JavDB 扫新节流与账号停用保护 | `javdb-scan-guard`、`NewVideoFeature` |
| 连接凭证与跨站连接配置 | `CredentialService`、`WebDavSharedProfile` 和平台加密存储 |
| WebDAV 合并、同步计算和传输 | `WebDavSyncStore`、`SyncComputation`、`WebDavSyncService` |
| 宿主详情、独立详情、弹窗和浮层 | `HostedDetailSurface`、FC2 工作区、平台对话框端口、`OwnedPopover` |
| 响应式布局、浮层避让和诊断 | `ProfileService`、Settings Effects Feature、`fab-placement`、`DiagnosticsService` |

115 整理弹窗每轮预览共享一次匹配和元数据解析。选择分卷后重新准备，实际上传时按预览中的账号、文件 ID、文件名和父目录复核目标。备份面板用账号、目录 ID 和绑定时间标识用户确认的目标。目录修改在目标锁内检查原绑定，上传在派发前再次检查，云恢复采用 `cloud-overlay` 按项合并以保留本机 115／离线配置。关闭视图时释放读取消费者，详情弹窗的离线核验经 `OfflineVerificationHandoff` 独立键队列转交同源列表页持续推进，已派发的写入依靠原回执核验，避免自动重复提交。

作品与设置写入各自由 StateService 和 SettingsService 管理。跨端存储通过 StorageService 端口，原子导入与状态修改共用业务锁。端口提供原生事务时，业务变更和相应同步回执一起提交；事务日志在启动或下一次写入前恢复。可移植备份包含业务数据及其可移植偏好，凭证由当前安装的加密存储管理。见 [存储与迁移](adr/009-storage-migration.md)、[WebDAV 同步](adr/013-webdav-sync-recovery.md) 和 [原子保存与计算](adr/014-atomic-state-and-sync-computation.md)。

跨端验证使用 `npm run check`、`npm run check:browser`、`npm run check:visual`、`npm run build:extension` 和 `npm run check:android`。扩展重启由已安装的 Edge 或 Chrome 验证。真实设备、账号授权和外部服务各自保留验收记录。见 [开发与发布](../development.md)。
