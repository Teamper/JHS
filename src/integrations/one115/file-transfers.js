// @ts-check
import { SUBTITLE_MAX_BYTES, subtitleFilename } from "../../core/subtitle-asset.js";

const policy115 = { trustClass: "builtin-public", hosts: ["115.com"] };

// OSS error XML can include signing material. Only expose known error identifiers.
/** @param {{responseText?: string, data?: unknown}} response */
function ossErrorReason(response) {
    const xml = response.responseText || (typeof response.data === "string" ? response.data : "");
    const code = /<Code>(AccessDenied|SignatureDoesNotMatch|InvalidAccessKeyId|InvalidPolicyDocument|RequestTimeTooSkewed|ExpiredToken|InvalidToken|EntityTooLarge|EntityTooSmall|MalformedPOSTRequest)<\/Code>/.exec(xml)?.[1];
    const ec = /<EC>(\d{4}-\d{8})<\/EC>/.exec(xml)?.[1];
    return [code, ec].filter(Boolean).join(" ");
}

/** @param {unknown} value */
function payload(value) { return typeof value === "string" ? JSON.parse(value) : value; }

/** @param {string} folderId */
function assertFolder(folderId) { if (!/^\d+$/.test(folderId)) throw new TypeError("115 目标目录无效"); }

/** @param {unknown} input */
export function assert115UploadTarget(input) {
    const url = new URL(String(input || ""));
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash || url.pathname !== "/" || !/^[a-z0-9-]+\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(url.hostname)) throw new TypeError("115 返回的上传目标未获授权");
    return url.href;
}

/** @param {any} http @param {string} folderId @param {{scope?: any, offset?: number, limit?: number, verify?: boolean, order?: "newest", verifyFileId?: string}} [options] */
export async function list115Directory(http, folderId, options = {}) {
    assertFolder(folderId);
    const offset = Math.max(0, Math.trunc(options.offset || 0)), limit = Math.max(1, Math.min(100, Math.trunc(options.limit || 100)));
    const url = new URL("https://webapi.115.com/files");
    for (const [key, value] of Object.entries({ cid: folderId, offset, limit, show_dir: 1, format: "json" })) url.searchParams.set(key, String(value));
    if (options.order === "newest") {
        url.searchParams.set("o", "user_ptime");
        url.searchParams.set("asc", "0");
    }
    const response = await http.request({ providerId: "one115", capability: "file.list", url: url.href, responseType: "json", urlPolicy: policy115 }, options.scope);
    const data = payload(response.data);
    if (!data || data.state === false || data.state === 0 || !Array.isArray(data.data) || data.data.length > limit) throw new TypeError("115 目录读取失败");
    if (options.verify && (data.state !== true && data.state !== 1 || data.offset != null && Number(data.offset) !== offset
        || data.cid != null && String(data.cid) !== folderId)) throw new TypeError("115 目录证据不一致");
    const items = data.data.map((/** @type {any} */ item) => {
        const fid = item.fid ?? (options.verifyFileId ? item.file_id : undefined);
        const parent = item.pid ?? item.parent_id ?? (fid ? item.cid : "");
        const size = item.s ?? item.size ?? item.file_size;
        const target = !options.verifyFileId || String(fid) === options.verifyFileId;
        if (options.verify && target && fid && (!/^\d+$/.test(String(size)) || typeof (item.n ?? item.file_name) !== "string"
            || typeof fid !== "string" && !Number.isSafeInteger(fid))) throw new TypeError("115 文件证据不完整");
        return {
            ...(!fid && { directoryId: String(item.cid ?? item.category_id ?? "") }),
            fileId: String(fid || ""), folderId: options.verify ? String(parent ?? "") : String(item.pid || folderId),
            name: String(item.n || item.file_name || ""), size: Number(size ?? 0),
            sha1: String(item.sha || item.sha1 || "").toLowerCase(), isFolder: !fid,
            ...(options.verify && {
                isVideo: Boolean(Number(item.iv) || item.is_video || item.video_type),
                conflictingParent: Boolean(item.conflictingParent || item.pid != null && String(item.pid) !== folderId
                    || item.parent_id != null && String(item.parent_id) !== folderId
                    || fid && item.cid != null && String(item.cid) !== folderId),
            }),
        };
    });
    const nextOffset = offset + items.length, total = Number(data.count);
    if (!/^[0-9]+$/.test(String(data.count)) || !Number.isSafeInteger(total) || total < nextOffset || nextOffset < total && !items.length) throw new TypeError("115 目录分页信息无效");
    const directory = Array.isArray(data.path) ? data.path.at(-1) : null;
    const directoryName = directory?.name ?? directory?.n ?? directory?.file_name ?? directory?.category_name;
    const pathId = directory?.cid ?? directory?.file_id ?? directory?.category_id;
    return { items, nextOffset, hasMore: nextOffset < total, total,
        ...(options.verify && (typeof pathId === "string" || Number.isSafeInteger(pathId)) && String(pathId) === folderId
            && typeof directoryName === "string" && { directoryName }),
        ...(options.verify && directory && { directoryId: String(pathId ?? data.cid ?? ""), parentId: String(directory.pid ?? directory.parent_id ?? "") }),
    };
}

