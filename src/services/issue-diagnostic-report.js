// @ts-check
import { recent115Verification } from "../core/one115-verification-diagnostic.js";
import { JHS_ERROR_CODES } from "../core/jhs-error.js";
import { sanitizeDiagnosticText } from "../core/diagnostic-text.js";
import { migrateDisabledPlugins, parseDisabledPlugins } from "../core/legacy-plugin-contributions.js";
import { normalizeQuickFilterKey } from "../core/list-filters.js";

/** @typedef {{version?: string, site?: string, route?: string, mobile?: boolean, settings?: Readonly<Record<string, unknown>>, keywordCounts?: {filterTitleKeywords: number, reviewKeywords: number}, logs?: readonly import("../core/log-panel.js").LogEntry[]}} IssueReportContext */

const toggleKeys = [
    "enableJavDbApp", "enableClog", "autoPage", "enableVerticalModel", "enableTitleSelectFilter", "coverContextMenu",
    "translateTitle", "enablePreviewVideo", "enableLoadPreviewVideo", "enableLoadReview",
    "enableLoadScreenShot", "enableLoadOtherSite", "enableLoadActressInfo", "enableMagnetsFilter",
    "needClosePage", "enable115Offline", "enable115OfflineVerify", "enable123Offline", "enableMediaLibrary",
];
const numberKeys = [
    "clogMsgCount", "httpTimeout", "httpRetryCount", "circuitBreakerThreshold", "circuitBreakerCooldown",
    "containerColumns", "containerWidth", "reviewCount",
];
const countKeys = ["filterTitleKeywords", "reviewKeywords", "customMagnetSources", "magnetTagRules", "magnetFilterRules", "screenshotProviders"];
const sites = ["javdb", "javbus", "123pan", "javtrailers", "subtitlecat"];
const routes = ["list", "detail", "owned-detail"];

/** @param {string} value @param {number} [limit] */
function shortText(value, limit = 500) {
    const text = sanitizeDiagnosticText(value.slice(0, 4096));
    return text.length > limit || value.length > 4096 ? text.slice(0, limit) + "…" : text;
}

/** @param {unknown} value */
function listCount(value) {
    if (typeof value === "string") {
        try { value = JSON.parse(value); }
        catch { return undefined; }
    }
    return Array.isArray(value) ? value.length : undefined;
}

/** @param {NonNullable<IssueReportContext["settings"]>} settings @param {ReadonlySet<string>} knownIds @param {IssueReportContext["keywordCounts"]} counts */
function safeSettings(settings, knownIds, counts) {
    /** @type {Record<string, unknown>} */
    const result = {};
    for (const key of toggleKeys) {
        const value = settings[key];
        if (typeof value === "boolean" || value === "yes" || value === "no") result[key] = value;
    }
    for (const key of numberKeys) {
        const value = settings[key];
        if (typeof value === "number" && Number.isFinite(value)) result[key] = value;
        else if (typeof value === "string" && /^\d{1,9}$/.test(value)) result[key] = Number(value);
    }
    for (const [key, values] of Object.entries({
        themeMode: ["light", "dark", "auto"], mobileMode: ["auto", "on", "off"], detailCoverRatio: ["auto", "balanced", "wide-cover", "wide-info"],
    })) {
        const value = settings[key];
        if (typeof value === "string" && values.includes(value)) result[key] = value;
    }
    if (Object.hasOwn(settings, "defaultQuickFilterTab")) result.defaultQuickFilterTab = normalizeQuickFilterKey(settings.defaultQuickFilterTab);
    result.disabledPlugins = bounded(migrateDisabledPlugins(parseDisabledPlugins(settings.disabledPlugins)).filter(id => knownIds.has(id)).slice(0, 100), 1800);
    for (const key of countKeys) {
        const count = listCount(settings[key]);
        if (count !== undefined) result[key + "Count"] = count;
    }
    if (counts) {
        result.filterTitleKeywordsCount = counts.filterTitleKeywords;
        result.reviewKeywordsCount = counts.reviewKeywords;
    }
    return result;
}

/** @param {Record<string, unknown>} value @param {readonly string[]} keys */
function safeFields(value, keys) {
    /** @type {Record<string, string | number | boolean>} */
    const fields = {};
    for (const key of keys) {
        const item = value[key];
        if (typeof item === "string") fields[key] = shortText(item, ["message", "error", "userAgent"].includes(key) ? 500 : 80);
        else if (typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item))) fields[key] = item;
    }
    return fields;
}

const encoder = new TextEncoder();

/** Keep the newest items within a section budget, including JSON indentation.
 * @template T @param {readonly T[]} items @param {number} budget */
function bounded(items, budget) {
    let first = items.length;
    while (first > 0) {
        const json = JSON.stringify(items[first - 1], null, 2);
        budget -= encoder.encode(json.replace(/^/gm, "    ")).length + 2;
        if (budget < 0) break;
        first--;
    }
    return items.slice(first);
}

