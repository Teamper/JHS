// @ts-check
import { mediaNameCodeTokens, movieCodeKey, movieCodeTokens } from "./movie-code-evidence.js";

export const MEDIA_CONNECTIONS_KEY = "jhs_media_connections_v1";

export const MEDIA_BRANDS = {
    emby: { name: "Emby" },
    jellyfin: { name: "Jellyfin" },
};

/** @typedef {keyof typeof MEDIA_BRANDS} MediaServerType */
/** @typedef {{serverId: string, serverName: string, serverType: MediaServerType, itemId: string, name: string, path: string, versionNames?: string[], url: string}} MediaLibraryHit */

const MEDIA_STATUS_TEXT = {
    present: "已入库",
    absent: "未入库",
    loading: "查询中",
    error: "查询失败",
    unknown: "待查询",
};

/** @typedef {keyof typeof MEDIA_STATUS_TEXT} MediaBadgeStatus */
/** @typedef {{id?: string, name: string, type?: MediaServerType, status: MediaBadgeStatus, hits?: MediaLibraryHit[], error?: string}} MediaBadgeServer */
/** @typedef {{status: Exclude<MediaBadgeStatus, "error">, servers: MediaBadgeServer[], hits: MediaLibraryHit[]}} MediaLibraryResult */

/** @param {Document} document @param {unknown} type */
export function createMediaBrandIcon(document, type) {
    if (type !== "emby" && type !== "jellyfin") return null;

    const namespace = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(namespace, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.setAttribute("class", "jhs-media-brand-icon");
    svg.setAttribute("data-media-brand", type);

    const paths = type === "emby" ? [
        ["M10.6 2.6a2 2 0 0 1 2.8 0l8 8a2 2 0 0 1 0 2.8l-8 8a2 2 0 0 1-2.8 0l-8-8a2 2 0 0 1 0-2.8zM9 7.5v9l7.5-4.5z", "--jhs-media-emby-icon"],
    ] : [
        ["M12 2C9.5 2 2 15.5 2 18.5 2 21 6 22 12 22s10-1 10-3.5C22 15.5 14.5 2 12 2zM12 7c1 0 6.4 9.1 6.4 10.8 0 .9-2.8 1.4-6.4 1.4s-6.4-.5-6.4-1.4C5.6 16.1 11 7 12 7z", "--jhs-media-jellyfin-icon-start"],
        ["M12 10c.7 0 4.3 6 4.3 7.1 0 .6-2.1 1-4.3 1s-4.3-.4-4.3-1c0-1.1 3.6-7.1 4.3-7.1z", "--jhs-media-jellyfin-icon-end"],
    ];
    for (const [data, color] of paths) {
        const path = document.createElementNS(namespace, "path");
        path.setAttribute("d", data);
        path.setAttribute("fill-rule", "evenodd");
        path.setAttribute("fill", `var(${color}, currentColor)`);
        svg.append(path);
    }
    return svg;
}

/**
 * @param {Partial<MediaLibraryResult> | null | undefined} result
 * @param {{id: string, name: string, type: MediaServerType, enabled: boolean}[]} [connections]
 */
export function buildMediaBadgeEntries(result, connections = []) {
    /** @type {MediaBadgeStatus} */
    const fallbackStatus = result?.status === "loading" ? "loading" : "unknown";
    /** @type {MediaBadgeServer[]} */
    const servers = result?.servers?.length ? result.servers : connections.filter(item => item.enabled).map(({ id, name, type }) => ({ id, name, type, status: fallbackStatus }));
    const brandCounts = { emby: 0, jellyfin: 0 };
    for (const { type } of servers) if (type) brandCounts[type]++;

    return servers.map(({ id, name, type, status, hits, error }) => {
        const serverHits = hits ?? (id ? result?.hits?.filter(hit => hit.serverId === id) : undefined) ?? [];
        return {
            type,
            status,
            prefix: type && brandCounts[type] === 1 ? MEDIA_BRANDS[type].name : name,
            statusText: MEDIA_STATUS_TEXT[status],
            hitCount: serverHits.length,
            hits: serverHits,
            error: error ?? "",
            serverName: name,
        };
    });
}

/** Local validation errors carry a field without including connection secrets. */
export class MediaConnectionValidationError extends TypeError {
    /** @param {string} field @param {string} message */
    constructor(field, message) {
        super(message);
        this.field = field;
    }
}

/** @param {any} value */
export function normalizeMediaConnection(value) {
    const type = value?.type;
    if (type !== "emby" && type !== "jellyfin") throw new MediaConnectionValidationError("type", "请选择 Emby 或 Jellyfin");
    const name = String(value.name || "").trim();
    if (!name) throw new MediaConnectionValidationError("name", "请填写服务器名称");
    if (name.length > 100) throw new MediaConnectionValidationError("name", "服务器名称不能超过 100 个字符");
    const address = String(value.address || "").trim();
    if (!address) throw new MediaConnectionValidationError("address", "请填写服务器地址");
    if (/\\|%(?:2f|5c|2e)/i.test(address)) throw new MediaConnectionValidationError("address", "服务器路径不能包含反斜杠或编码的路径分隔符");
    const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(address);
    const hasHostPort = /^[^/?#]+:\d+(?:[/?#]|$)/.test(address);
    let url;
    try { url = new URL(!hasScheme || hasHostPort ? `http://${address}` : address); }
    catch { throw new MediaConnectionValidationError("address", "服务器地址格式无效，请检查 IP、主机名和端口"); }
    if (!["http:", "https:"].includes(url.protocol)) throw new MediaConnectionValidationError("address", "服务器地址仅支持 HTTP/HTTPS");
    if (url.username || url.password) throw new MediaConnectionValidationError("address", "服务器地址不能包含用户名或密码，请单独填写 API Key");
    if (url.search || url.hash) throw new MediaConnectionValidationError("address", "服务器地址不能包含查询参数或片段，请只填写地址和代理子路径");
    if (/%(?:2f|5c|2e)/i.test(url.pathname)) throw new MediaConnectionValidationError("address", "服务器路径不能包含编码的路径分隔符");
    url.pathname = url.pathname.replace(/\/+$/, "") + "/";
    const id = String(value.id || ""), apiKey = String(value.apiKey || "").trim(), userId = String(value.userId || "").trim();
    if (!/^[\w-]{1,80}$/.test(id)) throw new MediaConnectionValidationError("id", "服务器配置标识无效，请重新添加服务器");
    if (!apiKey) throw new MediaConnectionValidationError("apiKey", "请填写 API Key");
    if (apiKey.length > 4096) throw new MediaConnectionValidationError("apiKey", "API Key 不能超过 4096 个字符");
    if (/["\\\x00-\x20\x7f]/.test(apiKey)) throw new MediaConnectionValidationError("apiKey", "API Key 格式无效，请检查空格、换行、引号或反斜杠");
    if (userId && !/^[\w-]{1,80}$/.test(userId)) throw new MediaConnectionValidationError("userId", "用户 ID 仅支持字母、数字、下划线和连字符，最多 80 个字符");
    return { id, name, type, address: url.href, apiKey, userId, enabled: value.enabled === true };
}

/** Bounded messages exclude upstream bodies, URLs and credential values. @param {any} error */
export function mediaConnectionErrorLabel(error) {
    if (error instanceof MediaConnectionValidationError) return error.message;
    const status = Number(error?.details?.status);
    /** @type {Record<number, string>} */
    const httpLabels = {
        401: "认证失败（HTTP 401），请检查 API Key 是否正确或已失效",
        403: "服务器拒绝访问（HTTP 403），请检查 API Key 和用户范围权限",
        404: "接口不存在（HTTP 404），请检查服务器类型、地址和代理子路径",
        429: "服务器请求过于频繁（HTTP 429），请稍后重试",
    };
    if (httpLabels[status]) return httpLabels[status];
    if (Number.isInteger(status) && status >= 500 && status <= 599) return `服务器响应异常（HTTP ${status}），请稍后重试`;
    if (Number.isInteger(status) && status >= 400 && status <= 499) return `服务器拒绝请求（HTTP ${status}），请检查连接配置`;
    if (error?.code === "INVALID_RESPONSE" || error?.code === "PARSE_ERROR") {
        return error?.details?.stage === "catalog" ? "媒体目录响应格式无效，请检查服务器类型、用户范围和代理配置" : "服务器身份响应格式无效，请检查服务器类型、地址和代理配置";
    }
    /** @type {Record<string, string>} */
    const labels = {
        AUTH_REQUIRED: "认证失败，请检查 API Key 和用户范围权限",
        NOT_FOUND: httpLabels[404],
        RATE_LIMITED: httpLabels[429],
        TIMEOUT: "连接超时，请检查服务器地址、端口和网络",
        NETWORK_ERROR: "网络请求失败，请检查地址、端口、网络及用户脚本的跨域访问授权",
        INVALID_URL: "请求地址校验失败，请检查服务器地址及重定向配置",
        ABORTED: "连接测试已取消",
        CIRCUIT_OPEN: "连续请求失败，连接已暂时暂停，请稍后重试",
        RESPONSE_TOO_LARGE: "服务器响应超过允许大小，请缩小用户范围后重试",
        CF_BLOCKED: "服务器返回了访问验证页面，请检查代理和访问规则",
        UNSUPPORTED: "当前环境不支持此连接请求，请检查用户脚本管理器与脚本权限",
    };
    if (error?.name === "AbortError") return labels.ABORTED;
    return Object.hasOwn(labels, error?.code) ? labels[error.code] : "媒体库请求发生未知错误，请重试";
}

/** @param {unknown} value */
function mediaPathParts(value) {
    if (typeof value !== "string") return [];
    let path = value;
    if (/^https?:\/\//i.test(path)) {
        try { path = new URL(path).pathname; } catch { return []; }
        try { path = decodeURIComponent(path); } catch { /* Retain literal filename evidence. */ }
    }
    return path.split(/[\\/]+/).filter(Boolean);
}

/** Catalog database IDs have their own namespaces. Only explicit movie-code fields participate. @param {any} values */
function mediaIdentifierValues(values) {
    /** @type {string[]} */ const result = [];
    for (const [name, value] of Object.entries(values || {})) {
        if (typeof value !== "string" || /^(?:imdb|tmdb|tvdb|anidb|musicbrainz|tvmaze)$/i.test(name)) continue;
        const key = name.replace(/[\s_-]/g, "").toLowerCase();
        const text = value.normalize("NFKC").replace(/[‐‑‒–—―﹘﹣－]/g, "-").trim().toUpperCase();
        if (["code", "moviecode", "avcode", "carnum"].includes(key)) result.push(text);
        else if (["fc2", "fc2ppv"].includes(key) && /^\d+$/.test(text)) result.push(`FC2-${text}`);
        else if (/^(?:FC2[\s_-]*(?:PPV[\s_-]*)?\d+|(?:[A-Z]{2,10}|\d{1,3}[A-Z]{2,8})[\s_-]+\d{2,}|\d{6}[\s_-]+\d{2,})$/.test(text)) result.push(text);
    }
    return result;
}

/** @param {any} item @returns {string[][]} */
export function mediaItemPaths(item) {
    return [item.Path, ...(item.MediaSources || []).map((/** @type {any} */ source) => source.Path)].map(mediaPathParts);
}

/** Titles and filenames establish identity before explicit code metadata and the nearest movie folder. @param {any} item @param {string[][]} [paths] @returns {string | null} */
export function mediaItemCode(item, paths = mediaItemPaths(item)) {
    const primary = [item.Name, item.OriginalTitle, ...paths.map(parts => parts.at(-1))].filter(value => typeof value === "string");
    let codes = primary.flatMap(mediaNameCodeTokens);
    if (!codes.length) codes = movieCodeTokens(mediaIdentifierValues(item.ProviderIds).join(" "));
    if (!codes.length) {
        for (const parts of paths) {
            for (let i = parts.length - 2; i >= 0; i--) {
                const folder = mediaNameCodeTokens(parts[i]);
                if (folder.length) { codes.push(...folder); break; }
            }
        }
    }
    if (!codes.length || codes.some(code => code !== codes[0])) return null;
    return codes[0];
}

/** @param {any} item @param {string} carNum */
export function matchesMediaItem(item, carNum) { return typeof carNum === "string" && mediaItemCode(item) === movieCodeKey(carNum); }

/** Preserve the reverse-proxy prefix, adding Emby's API suffix only once. @param {any} connection @param {string} endpoint */
export function mediaApiUrl(connection, endpoint) {
    const base = new URL(connection.address);
    if (connection.type === "emby" && !/(?:^|\/)(?:emby|mediabrowser)\/$/i.test(base.pathname)) base.pathname += "emby/";
    return new URL(endpoint, base);
}

/** Links contain identifiers only. @param {any} connection @param {string} itemId @param {string} serverId */
export function mediaItemLink(connection, itemId, serverId) {
    const base = new URL(connection.address);
    if (connection.type === "emby") base.pathname = base.pathname.replace(/(?:emby|mediabrowser)\/$/i, "");
    const url = new URL(connection.type === "jellyfin" ? "web/" : "web/index.html", base);
    const query = new URLSearchParams({ id: itemId, serverId });
    url.hash = `${connection.type === "jellyfin" ? "/" : "!/"}details?${query}`;
    if (connection.type === "emby") url.hash = `!/item?${query}`;
    return url.href;
}
