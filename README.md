<div align="center">

# JHS

**JAV Helper Suite**

JavDB、JavBus 浏览、收藏与信息增强脚本

[![Version](https://img.shields.io/github/v/release/Teamper/JHS?label=version)](https://github.com/Teamper/JHS/releases/latest)
[![Userscript](https://img.shields.io/badge/Tampermonkey-userscript-f59e0b)](https://github.com/Teamper/JHS/releases/latest/download/JHS.user.js)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-43853d)](package.json)
[![License](https://img.shields.io/badge/license-MIT-22c55e)](LICENSE)

[安装最新正式版](https://github.com/Teamper/JHS/releases/latest/download/JHS.user.js) · [查看更新记录](CHANGELOG.md) · [7.0.4 发布说明](release-notes/7.0.4.md) · [反馈问题](https://github.com/Teamper/JHS/issues)

</div>

JHS 在 JavDB 和 JavBus 页面内提供作品鉴定、演员追新、资源检索、云盘离线和数据管理。桌面可通过工具栏和快捷键操作，手机可从悬浮菜单打开常用工具。

> 本项目仅提供网页信息整理与效率增强能力。请遵守所在地法律、目标网站条款及第三方服务规则，并仅处理你有权访问的内容。

## 7.0.4 核心变化

当前正式版为 **7.0.4**（2026-12-23）。

- **115 离线全链路与自动重命名**。开启「离线后核验并自动重命名」后，列表页通过每任务独立键队列接管详情弹窗已提交的任务，支持近三页回执查找、磁力单文件／ED2K 大目录安全降级与回读确认，核验通过自动标记已下载并定向刷新页面 115 匹配。
- **115 离线前选文件、整理刮削与网盘备份（#27）**。磁力离线前可读取本地 v1 种子或查询 Sukebei 勾选文件；详情页新增「整理刮削」支持 NFO 与海报／背景图上传；「备份与数据」支持明文 JSON 上传到 115 与按项增量合并恢复。
- **115 匹配降载与设置体验升级**。统一域名前缀、分卷与 14 种视频扩展名匹配并取消普通番号短尾号全盘搜索；重组完整设置「云盘与离线」分组并补全联动禁用与重命名模板实时预览，启用 115 自动登录状态检测。
- **JavDB 扫新降载、高亮作用域与多端体验打磨（#33 / #34）**。新作品检测统一每批最多 5 人串行、5 分钟冷却与账号停用自动暂停；新增列表收藏演员三态高亮作用域并修复卡片下边框对齐；统一深浅主题、桌面字号、移动端筛选栏、FAB 避让与按需样式加载。

[7.0.4 发布说明](release-notes/7.0.4.md) · [7.0.4 更新记录](CHANGELOG.md#704---2026-12-23)

## 功能概览

| 分类 | 主要能力 |
| --- | --- |
| 状态管理 | 收藏、已下载、已看、主动屏蔽四项可独立组合。普通详情和 FC2 弹窗可录制鉴定快捷键，并可编辑作品备注与 1–5 星个人评分。鉴定记录支持筛选、排序、批量处理和撤销。 |
| 列表与清单 | 支持待鉴定、全部未下载等智能筛选、跨页勾选、批量标记与复制番号。登录 JavDB 后可将选中作品加入或移出账号清单。自动翻页时可手动重排已加载卡片，后续作品按站点顺序追加。批量操作按筛选范围执行，「全部」包含屏蔽项。 |
| 欧美作品识别 | JavDB 欧美作品只显示厂牌标签时，按站内作品 ID 独立保存状态。详情标题含发行码时，可用发行码搜索磁力和字幕。 |
| 演员与新作追踪 | JavDB 详情一键收藏或取消收藏演员，可配置列表收藏演员三态高亮作用域（所有列表／忽略当前页演员／关闭列表高亮）。追新工作台可分批补齐身材资料及历史作品索引，支持按身高、罩杯、年龄、类别、VR 和作品状态筛选，以及忽略、暂缓、恢复等操作。手动与自动新作检测均按批次限流（每批最多 5 人、串行间隔 10 秒、5 分钟冷却），识别账号停用或限流后自动暂停。演员来源失效可重试或重绑。 |
| 内容过滤 | 手动屏蔽、划词添加屏蔽词、影片标题和评论关键词及演员黑名单。作品规则命中后可在「屏蔽项」集中查看，并展开卡片上的屏蔽原因。评论命中项可临时查看。 |
| 详情、翻译与字幕 | 支持详情标题翻译、切换原文和列表批量翻译。字幕可从迅雷与 SubtitleCat 聚合并按来源、语言筛选，支持预览、下载和上传到 115。JavDB 桌面详情可跟随原站、等宽或加宽封面／信息栏。 |
| 图片、预告与评论 | 聚合剧照、ProjectJav／JavFree／JavStore 长缩略图、预告片、短评和相关清单。默认优先通过 JavDB App 读取公开清单与短评（可关闭，异常时冷却回退网页），并提供独立 App 片库。预告片支持 `Space`/`M`/方向键/`WASD` 播放快捷键及 DMM 官方 GraphQL 备源兜底；剧照与长图共用查看器，支持切图、缩放、拖动和单源重试。 |
| 磁力与 FC2 | 磁力按来源陆续显示，统一过滤、去重并支持排序、刷新、单源重试及基于 WhatsLink 的按需「验车」与截图预览。FC2 接入 FC2CMADB 支持演员资料与作品分页浏览，遇会员限制时自动从公开源补全详情并搜索第三方磁力，登录后可标记或撤销原站「想看」「看过」。 |
| 云盘与媒体库 | 123 云盘支持 Magnet，115 支持 Magnet 和 ED2K。115 支持自动登录检测、多阶段番号匹配（兼容域名前缀与分卷标记）、播放、单／批量预览重命名、自定义离线目录 ID 与命名模板、单影片整理刮削（NFO／海报／背景图）、网盘明文备份与增量恢复，以及默认关闭的磁力离线前选文件、离线后核验自动重命名与可选安全清理。Emby / Jellyfin 支持多连接、列表入库筛选及详情版本核对。 |
| 隐私与交互 | 隐私遮罩支持快捷键与按住临时查看。完整设置支持搜索、分栏草稿和页底统一保存，快捷设置即时生效。桌面与移动端均提供悬浮工具菜单。 |
| 数据、同步与诊断 | 支持本地导入导出、WebDAV 多端自动同步与历史快照恢复、迁移快照、数据体检、离线历史与全库统计。7／30 天活动趋势基于 6.4.0 起的操作记录。 |
| 其他端开发预览 | [Chrome / Edge Manifest V3 扩展](docs/development.md#扩展开发预览)提供独立工作台、跨站片库与侧栏。[Kotlin / Compose Android 工程](apps/android/README.md)有独立的构建和真机验收入口。 |

## 支持范围

| 站点或服务 | 支持内容 |
| --- | --- |
| JavDB | 列表、详情、演员、进阶检索、分类影片榜、热播、TOP250 和 FC2 分类浏览。演员追新、清单、FC2 原站操作及可选 App 公开读取与独立片库按页面及登录状态提供。 |
| JavBus | 列表、详情、演员页跳页、主要作品状态功能、相关作品、图片／视频预览及资源工具。 |
| 123 云盘 | 默认启用 Magnet 离线。在 123 云盘页面同步授权后可提交。 |
| 115 | 在设置中启用并登录后可提交 Magnet / ED2K、离线前选文件、多阶段匹配文件、播放、预览重命名、上传字幕、单影片整理刮削、网盘备份与恢复、核实待确认回执及可选离线后核验与自动重命名。 |
| Emby / Jellyfin | 启用媒体库联动并添加连接后，可筛选已入库作品、查看匹配条目及版本。 |
| 翻译服务 | 默认 Google，可配置 DeepSeek、OpenAI Responses、Gemini、DeepLX、DeepL 或自定义服务，以及尝试顺序。 |
| 迅雷 / SubtitleCat | 字幕来源，提供聚合搜索、预览和下载。 |
| JavTrailers / DMM | 预告片查询、DMM 官方 GraphQL 备源与辅助页面。 |
| FC2CMADB / FC2 市场 / 123AV | FC2 演员资料、作品分页与会员限制下的公开详情兜底。 |
| WhatsLink | MagnetHub 磁力结果按需「验车」元数据与截图预览。 |
| ProjectJav / JavFree / JavStore | 长缩略图来源。默认启用 JavStore，其余可按需打开。 |
| WebDAV | 自动同步、历史快照和旧备份恢复。各设备接入同一 WebDAV 库，并在本机配置连接。 |

第三方站点改版、访问限制和网络环境都可能影响单项检索或预览。已保存在浏览器中的作品状态可继续使用。

## 安装与更新

| 渠道 | 安装入口 | 更新方式 |
| --- | --- | --- |
| 正式版 | [安装最新正式版](https://github.com/Teamper/JHS/releases/latest/download/JHS.user.js) | 更新检查来自 `main` 的脚本元数据，安装包来自 GitHub 最新正式 Release。 |
| 7.0 候选版 | [安装 RC 通道](https://raw.githubusercontent.com/Teamper/JHS/rc-channel/JHS-7.0.rc.user.js) | 安装名称为 `JHS RC 7.0`，同系列随 RC 通道更新。 |
| 7.0 开发版 | [安装 Dev](https://raw.githubusercontent.com/Teamper/JHS/develop/JHS-7.0.dev.user.js) | 安装名称为 `JHS Dev 7.0`，从同一入口重新安装可更新至已交付的开发构建。 |

1. 在浏览器中安装并启用 Tampermonkey，按浏览器提示允许其运行用户脚本。
2. 从上表选择一个渠道，在 Tampermonkey 确认脚本名称并安装。同一站点只启用一个 JHS 脚本。
3. 打开 JavDB 或 JavBus，用桌面工具栏或移动端悬浮菜单进入鉴定、筛选和设置。调整完整设置后，在页底保存。

[已发布版本](https://github.com/Teamper/JHS/releases) · [7.0.4 发布说明](release-notes/7.0.4.md) · [RC3 相对 RC2 的变更](release-notes/7.0.0-rc.3.md)

### 从 6.5.2 升级或切换渠道

- 升级前进入「设置 → 备份与数据」导出本地备份。7.0.4 首次读取旧库时按需迁移至**数据版本 4**，并保留升级前恢复点。若要返回 6.5.2，请使用升级前导出的备份。
- 正式版用户可通过原正式通道更新。RC、Dev 与正式版采用独立安装身份。切换时从原脚本导出备份，安装目标脚本后按需导入，并重新连接所需账号及服务。
- 在「备份与数据 → 多端自动同步」保存 WebDAV 连接后，可同步作品、演员、追新决策及常用偏好，并可暂停、立即同步或恢复选定范围。旧手动和循环备份仍可在「查看备份」或本地导入中恢复。[WebDAV 同步与恢复](docs/webdav-sync.md)
- 本地数据默认存于浏览器的 `JAV-JHS` IndexedDB。WebDAV 连接、账号授权、服务密钥和设备信任由当前安装保管，导入时保留目标设备已有凭证。移动模式、列表列数和宽度由各端管理。

## 开发与质量门禁

基础测试支持 Node.js 20，完整开发和浏览器回归使用 Node.js 22 或更新版本。克隆仓库后运行 `npm ci` 和 `npm run check`。检查覆盖 Vitest、Dev 构建、类型与架构、第三方集成、性能预算、发布契约和产物审计。完整发布检查 `npm run check:release` 另包含浏览器功能、启动表现和视觉回归。

`develop` 用于开发与候选准备，`main` 对应正式发行。构建命令、质量门禁及发行流程见[开发与发布](docs/development.md)，协作和安全报告见[贡献指南](CONTRIBUTING.md)与[安全政策](SECURITY.md)。Sleazy Fork 中文附加信息的仓库源见[商店介绍](docs/sleazyfork.zh-CN.md)。

## 常见问题

<details>
<summary>安装后页面没有出现 JHS</summary>

检查 Tampermonkey 和手动选定的 JHS 渠道已启用、当前域名符合脚本匹配范围，再刷新页面。仍有问题时，可附上站点、浏览器、脚本版本和控制台错误。

</details>

<details>
<summary>某个外部搜索、翻译或预览突然失效</summary>

在设置的资源或诊断区检查对应来源。有单源重试入口时可先重试，也可切换来源。第三方站点的改版、登录要求与网络限制会影响结果。

</details>

<details>
<summary>怎样换设备，或恢复 WebDAV 的旧备份</summary>

在原设备导出本地备份，再在新设备导入，或在两端配置同一个 WebDAV 库。「历史恢复」用于自动同步快照，「查看备份」用于旧手动或循环备份。同步由运行 JHS 的站点页面执行。各设备需要分别配置连接及授权。

[WebDAV 同步与恢复](docs/webdav-sync.md)

</details>

<details>
<summary>Emby / Jellyfin 连上了，列表怎么看已入库作品</summary>

在完整设置中管理 Emby / Jellyfin 连接，填写服务器地址和 API Key，按需指定用户 ID，测试连接后启用该服务器并保存。开启媒体库联动后，可在列表筛选已入库作品，在详情查看匹配结果与版本。

</details>

<details>
<summary>115 为什么无法提交，或者结果显示待确认</summary>

先在设置启用 115 并确认当前账号已登录。自定义离线目录时填写账号可用的数字目录 ID。若任务待确认，先在鉴定记录的离线历史核实原任务回执，再决定是否重试。开启「离线后核验并自动重命名」后，新任务核验通过后会按模板重命名并自动标记已下载，同源详情弹窗提交成功后，支持油猴值监听的列表页会继续核验，请保留列表页。独立详情页或未接管时请保留原页面。关闭核验开关后不自动核验或重命名。手动重命名前可预览新旧文件名。

</details>

<details>
<summary>怎样反馈问题</summary>

说明复现步骤、站点、脚本版本及浏览器。请勿在公开反馈中提交 Cookie、Token、连接密码或备份文件。

[GitHub Issues](https://github.com/Teamper/JHS/issues) · [安全政策](SECURITY.md)

</details>

## 许可

项目采用 [MIT 许可](LICENSE)。第三方网站、接口和依赖适用各自的条款与许可。

## Star History

[![Teamper/JHS Star History](https://api.star-history.com/svg?repos=Teamper/JHS&type=Date)](https://www.star-history.com/#Teamper/JHS&Date)