/** @param {string} value */
function hostname(value) {
    if (value.length > 2048) return "";
    try {
        const url = new URL(value.includes("://") ? value : "https://" + value.replace(/^\/\//, ""));
        return /^[a-z0-9.:[\]-]{1,253}$/i.test(url.hostname) ? url.hostname : "";
    } catch { return ""; }
}

/** @param {Record<string, unknown>} records @param {readonly string[]} fields */
function networkRecords(records, fields) {
    const entries = Object.entries(records).slice(-50).flatMap(([key, value]) => {
        const host = hostname(key);
        if (!host || !value || typeof value !== "object") return [];
        const group = /^[a-z0-9.-]+(#account-(?:read|mutation))$/i.exec(key)?.[1] ?? "";
        return [[host + group, safeFields(/** @type {Record<string, unknown>} */ (value), fields)]];
    });
    return Object.fromEntries(bounded(entries, 3200));
}

/** @param {string} id @param {Record<string, unknown>} health */
function providerFields(id, health) {
    if (id !== "javdb-app" && !id.startsWith("javdb.movie.")) return safeFields(health, ["ok", "count", "error", "updatedAt"]);
    /** @type {Record<string, unknown>} */
    const fields = {};
    for (const key of ["consecutiveFailures", "cooldownUntil", "updatedAt"]) {
        if (Number.isSafeInteger(health[key])) fields[key] = health[key];
    }
    const sources = ["app", "web", "none"];
    for (const [key, values] of Object.entries({
        deviceState: ["ready", "expired", "failed", "unknown"],
        protocolState: ["ok", "error", "device-expired", "upgrade-required", "protocol-rejected", "rate-limited",
            "auth-required", "resource-missing", "malformed", ...JHS_ERROR_CODES],
        activeSource: sources, preferredSource: sources, lastFallback: sources, lastCode: [...JHS_ERROR_CODES, "ERROR"],
    })) {
        const value = health[key];
        if (typeof value === "string" && values.includes(value)) fields[key] = value;
    }
    if (typeof health.profile === "string" && /^android-\d{4,8}$/.test(health.profile)) fields.profile = health.profile;
    return fields;
}

/** @param {import("./diagnostics-service.js").DiagnosticsService} diagnostics @param {IssueReportContext} context */
export function buildIssueReport(diagnostics, context) {
    const { settings = {}, logs = [], keywordCounts } = context;
    const version = context.version && /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:[-+][a-z\d.-]{1,48})?$/i.test(context.version) ? context.version : "unknown";
    const site = sites.find(id => id === context.site) ?? "unknown";
    const route = routes.find(id => id === context.route) ?? "other";
    const activeFeatures = bounded([...diagnostics.activeFeatures].slice(-100).map(id => shortText(id, 80)), 1800);
    const activeContributions = bounded([...diagnostics.activeContributions].slice(-100).map(id => shortText(id, 80)), 2400);
    const knownIds = new Set([...diagnostics.featureDescriptors, ...diagnostics.contributionDescriptors].map(({ id }) => id));
    const providers = [...diagnostics.providerHealth].slice(-50).map(([id, health]) =>
        [shortText(id, 80), providerFields(id, /** @type {Record<string, unknown>} */ (health))]);
    const network = diagnostics.getNetworkDiagnostics();
    const errors = bounded(diagnostics.errors.slice(-30).map(entry => {
        const fields = safeFields(entry, ["timestamp", "name", "source", "featureId", "contributionId", "code", "status", "retryable", "message"]);
        if (entry.source === "javdb-app") delete fields.message;
        const details = entry.details;
        if (!details || typeof details !== "object") return fields;
        const safeDetails = safeFields(details, ["status", "transport", "responseClass", "remainingSeconds", "contentLength"]);
        if (typeof details.domain === "string") {
            const host = hostname(details.domain);
            if (host) safeDetails.domain = host;
        }
        return Object.keys(safeDetails).length ? { ...fields, details: safeDetails } : fields;
    }), 6500);
    const warningLogs = logs.filter(({ type }) => type === "warn" || type === "error");
    const recentLogs = bounded(warningLogs.slice(-30).map(entry => ({
        timestamp: entry.timestamp.toISOString(), level: entry.type, message: shortText(entry.diagnosticMessage ?? entry.message),
    })), 6500);
    const report = {
        version, site, route, mobile: context.mobile,
        last115Verification: recent115Verification(),
        last115Ed2k: recent115Verification("ed2k"),
        last115Magnet: recent115Verification("magnet"),
        browser: safeFields(diagnostics.browserMetadata ?? {}, ["userAgent", "platform"]),
        settings: safeSettings(settings, knownIds, keywordCounts),
        activeFeatures, activeContributions,
        providerHealth: Object.fromEntries(bounded(providers, 2400)),
        cacheHits: diagnostics.cacheStats.hits, cacheMisses: diagnostics.cacheStats.misses,
        network: {
            circuitBreakers: networkRecords(network.circuitBreakers, ["state", "failCount", "openTime", "cooldownMs", "threshold", "probing", "connectionFailuresOnly", "lastError"]),
            domainStats: networkRecords(network.domainStats, ["count", "errors", "lastUsed", "lastError"]),
        },
        errors, logs: recentLogs,
        omitted: { errors: diagnostics.errors.length - errors.length, logs: warningLogs.length - recentLogs.length },
    };
    return { report, markdown: formatIssueReportMarkdown(report) };
}

/** @param {{version: string, site: string, route: string, errors: readonly unknown[], logs: readonly unknown[]}} report */
function formatIssueReportMarkdown(report) {
    const fence = "```";
    return [
        "<details>", "<summary>JHS 诊断报告 · " + report.version + " · " + report.site + "/" + report.route + "</summary>", "",
        "记录 " + report.errors.length + " 条诊断错误和 " + report.logs.length + " 条警告／错误日志。", "",
        fence + "json", JSON.stringify(report, null, 2), fence, "", "</details>",
    ].join("\n");
}
