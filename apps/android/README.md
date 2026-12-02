# JHS Android

JHS Android 是 Kotlin 与 Jetpack Compose 应用。界面使用 Miuix，顶部按钮、底部胶囊与快捷面板从 Compose 内容层实时采样。API 33 起启用透镜折射，API 31–32 使用硬件模糊，API 29–30 使用低透明度染色与描边。设置可切换深浅主题、强调色和玻璃档位。发现页支持 JavDB 和 FC2。可打开独立 WebView 会话完成 JavDB 登录，返回后重新读取目录。旧 JavBus 作品与演员可在本地管理，原站链接由系统浏览器打开。

## 构建

需要 JDK 17 或 21、Android SDK Platform 37.0、Build Tools 36.0.0 和 Gradle Wrapper 9.3.1。

```sh
npm run check:android
npm run build:android
```

也可在本目录直接运行。Windows 入口为 `gradlew.bat`。

```sh
./gradlew testDebugUnitTest assembleDebug
./gradlew assembleDebugAndroidTest
adb devices -l
./gradlew connectedDebugAndroidTest
```

调试 APK 使用 `io.github.teamper.jhs.dev.native.lab`。Debug 及仪器测试 APK 位于 `app/build/outputs/apk`。安装测试 APK 后可在已授权的真机上运行。

```sh
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w io.github.teamper.jhs.dev.native.lab.test/androidx.test.runner.AndroidJUnitRunner
```

## 真机验收

- 在 API 33 或以上打开搜索筛选和评分备注。用亮色、高对比封面与深色封面作为背景，分别核对浅深主题的文字和图标、透镜与描边。点遮罩、按返回或下拉把手应关闭面板。备注键盘弹出时，输入区域和保存按钮应可滚动到达。用 TalkBack 检查焦点留在面板内。
- 在 API 31–32 查看模糊回退，在 API 29–30 查看描边与染色。缩小屏宽或调大系统字体，核对胶囊、面板和详情导航。
- 关闭自动翻页，在发现页加载至少两页。记录一张卡片及其位置，进入详情并调整评分，使用系统返回和界面「返回」分别验证。列表应接续已加载内容与滚动位置，网络日志中保持原首页请求次数。再从演员页返回，核对「全选」只取当前结果。
- 打开长标题作品，在小屏和大字号下滑动，核对完整标题、状态栏、返回和更多按钮，以及复制番号。检查海报滚过发现、片库与追新的玻璃吸顶栏。
- 在追新切换海报网格和紧凑列表，组合身高、多个罩杯、演员类别和处理状态。从连续处理分别暂缓、跳过、收藏及标记已下载，核对下一条、剩余计数和处理结果。
- 用测试翻译服务验证顺序、停用、重试与原题显示。用有匹配视频的测试 115 账号保存及上传字幕，核对文件与视频同目录、同名检查、切换账号和待核实回执。验证两个磁力面板的字幕筛选。
- 用测试 WebDAV 连接检查手动同步和历史恢复。启用自动同步后，分别用待同步改动和超过 30 分钟的上次记录触发；同步过程中切到后台，再回前台核对恢复与最近同步状态。

## 工程职责

| 模块 | 职责 |
| --- | --- |
| `app` | 装配数据源与系统能力，管理路由、选择、通知、文件选择和会话结果 |
| `design-system` | Miuix 配色、Backdrop 内容采样、玻璃导航、海报墙与共用控件 |
| `core:model` | 作品身份、状态位与 V4 便携数据合同 |
| `core:database` | Room 事务、SQLite FTS5 trigram、操作审计、独立云盘回执数据库 |
| `core:network` | HTTPS 来源校验、OkHttp 请求取消与 WebView 多配置账号会话 |
| `core:crypto` | AndroidKeyStore `jhs-values`、PBKDF2/AES-GCM、旧 WebView 快照读取与系统备份写入 |
| `core:parsers` | 目录、演员、详情、资源与云盘响应解析 |
| `core:sync` | 备份导入导出、恢复点、旧数据迁移、WebDAV 逻辑版本与墓碑合并 |
| `feature:discover` | 来源、搜索、目录筛选、继续浏览 |
| `feature:follow` | 演员与新作、分组、暂缓和连续处理 |
| `feature:library` | 片库全文检索、清单、状态与评分筛选 |
| `feature:detail` | 鉴定、资源入口、ZoomImage 剧照和 Media3 播放 |
| `feature:mine` | 即时偏好和数据、账号、连接的管理入口 |

桌面验证仍从仓库根运行 `npm run check`。Kotlin 契约测试直接读取仓库 `tests/fixtures` 和 `packages/shared-parsers` 中的固定输入。同步测试使用 `tests/fixtures/sync-computation-golden.json` 对比投影、版本差分、合并、可见记录、重建结果和标准化 JSON 字节。真机测试覆盖 SQLite、备份和核心导航。

## V28 升级构建

部署环境注入 `JHS_V28_KEYSTORE`、`JHS_V28_STORE_PASSWORD`、`JHS_V28_KEY_ALIAS` 和 `JHS_V28_KEY_PASSWORD` 后运行以下命令。

```sh
./gradlew -PjhsV28Upgrade=true :app:assembleRelease
```

升级构建使用 `io.github.teamper.jhs.dev`、versionCode 30、minSdk 29，启用原包签名配置及首启迁移。部署前使用 `apksigner verify --print-certs` 与 V28 对比证书指纹。先在带有已知测试片库和备份的设备上执行覆盖安装，再校对片库、偏好、回执和恢复点。迁移使用 `https://localhost` 下的 `JAV-JHS/appData` 只读快照，Room 事务提交后记录迁移标记。备份仍支持桌面 V4 JSON 及便携密文。
