// @ts-check

/**
 * Canonical settings definition source for JHS 6.5.
 *
 * Every UI-visible setting is registered here once; the full settings dialog,
 * the quick settings panel and any future surface read the same descriptor and
 * write through the same SettingsService key. Feature toggles are "live":
 * changes apply immediately through the feature owner's mount/unmount/reconfigure.
 */
import { PRODUCT_NAMES } from "../core/product-names.js";
import { DEFAULT_QUICK_FILTER_OPTIONS } from "../core/list-filters.js";
import { parseBooleanSetting } from "../core/feature-helpers.js";
import { MANUAL_SETTINGS } from "../contracts/manual-settings.js";
import { stringList, booleanMap, resourceValidators } from "./settings-sync-validation.js";
import { DEFAULT_TRANSLATION_PROMPT, normalizeTranslationPrompt } from "../core/translation-model.js";
import { normalizeCloudSetting } from "../services/resource-settings-service.js";

/** @param {import("./settings-registry.js").SettingsRegistry} registry */
export function registerDefaultSettings(registry) {
    for (const descriptor of MANUAL_SETTINGS) registry.register(descriptor);
    for (const [key, label, type, defaultValue] of /** @type {Array<[string, string, string, any]>} */ ([
        ["enabledExternalSites", "外部站点选择", "json", []], ["imageSearchSelections", "图片搜索站点", "json", {}],
        ["magnetHubSelectedEngine", "磁力来源选择", "text", ""], ["newVideoViewMode", "新作品视图", "text", ""],
        ["tagExpanded", "标签展开", "boolean", false], ["actressAvatarSourceIndex", "头像来源", "number", 0],
    ])) registry.register({ key, label, type, defaultValue, owner: "PersonalPreferencesFeature", effect: "live", surfaces: [],
        ...(key === "enabledExternalSites" ? { validateSync: stringList } : key === "imageSearchSelections" ? { validateSync: booleanMap } : key === "tagExpanded" ? { validateSync: (/** @type {any} */ value) => typeof value === "boolean" } : key === "actressAvatarSourceIndex" ? { validateSync: (/** @type {any} */ value) => Number.isSafeInteger(value) && value >= 0 } : {}),
    });
    for (const [key, validateSync] of Object.entries(resourceValidators)) registry.register({ key, label: ({ customMagnetSources: "自定义磁力源", magnetTagRules: "磁力标签规则", magnetFilterRules: "磁力过滤规则", magnetBuiltInSources: "内置磁力源", detailShortcuts: "详情快捷键" })[key], type: "json", owner: key === "detailShortcuts" ? "DetailShortcutFeature" : "MagnetFeature", effect: "manual", surfaces: [], validateSync });
    const boolean = { type: "boolean", effect: "live" };
    const yes = "yes", no = "no";
    /** @type {Record<string, string>} */
    const sections = {
        enableVerticalModel: "appearance", hoverBigImg: "appearance",
        enableScreenSvg: "media", enableLoadScreenShot: "media", enablePreviewVideo: "media", enableLoadPreviewVideo: "media",
        enableVideoSvg: "card-buttons", enableHandleSvg: "card-buttons", enableSiteSvg: "card-buttons", enableCopySvg: "card-buttons",
        autoPage: "list", translateTitle: "list", enableLoadReview: "detail", enableLoadActressInfo: "detail",
        enableLoadOtherSite: "resources", enableMagnetsFilter: "filter",
    };
    const quickContributions = { enableLoadScreenShot: "detail.screenshot", enablePreviewVideo: "detail.javdb-preview",
        enableLoadPreviewVideo: "detail.javdb-preview", autoPage: "list.auto-page", translateTitle: "translation.title",
        enableLoadReview: "detail.reviews", enableLoadActressInfo: "identity.actress-info", enableMagnetsFilter: "detail.native-magnets",
        enable115Match: "external-bridge.115-match", enableLoadOtherSite: "external-sites.links" };
    /** @param {string} key @param {string} owner @param {string} label @param {Record<string, any>} [extra] */
    const toggle = (key, owner, label, extra = {}) => registry.register({ key, owner, label, contribution: quickContributions[/** @type {keyof typeof quickContributions} */ (key)], section: sections[key], ...boolean, defaultValue: extra.defaultValue ?? yes, ...extra });
    /** @param {unknown} value @param {number} fallback @param {number} min @param {number} max */
    const normalizeInteger = (value, fallback, min, max) => {
        const parsed = Number(value);
        if (!Number.isFinite(parsed)) return fallback;
        return Math.min(max, Math.max(min, Math.round(parsed)));
    };

    registry.register({ key: "enableSubtitle115Upload", owner: "SubtitleFeature", label: "115 字幕直传", section: "cloud", type: "boolean", defaultValue: true, effect: "live", surfaces: ["full"], normalize: (/** @type {unknown} */ value) => parseBooleanSetting(value, true) });
    toggle("coverContextMenu", "ListPageFeature", "封面右键屏蔽菜单", { section: "filter", defaultValue: true, surfaces: ["full"], normalize: (/** @type {unknown} */ value) => parseBooleanSetting(value, true) });
    // ---- Screenshot（列表按钮与详情自动加载独立开关） ----
    toggle("enableScreenSvg", "ScreenshotFeature", "列表长缩略图", {
        description: "在列表卡片显示长缩略图入口",
        surfaces: ["full"], defaultValue: yes,
    });
    toggle("enableLoadScreenShot", "ScreenshotFeature", "详情页长缩略图", {
        description: `在详情页与 ${PRODUCT_NAMES.fc2} 页面加载长缩略图`,
        surfaces: ["full", "quick"],
    });

    // ---- Preview（总开关 + DMM 增强子开关） ----
    toggle("enablePreviewVideo", "PreviewVideoFeature", "预览视频", {
        description: "在列表与详情页显示预览视频",
        surfaces: ["full", "quick"],
    });
    toggle("enableLoadPreviewVideo", "PreviewVideoFeature", `${PRODUCT_NAMES.dmm} 高画质预览`, {
        description: `优先使用 ${PRODUCT_NAMES.dmm} 高画质预览，关闭后使用站点预览`,
        surfaces: ["full", "quick"],
        indent: true,
    });

    // ---- 卡片按钮 ----
    toggle("enableVideoSvg", "CoverButtonFeature", "播放", { description: "", surfaces: ["full"] });
    toggle("enableHandleSvg", "CoverButtonFeature", "鉴定", { description: "", surfaces: ["full"] });
    toggle("enableSiteSvg", "CoverButtonFeature", "第三方站点", { description: "", surfaces: ["full"] });
    toggle("enableCopySvg", "CoverButtonFeature", "复制", { description: "", surfaces: ["full"] });

    // ---- 列表 ----
    toggle("autoPage", "AutoPageFeature", "瀑布流", {
        description: "滚动到底加载下一页，开启后仅支持默认排序",
        surfaces: ["full", "quick"],
    });
    toggle("translateTitle", "TranslateFeature", "标题翻译", {
        description: "翻译列表与详情页标题",
        surfaces: ["full", "quick"],
    });
    toggle("androidTranslateTitle", "TranslateFeature", "标题翻译", { defaultValue: yes, surfaces: [] });
    registry.register({ key: "androidCatalogLayout", owner: "PersonalPreferencesFeature", label: "作品视图", type: "select", defaultValue: "grid",
        options: [["grid", "海报墙"], ["list", "列表"]], surfaces: [], effect: "live", validate: (/** @type {unknown} */ value) => value === "grid" || value === "list" });
    registry.register({key:"translationPrompt",owner:"TranslateFeature",label:"翻译提示模板",type:"text",defaultValue:DEFAULT_TRANSLATION_PROMPT,effect:"live",surfaces:[],normalize:normalizeTranslationPrompt,validateSync:(/** @type {any} */ value) => typeof value === "string" && value.includes("{text}") && value.length <= 16000 && !value.includes("\0")});
    for (const [key,label,defaultValue,min,max] of /** @type {Array<[string,string,number,number,number]>} */ ([
        ["translationConcurrency","翻译并发",2,1,10],
    ])) registry.register({key,owner:"TranslateFeature",label,type:"number",defaultValue,min,max,step:1,effect:"live",surfaces:[],normalize:(/** @type {unknown} */ value) => normalizeInteger(value,defaultValue,min,max),validateSync:(/** @type {any} */ value) => Number.isSafeInteger(value) && value >= min && value <= max});
    toggle("hoverBigImg", "ListImageFeature", "悬浮大图", {
        description: "悬停封面时显示大图",
        surfaces: ["full", "quick"],
        defaultValue: no,
    });
    registry.register({
        key: "defaultQuickFilterTab", owner: "ListPageFeature", label: "默认筛选",
        description: "下次进入列表时生效",
        type: "select", defaultValue: "waitCheck", effect: "nextNavigation", surfaces: ["full"],
        options: DEFAULT_QUICK_FILTER_OPTIONS,
    });

    // ---- 详情 ----
    toggle("enableJavDbApp", "JavDbAppFeature", "启用 JavDB App 接口", {
        section: "javdb-app", defaultValue: yes, surfaces: ["full"],
        description: "默认优先从 jdforrepam.com 读取公开清单与短评，无需登录。关闭后仅使用网页。",
    });
    toggle("enableLoadReview", "ReviewFeature", "评论", {
        description: `在详情页与 ${PRODUCT_NAMES.fc2} 页面显示评论`,
        surfaces: ["full", "quick"],
    });
    toggle("enableLoadOtherSite", "OtherSiteFeature", "第三方站点", {
        description: "在详情页显示第三方站点入口",
        surfaces: ["full", "quick"],
    });
    toggle("enableLoadActressInfo", "ActressInfoFeature", "演员信息", {
        description: "在详情页与演员页显示资料",
        surfaces: ["full", "quick"],
    });
    toggle("enableMagnetsFilter", "MagnetFeature", "磁力质量过滤", {
        description: "隐藏低质量磁力",
        surfaces: ["full"],
    });

    registry.register({ key: "privacyTargets", owner: "PrivacyFeature", label: "隐私遮罩目标", type: "json", defaultValue: ["title", "code", "actors", "images", "video"], effect: "live", surfaces: [], validateSync: (/** @type {any} */ value) => Array.isArray(value) && value.every(item => ["title", "code", "actors", "images", "video"].includes(item)) });
    registry.register({ key: "privacyShortcut", owner: "PrivacyFeature", label: "隐私遮罩快捷键", type: "json", defaultValue: null, effect: "live", surfaces: [], validateSync: (/** @type {any} */ value) => value === null || Boolean(value && resourceValidators.detailShortcuts({ favorite: value })) });

    // ---- 界面/布局 ----
    toggle("needClosePage", "WorkflowFeature", "鉴定后关闭详情页", {
        description: "鉴定完成后自动关闭",
        surfaces: ["full", "quick"],
    });
    toggle("enableVerticalModel", "LayoutFeature", "竖图模式", {
        description: "使用竖图比例显示封面",
        surfaces: ["full", "quick"],
        defaultValue: no,
    });
    registry.register({ key: "mobileMode", owner: "LayoutFeature", label: "移动模式", type: "select", defaultValue: "auto", effect: "live", surfaces: ["full"], options: Object.freeze([{ value: "auto", label: "自动检测" }, { value: "on", label: "强制开启" }, { value: "off", label: "强制关闭" }]) });
    registry.register({ key: "themeMode", owner: "ThemeFeature", label: "主题", type: "select", defaultValue: "light", effect: "live", surfaces: ["full"], options: Object.freeze([{ value: "light", label: "浅色" }, { value: "dark", label: "深色" }, { value: "auto", label: "跟随系统" }]) });
    registry.register({ key: "containerColumns", owner: "LayoutFeature", label: "列表列数", type: "number", defaultValue: 5, min: 2, max: 8, step: 1, integer: true, normalize: (/** @type {unknown} */ value) => normalizeInteger(value, 5, 2, 8), effect: "live", surfaces: ["full"] });
    registry.register({ key: "containerWidth", owner: "LayoutFeature", label: "列表宽度", type: "number", defaultValue: 100, min: 70, max: 100, step: 1, integer: true, normalize: (/** @type {unknown} */ value) => normalizeInteger(value, 100, 70, 100), effect: "live", surfaces: ["full"] });
    registry.register({ key: "detailCoverRatio", owner: "LayoutFeature", label: "JavDB 桌面详情比例", section: "detail", type: "select", defaultValue: "auto", effect: "live", surfaces: ["full"], options: [
        { value: "auto", label: "跟随站点" }, { value: "balanced", label: "等宽" }, { value: "wide-cover", label: "封面更宽" }, { value: "wide-info", label: "信息更宽" },
    ] });

    registry.register({ key: "enableMediaLibrary", owner: "MediaLibraryFeature", label: "媒体库联动", type: "boolean", defaultValue: false, effect: "live", surfaces: [], normalize: (/** @type {unknown} */ value) => parseBooleanSetting(value, false) });

    // ---- 资源/高级（完整设置面板自行管理交互，仅注册 descriptor） ----
    registry.register({ key: "screenshotMode", owner: "ScreenshotFeature", label: "截图来源模式", type: "select", defaultValue: "auto", effect: "manual", surfaces: ["full"], options: Object.freeze([{ value: "auto", label: "自动选择" }, { value: "manual", label: "手动选择" }]) });
    registry.register({ key: "screenshotProviders", owner: "ScreenshotFeature", label: "截图来源", type: "json", defaultValue: [], effect: "manual", surfaces: ["full"] });
    registry.register({ key: "enableClog", owner: "CoreFeature", label: "日志", type: "boolean", defaultValue: yes, effect: "live", surfaces: ["full"], options: Object.freeze([{ value: yes, label: "开启" }, { value: no, label: "关闭" }]) });
    registry.register({ key: "videoMuted", owner: "PreviewVideoFeature", label: "视频默认静音", section: "media", type: "boolean", defaultValue: true, effect: "live", surfaces: ["full"], normalize: (/** @type {unknown} */ value) => parseBooleanSetting(value, true) });

    // ---- 云盘服务（与完整设置的云盘面板共用 Catalog / Binding） ----
    toggle("enable123Offline", "OfflineFeature", `${PRODUCT_NAMES.pan123}离线`, {
        description: `支持磁力，需先在 ${PRODUCT_NAMES.pan123}页面同步授权`,
        surfaces: ["full"], section: "cloud", defaultValue: true, normalize: (/** @type {unknown} */ value) => parseBooleanSetting(value, false),
    });
    toggle("enable115Offline", "OfflineFeature", `${PRODUCT_NAMES.one115} 离线下载`, {
        description: "支持磁力与 ED2K，弹窗支持列表页后台接管",
        surfaces: ["full"], section: "cloud", defaultValue: false, normalize: (/** @type {unknown} */ value) => parseBooleanSetting(value, false),
    });
    toggle("enable115OfflineFileSelection", "OfflineFeature", "离线前选择文件", {
        description: "仅磁力，需读取对应种子清单，未选择不会提交，选文件提交后跳过杂项清理",
        surfaces: ["full"], section: "cloud", defaultValue: false, normalize: (/** @type {unknown} */ value) => parseBooleanSetting(value, false),
    });
    for (const [key, label, description] of [
        ["enable115OfflineVerify", "离线后核验并自动重命名", "新任务核验通过后自动标记已下载，按模板重命名番号匹配、体积达标的视频，保留分卷号和扩展名。同名或分卷不明确时跳过，翻页或刷新后后台自动续跑。"],
        ["enable115CleanupFailedTasks", "清理失败任务", "仅磁力任务生效。仅移除核验确认失败的任务记录，保留文件"],
        ["enable115CleanupJunkFiles", "清理杂项文件", "仅磁力任务生效，选文件提交时跳过。主视频达标后清理任务目录内的小型 .nfo、图片等杂项，保留字幕和视频"],
    ]) {
        toggle(key, "OfflineFeature", label, { description, surfaces: ["full"], section: "cloud", defaultValue: false,
            normalize: (/** @type {unknown} */ value) => parseBooleanSetting(value, false) });
    }
    registry.register({
        key: "oneOneFiveVerifyMinSizeMB", owner: "OfflineFeature", label: "主视频最小体积（MB）", description: "范围 1–102400 MB",
        type: "number", defaultValue: 150, effect: "live", surfaces: ["full"], section: "cloud",
        min: 1, max: 102400, step: 1, normalize: (/** @type {unknown} */ value) => normalizeCloudSetting("oneOneFiveVerifyMinSizeMB", value),
    });
    registry.register({ key: "oneOneFiveOfflineFolderBinding", owner: "OfflineFeature", label: "115 离线目录账号绑定", type: "text",
        defaultValue: "", effect: "live", surfaces: [],
        validateSync: (/** @type {unknown} */ value) => typeof value === "string" && (!value || /^[a-f0-9]{64}$/.test(value)),
    });
    registry.register({ key: "oneOneFiveOfflineFolderId", owner: "OfflineFeature", label: "离线目录 ID", description: "填入数字 cid，留空使用默认目录", type: "text", defaultValue: "", section: "cloud", effect: "live", surfaces: ["full"],
        normalize: (/** @type {unknown} */ value) => typeof value === "string" ? value.trim() : "",
        validateSync: (/** @type {unknown} */ value) => {
            if (typeof value !== "string") return false;
            normalizeCloudSetting("oneOneFiveOfflineFolderId", value);
            return true;
        },
    });
    registry.register({ key: "oneOneFiveRenameTemplate", owner: "OfflineFeature", label: "重命名模板", description: '用于离线核验通过后的自动重命名及手动预览。留空沿用原规则。可用 ${code} 番号、${title} 标题、${actors} 演员、${suffix} 分段及清晰度等后缀。自动保留扩展名。模板引用的 ${title} 或 ${actors} 缺少对应资料时自动省略空字段并继续重命名。', type: "text", defaultValue: "", section: "cloud", effect: "live", surfaces: ["full"] });
    registry.register({
        key: "offlineProviderMode", owner: "OfflineFeature", label: "默认服务", description: "选择优先使用的离线服务",
        type: "select", defaultValue: "ask", effect: "live", surfaces: ["full"], section: "cloud",
        options: Object.freeze([{ value: "ask", label: "每次询问" }, { value: "123", label: "优先 123" }, { value: "115", label: "优先 115" }]),
        normalize: (/** @type {unknown} */ value) => ["ask", "123", "115"].includes(String(value)) ? String(value) : "ask",
    });
    toggle("enable115Match", "OfflineFeature", `${PRODUCT_NAMES.one115} 文件匹配`, {
        description: "按番号查找云盘中的影片",
        surfaces: ["full"], section: "cloud", defaultValue: false, normalize: (/** @type {unknown} */ value) => parseBooleanSetting(value, false),
    });
    toggle("enable115LoginRedirect", "OfflineFeature", "未登录时显示入口", {
        description: `提交失败时显示 ${PRODUCT_NAMES.one115} 登录入口`,
        surfaces: ["full"], section: "cloud", defaultValue: false, normalize: (/** @type {unknown} */ value) => parseBooleanSetting(value, false),
    });
    registry.register({
        key: "oneOneFiveConcurrency", owner: "OfflineFeature", label: "匹配并发数", description: "115 文件匹配的并发请求数，范围 1–10",
        type: "number", defaultValue: 4, effect: "live", surfaces: ["full"], section: "cloud",
        min: 1, max: 10, step: 1, normalize: (/** @type {unknown} */ value) => normalizeInteger(value, 4, 1, 10),
    });
    registry.register({
        key: "oneOneFiveCacheMinutes", owner: "OfflineFeature", label: "匹配缓存（分钟）", description: "115 文件匹配结果的缓存时长，范围 1–1440 分钟",
        type: "number", defaultValue: 60, effect: "live", surfaces: ["full"], section: "cloud",
        min: 1, max: 1440, step: 1, normalize: (/** @type {unknown} */ value) => normalizeInteger(value, 60, 1, 1440),
    });
}
