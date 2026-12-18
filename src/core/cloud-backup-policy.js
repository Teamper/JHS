// @ts-check
import { LOCAL_ONLY_SETTING_KEYS, PORTABLE_DATA_KEYS, validatePortableData } from "./migration.js";

/** @param {unknown} name */
export function isCloudBackupFilename(name) {
    return typeof name === "string" && /^JHS-backup-\d{8}T\d{6}Z-[0-9a-f]{8}\.json$/u.test(name);
}

/** @param {Date} [now] @param {string} [randomHex] */
export function buildCloudBackupFilename(now = new Date(), randomHex = crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8, "0")) {
    const name = "JHS-backup-" + now.toISOString().slice(0, 19).replace(/[-:]/gu, "") + "Z-" + randomHex + ".json";
    if (!isCloudBackupFilename(name)) throw new TypeError("云端备份文件名无效");
    return name;
}

// Keep the reviewed scalar subset in sync with MANUAL_SETTINGS via the policy test.
// Core cannot import contracts, and new descriptors must not silently opt into cloud export.
const allowed = new Set([
    "reviewCount", "waitCheckCount", "highlightedTagNumber", "checkConcurrencyCount", "checkRequestSleep",
    "checkBlacklist_intervalTime", "checkBlacklist_ruleTime", "checkFavoriteActress_IntervalTime",
    "checkNewVideo_intervalTime", "checkNewVideo_ruleTime", "httpTimeout", "httpRetryCount",
    "circuitBreakerThreshold", "circuitBreakerCooldown", "clogMsgCount", "enableCheckBlacklist",
    "enableCheckFavoriteActress", "enableCheckNewVideo", "enableTitleSelectFilter", "enableFavoriteActresses",
    "enableSaveActressCarInfo", "autoRemoveNewVideoMarkAfterBrowse", "favoriteActressListHighlight",
    "videoQuality", "tagPosition", "highlightedTagColor", "themeMode", "mobileMode", "autoPage",
    "defaultQuickFilterTab", "enableMagnetsFilter", "foldCategoryCollapsed", "enableVerticalModel",
    "hoverBigImg", "enableScreenSvg", "enableLoadScreenShot", "enablePreviewVideo", "enableLoadPreviewVideo",
    "enableVideoSvg", "enableHandleSvg", "enableSiteSvg", "enableCopySvg", "enableLoadReview",
    "enableLoadActressInfo", "containerColumns", "containerWidth", "detailCoverRatio", "tagExpanded",
    "newVideoViewMode", "actressAvatarSourceIndex",
]);
for (const key of LOCAL_ONLY_SETTING_KEYS) allowed.delete(key);

const sensitive = /password|token|apikey|secret|cookie|authorization|access(?:key)?id|signature|authkey|credential|webdav|emby|trustedorigin|trustedlocalorigin|snapshot|uploadrecord|syncstate/iu;
const signed = /[?&](?:ossaccesskeyid|signature|x-(?:amz|oss)-(?:signature|credential|security-token)|auth_key|access_token|api_key|token)=/iu;

/** @param {Record<string, any>} input */
export function sanitizeCloudBackupExport(input) {
    validatePortableData(input);
    /** @type {Record<string, any>} */
    const data = {};
    /** @type {string[]} */
    const omittedSettingKeys = [];
    let scrubbedFields = 0;
    /** @param {any} value @returns {any} */
    function clean(value) {
        if (typeof value === "string" && signed.test(value)) { scrubbedFields++; return undefined; }
        if (!value || typeof value !== "object") return value;
        if (Array.isArray(value)) return value.map(clean).filter(item => item !== undefined);
        /** @type {Record<string, any>} */
        const result = {};
        for (const [key, child] of Object.entries(value)) {
            if (["__proto__", "constructor", "prototype"].includes(key) || signed.test(key) || sensitive.test(key.replace(/[-_]/gu, ""))) {
                scrubbedFields++;
                continue;
            }
            const safe = clean(child);
            if (safe !== undefined) result[key] = safe;
        }
        return result;
    }
    if (input.data_version != null) data.data_version = Number(input.data_version);
    for (const key of PORTABLE_DATA_KEYS) {
        if (!Object.hasOwn(input, key) || input[key] == null) continue;
        if (key !== "setting") { data[key] = clean(input[key]); continue; }
        data.setting = {};
        for (const [name, value] of Object.entries(input.setting)) {
            if (!allowed.has(name) || typeof value === "object") { omittedSettingKeys.push(name); continue; }
            const safe = clean(value);
            if (safe !== undefined) data.setting[name] = safe;
        }
    }
    return { data, omittedSettingKeys, scrubbedFields };
}

/** @param {Record<string, any>} input */
export function sanitizeCloudBackupImport(input) {
    return sanitizeCloudBackupExport(input).data;
}
