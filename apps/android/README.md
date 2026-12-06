# JHS Android

Android 工程使用独立版本号 `1.0.1`，最低支持 Android 10（API 29）。APK 由本工程单独构建和验收。JHS 7.0.0 的 GitHub Release 交付网页用户脚本。[网页用户脚本安装渠道](../../README.md#安装与更新)

JHS Android 使用 Kotlin、Jetpack Compose 与 Material 3。发现、追新、片库和我的各有独立页面状态。根级玻璃层为底部导航胶囊、弹层和提示条采样。API 33 起启用透镜折射，API 31–32 使用硬件模糊，API 29–30 使用轻量染色与描边。设置可切换深浅主题、强调色和玻璃档位。

发现页支持 JavDB 和 FC2，搜索页保留最近查询。作品详情内联剧照、磁力及评论，播放器退到后台时会暂停。JavDB 登录在独立 WebView 会话完成，返回后继续读取目录。旧 JavBus 作品与演员可在本地管理，原站链接由系统浏览器打开。

## 构建

Android 构建与验收在阿里云执行，使用 JDK 21、Android SDK Platform 37、Build Tools 36.0.0 和 Gradle Wrapper 9.3.1。从仓库根目录运行以下命令。

```sh
npm run check
npm run check:android
cd apps/android
./gradlew assembleDebugAndroidTest
./gradlew :app:assembleRelease
```

默认调试包名是 `io.github.teamper.jhs.dev.native.lab`。Debug、仪器测试与 Release APK 均位于 `app/build/outputs/apk`。Release 开启 R8 混淆及资源裁剪，映射表位于 `app/build/outputs/mapping/release`。在工作机核对阿里云 APK 的 SHA-256 后，用已授权的 Android 设备运行仪器测试。隔离验收构建使用独立包名时，对应替换下面的 runner 包名。

```sh
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w io.github.teamper.jhs.dev.native.lab.test/androidx.test.runner.AndroidJUnitRunner
```

## 真机验收

- 在 API 33 或以上打开搜索筛选和评分备注。用亮色、高对比封面与深色封面作为背景，分别核对浅深主题的文字和图标、透镜与描边。点遮罩、按返回或下拉把手应关闭面板。备注键盘弹出时，输入区域和保存按钮应可滚动到达。用 TalkBack 检查焦点留在面板内。
- 在 API 31–32 查看模糊回退，在 API 29–30 查看描边与染色。缩小屏宽或调大系统字体，核对胶囊、面板和详情导航。
- 在发现页滚动并反向轻滑，核对工具栏折叠与恢复。关闭自动翻页并加载两页，进入详情修改评分，再通过系统返回和界面「返回」分别核对列表内容、滚动位置和请求次数。旋转设备后继续浏览，并确认演员页的「全选」仅选当前结果。
- 从发现打开搜索，核对自动聚焦、键盘搜索、历史复用和删除。在片库长按作品，检查多选计数与批量动作。打开长标题作品，核对小屏和大字号下的标题、返回和复制番号。
- 在详情点开指定剧照，核对页码、双指或双击缩放、轻扫关闭。分别点按和拖动播放器，检查控件与手势提示，退到后台确认暂停。核对内联磁力、字幕筛选以及评论日期和关键词过滤。
- 在追新切换网格和紧凑列表，组合身高、罩杯、演员类别和处理状态。确认扫新进度、取消与失败重试，检查连续处理中下一条、剩余计数和撤销。
- 用测试翻译服务验证顺序、停用、重试与原题显示。用有匹配视频的测试 115 账号保存及上传字幕，核对文件与视频同目录、同名检查、切换账号和待核实回执。验证两个磁力面板的字幕筛选。
- 用测试 WebDAV 连接检查手动同步、历史恢复、网络约束下的 WorkManager 任务以及有待同步改动时的前台触发。同步过程中切到后台，再回前台核对最近同步状态。
- 在「我的 → 数据 → 诊断日志」查看、复制和清空记录。用带测试凭证的失败请求核对可见记录和报告，确认其中只包含时间、事件类型、HTTP 状态码与固定错误类别。应用在内存保留最近 100 条。

## 工程职责

| 模块 | 职责 |
| --- | --- |
| `app` | `AppGraph` 与 ViewModel 工厂装配依赖。类型安全导航与轻量协调器管理页面、通知、系统文件选择和登录结果 |
| `design-system` | Material 3 主题和语义色、单层玻璃、对象卡片、下拉刷新、骨架和表单 |
| `core:model` | 作品身份、状态位与 V4 便携数据合同 |
| `core:database` | Room 事务、SQLite FTS5 trigram、操作审计、独立云盘回执数据库 |
| `core:network` | HTTPS 来源校验、OkHttp 请求取消、WebView 多配置账号会话和脱敏诊断 |
| `core:crypto` | AndroidKeyStore `jhs-values`、PBKDF2/AES-GCM、旧 WebView 快照读取与系统备份写入 |
| `core:parsers` | 目录、演员、详情、资源与云盘响应解析及标题翻译 |
| `core:sync` | 备份导入导出、恢复点、旧数据迁移、WebDAV 逻辑版本与墓碑合并 |
| `core:cloud` | 115 / 123 云盘任务、字幕上传、幂等回执与账号切换保护 |
| `core:data` | 连接 Room Flow、DataStore 和业务仓库，协调追新扫描、同步状态、目录投影和会话失效 |
| `feature:common` | 各页面共用的作品操作、选择、撤销和反馈 |
| `feature:discover` | 来源、搜索、目录筛选、继续浏览 |
| `feature:follow` | 演员与新作、分组、暂缓和连续处理 |
| `feature:library` | 片库全文检索、清单、状态与评分筛选 |
| `feature:detail` | 鉴定、资源入口、ZoomImage 剧照和 Media3 播放 |
| `feature:mine` | 即时偏好和数据、账号、连接的管理入口 |

各 Feature 的 ViewModel 持有不可变界面状态，接收界面事件并调用仓库。Room Flow 驱动作品、关注和操作历史，DataStore 驱动偏好，WorkManager 按网络条件运行自动 WebDAV 同步。

Kotlin 契约测试直接读取仓库 `tests/fixtures` 和 `packages/shared-parsers` 中的固定输入。同步测试使用 `tests/fixtures/sync-computation-golden.json` 对比投影、版本差分、合并、可见记录、重建结果和标准化 JSON 字节。真机测试覆盖 Room、备份、旧 IndexedDB 样本、导航重建和触控交互。

## V28 升级构建

部署环境注入 `JHS_V28_KEYSTORE`、`JHS_V28_STORE_PASSWORD`、`JHS_V28_KEY_ALIAS` 和 `JHS_V28_KEY_PASSWORD` 后运行以下命令。

```sh
./gradlew -PjhsV28Upgrade=true :app:assembleRelease
```

升级构建使用 `io.github.teamper.jhs.dev`、versionCode 30、minSdk 29，启用原包签名配置及首启迁移。部署前使用 `apksigner verify --print-certs` 与 V28 对比证书指纹。先在带有已知测试片库和备份的设备上执行覆盖安装，再校对片库、偏好、回执和恢复点。迁移使用 `https://localhost` 下的 `JAV-JHS/appData` 只读快照，Room 事务提交后记录迁移标记。备份仍支持桌面 V4 JSON 及便携密文。