/** @param {any} http @param {string} url @param {Record<string, string>} fields @param {any} cleanupGuard */
export async function post115Cleanup(http, url, fields, cleanupGuard) {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
    const response = await http.request({
        providerId: "one115", capability: "offline.cleanup", url, method: "POST", body, responseType: "json", retryCount: 0, cleanupGuard,
        requestOptions: { redirect: "error" }, urlPolicy: { ...policy115, expectedOrigin: new URL(url).origin },
    }, cleanupGuard.scope);
    const result = payload(response.data);
    if (result?.state !== true && result?.state !== 1) throw new TypeError("115 未确认清理结果");
    return true;
}

/** @param {any} http @param {(options: any) => Promise<{accountId: string}>} identity @param {{folderId: string, filename: string, bytes: ArrayBuffer, accountId: string}} file @param {{scope?: any, onMutationDispatch?: () => void}} [options] */
export async function upload115Subtitle(http, identity, file, options = {}) {
    return upload115SmallFile(http, identity, { ...file, purpose: "subtitle" }, options);
}

const imagePolicy = { extensions: ["jpg", "jpeg", "png", "webp"], maxBytes: 10 * 1024 * 1024 };
const uploadPolicies = {
    subtitle: { extensions: ["srt", "ass", "ssa", "vtt"], maxBytes: SUBTITLE_MAX_BYTES },
    backup: { extensions: ["json"], maxBytes: 10 * 1024 * 1024 },
    "movie-nfo": { extensions: ["nfo"], maxBytes: 2 * 1024 * 1024 },
    "movie-poster": imagePolicy,
    "movie-fanart": imagePolicy,
};

/** @param {any} http @param {(options: any) => Promise<{accountId: string}>} identity @param {import("../../contracts/cloud-files.js").SmallFileUpload} file @param {{scope?: any, onMutationDispatch?: () => void, beforeDispatch?: () => Promise<void>}} [options] */
export async function upload115SmallFile(http, identity, file, options = {}) {
    const { purpose, filename, bytes, folderId, accountId } = file;
    assertFolder(folderId);
    const policy = typeof purpose === "string" && Object.hasOwn(uploadPolicies, purpose) && uploadPolicies[purpose];
    const ext = typeof filename === "string" && filename.includes(".") ? filename.split(".").pop()?.toLowerCase() || "" : "";
    if (!policy || !policy.extensions.includes(ext) || !(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > policy.maxBytes
        || (purpose === "subtitle" ? subtitleFilename(filename, ext) !== filename
            : filename.length > 200 || /^[.\s]|[.\s]$|\.\.|[\\/:*?"<>|\p{Cc}]/u.test(filename))) {
        throw new TypeError(purpose === "subtitle" ? "115 字幕上传文件无效" : "115 小文件上传文件无效");
    }
    const checkAccount = async (force = false) => { if (!accountId || (await identity({ ...options, force })).accountId !== accountId) throw new TypeError("115 账号已切换，请重新确认目录"); };
    await checkAccount();
    const init = await http.request({ providerId: "one115", capability: "file.upload", method: "POST", url: "https://uplb.115.com/3.0/sampleinitupload.php", body: new URLSearchParams({ filename: filename, filesize: String(bytes.byteLength), target: `U_1_${folderId}` }).toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, responseType: "json", retryCount: 0, urlPolicy: policy115 }, options.scope);
    const data = payload(init.data);
    if (!data || data.state === false || data.state === 0) throw new TypeError("115 上传初始化失败");
    const target = assert115UploadTarget(data.host);
    for (const key of ["object", "policy", "accessid", "callback", "signature"]) if (typeof data[key] !== "string" || !data[key].trim()) throw new TypeError("115 上传凭据不完整");
    if (data.object.includes("${") || /[\r\n]/.test(data.object)) throw new TypeError("115 上传对象无效");
    await checkAccount(true);
    options.scope?.assertActive();
    const body = new FormData();
    const fields = { key: data.object, policy: data.policy, OSSAccessKeyId: data.accessid, callback: data.callback, signature: data.signature };
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
    body.append("file", new Blob([bytes], { type: "application/octet-stream" }), filename);
    // Serialize once so the userscript bridge cannot re-encode the signed fields or file.
    const multipart = new Response(body);
    const upload = { body: await multipart.arrayBuffer(), headers: { "Content-Type": multipart.headers.get("content-type") } };
    await options.beforeDispatch?.();
    options.scope?.assertActive();
    const response = await http.request({ providerId: "one115", capability: "file.upload", method: "POST", url: target, ...upload,
        responseType: "text", httpErrorReason: ossErrorReason, timeout: 120000, retryCount: 0, onDispatch: options.onMutationDispatch,
        requestOptions: { anonymous: true, fetch: true, redirect: "error" }, urlPolicy: { trustClass: "builtin-public", hosts: ["aliyuncs.com"], expectedOrigin: new URL(target).origin, expectedUrl: target },
    }, options.scope);
    if (response.finalUrl && new URL(response.finalUrl).href !== target) throw new TypeError("115 上传响应离开已确认目标");
    const result = payload(response.data);
    if (result?.state !== true && result?.state !== 1) throw new TypeError("115 上传结果尚未确认");
    return { success: true, fileId: String(result.file_id || result.fid || result.data?.file_id || result.data?.fid || "") };
}
