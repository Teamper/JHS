// @ts-check

import { JhsError } from "../../core/jhs-error.js";

/** @param {typeof GM_info | undefined} info */
function supportsManualRedirects(info) {
    if (info?.scriptHandler !== "Tampermonkey") return false;
    const parts = info.version?.match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
    if (!parts) return false;
    const [, major, minor, patch] = parts.map(Number);
    return major > 5 || major === 5 && (minor > 3 || minor === 3 && patch >= 2);
}

export class UserscriptHttpAdapter {
    /** @param {typeof GM_xmlhttpRequest | undefined} requestImplementation @param {typeof fetch | null} [fetchImplementation] @param {typeof GM_info} [gmInfo] */
    constructor(requestImplementation, fetchImplementation = globalThis.fetch?.bind(globalThis) ?? null, gmInfo = typeof GM_info === "undefined" ? undefined : GM_info) {
        this.gmInfo = gmInfo;
        if (typeof requestImplementation !== "function") throw new TypeError("GM_xmlhttpRequest is required");
        this.requestImplementation = requestImplementation, this.fetchImplementation = fetchImplementation;
    }

    /** @param {{url: string, method?: string, headers?: Record<string, string>, body?: unknown, responseType?: string, manualRedirects?: boolean, assertRedirectAllowed?: (url: string) => string, onprogress?: (event: any) => void, maxResponseBytes?: number, timeout?: number, nativeTimeout?: number, signal?: AbortSignal, requestOptions?: Record<string, unknown>, transport?: string, nativeFallback?: boolean, onDispatch?: () => void, beforeSend?: () => Promise<any>}} options */
    request(options) {
        if (options.transport === "native-fetch" && options.nativeFallback === false && (!this.fetchImplementation || options.onDispatch)) return Promise.reject(new JhsError("UNSUPPORTED", "当前环境无法安全使用网页会话请求", { source: "UserscriptHttpAdapter" }));
        if ("native-fetch" === options.transport && !options.onDispatch && this.fetchImplementation) return this.requestWithNativeFetch(options).catch((error => {
            if (options.nativeFallback === false || error instanceof JhsError && ["ABORTED", "BUDGET_EXCEEDED", "UNSUPPORTED"].includes(error.code)) throw error;
            return this.requestWithUserscript(options).then((response) => ({
                ...response, nativeFallbackCode: error instanceof JhsError ? error.code : "UNKNOWN",
            }));
        }));
        if (options.manualRedirects === true && options.transport !== "native-fetch" && supportsManualRedirects(this.gmInfo)
            && !options.maxResponseBytes && !options.onprogress && !options.requestOptions?.onprogress
            && !Object.hasOwn(options.requestOptions ?? {}, "redirect") && /^(GET|HEAD)$/i.test(options.method ?? "GET")) {
            return this.followRedirects(options);
        }
        return this.requestWithUserscript(options);
    }

    /** @param {Parameters<UserscriptHttpAdapter["requestWithUserscript"]>[0]} options */
    async followRedirects(options) {
        const deadline = options.timeout && options.timeout > 0 ? Date.now() + options.timeout : Infinity;
        let url = options.url, headers = options.headers;
        const requestOptions = /** @type {Record<string, unknown>} */ ({ ...options.requestOptions, redirect: "manual" });
        for (let hop = 0; ; hop++) {
            const remaining = deadline - Date.now();
            if (remaining <= 0) throw new JhsError("TIMEOUT", "网络请求超时", { retryable: true });
            const response = await this.requestWithUserscript({
                ...options, url, headers, requestOptions, timeout: Number.isFinite(remaining) ? remaining : options.timeout,
                beforeSend: hop ? undefined : options.beforeSend, onDispatch: hop ? undefined : options.onDispatch,
            });
            if (options.signal?.aborted) throw new JhsError("ABORTED", "网络请求已取消");
            if (![301, 302, 303, 307, 308].includes(response.status)) return response;
            const location = /^location:[ \t]*([^\r\n]+)/im.exec(response.responseHeaders)?.[1].trim();
            if (!location || hop >= 5) throw new JhsError("INVALID_RESPONSE", "重定向缺少地址或次数过多");
            let next;
            try {
                if (!options.assertRedirectAllowed) throw new TypeError("缺少重定向策略");
                next = new URL(options.assertRedirectAllowed(new URL(location, url).href));
            } catch (cause) { throw new JhsError("INVALID_URL", "重定向目标未获授权", { cause }); }
            if (next.origin !== new URL(url).origin) {
                headers = Object.fromEntries(Object.entries(headers ?? {}).filter(([key]) => !/^(authorization|cookie|proxy-authorization)$/i.test(key)));
                for (const key of ["cookie", "cookiePartition", "user", "password"]) delete requestOptions[key];
                requestOptions.anonymous = true;
            }
            url = next.href;
        }
    }

    /** @param {{url: string, method?: string, headers?: Record<string, string>, body?: unknown, responseType?: string, nativeTimeout?: number, signal?: AbortSignal, requestOptions?: Record<string, unknown>, beforeSend?: () => Promise<any>}} options */
    async requestWithNativeFetch(options) {
        if (options.signal?.aborted) throw new JhsError("ABORTED", "网络请求已取消", {source:"UserscriptHttpAdapter"});
        const permit = options.beforeSend ? await options.beforeSend() : null;
        if (options.signal?.aborted) throw new JhsError("ABORTED", "网络请求已取消", {source:"UserscriptHttpAdapter"});
        const controller = new AbortController();
        let timedOut = false;
        const timeoutMs = Math.max(0, Number(options.nativeTimeout) || 0);
        const onAbort = () => controller.abort();
        const timeoutId = timeoutMs > 0 ? setTimeout((() => { timedOut = true, controller.abort(); }), timeoutMs) : null;
        options.signal?.addEventListener("abort", onAbort, { once: true });
        try {
            if (typeof permit === "function") permit();
            const response = await /** @type {typeof fetch} */ (this.fetchImplementation)(options.url, {
                method: options.method ?? "GET", headers: options.headers, body: /** @type {BodyInit | null | undefined} */ (options.body), signal: controller.signal,
                credentials: "same-origin",
                redirect: options.requestOptions?.redirect === "error" ? "error" : "follow",
                cache: options.requestOptions?.cache === "no-store" ? "no-store" : "default",
            });
            const responseText = await response.text();
            let data = responseText;
            if ("json" === options.responseType) {
                if (response.ok) {
                    try { data = JSON.parse(responseText); }
                    catch (cause) { throw new JhsError("PARSE_ERROR", "JSON 响应解析失败", { source: "UserscriptHttpAdapter", cause }); }
                } else {
                    try { data = responseText ? JSON.parse(responseText) : responseText; }
                    catch { data = responseText; }
                }
            }
            return {
                status: response.status, data, responseText, finalUrl: response.url || options.url,
                responseHeaders: [ ...response.headers.entries() ].map((entry => entry.join(": "))).join("\r\n"),
                transportUsed: "native-fetch",
            };
        } catch (cause) {
            if (cause instanceof JhsError) throw cause;
            if (options.signal?.aborted) throw new JhsError("ABORTED", "网络请求已取消", { source: "UserscriptHttpAdapter", cause });
            if (timedOut) throw new JhsError("TIMEOUT", "原生网络请求超时", { source: "UserscriptHttpAdapter", cause, retryable: true });
            throw new JhsError("NETWORK_ERROR", "原生网络请求失败", { source: "UserscriptHttpAdapter", cause, retryable: true });
        } finally {
            null !== timeoutId && clearTimeout(timeoutId);
            options.signal?.removeEventListener("abort", onAbort);
        }
    }

    /** @param {{url: string, method?: string, headers?: Record<string, string>, body?: unknown, responseType?: string, manualRedirects?: boolean, assertRedirectAllowed?: (url: string) => string, onprogress?: (event: any) => void, maxResponseBytes?: number, timeout?: number, signal?: AbortSignal, requestOptions?: Record<string, unknown>, onDispatch?: () => void, beforeSend?: () => Promise<any>}} options */
    requestWithUserscript(options) {
        return new Promise((resolve, reject) => {
            let settled = false, abortRequested = false, aborted = false;
            /** @type {{abort?: () => void} | void} */
            let handle;
            /** @type {ReturnType<typeof setTimeout> | null} */
            let timeoutId = null;
            /** @param {(value: any) => void} callback @param {any} value */
            const finish = (callback, value) => {
                if (settled) return false;
                settled = true;
                if (timeoutId !== null) clearTimeout(timeoutId);
                options.signal?.removeEventListener("abort", onAbort);
                callback(value);
                return true;
            };
            const abortRequest = () => {
                abortRequested = true;
                if (!handle || aborted) return;
                aborted = true;
                const progressCallback = options.onprogress ?? options.requestOptions?.onprogress;
                try { handle.abort?.(); } catch { /* The settled result owns cancellation errors. */ }
            };
            const onAbort = () => {
                if (finish(reject, new JhsError("ABORTED", "网络请求已取消", { source: "UserscriptHttpAdapter" }))) abortRequest();
            };
            const onTimeout = () => {
                if (finish(reject, new JhsError("TIMEOUT", "网络请求超时", { source: "UserscriptHttpAdapter", retryable: true }))) abortRequest();
            };
            if (options.signal?.aborted) { onAbort(); return; }
            options.signal?.addEventListener("abort", onAbort, { once: true });
            const dispatch = (/** @type {unknown} */ permit = undefined) => {
                if (settled) return;
                const timeoutMs = Number(options.timeout);
                if (Number.isFinite(timeoutMs) && timeoutMs > 0) timeoutId = setTimeout(onTimeout, timeoutMs);
                // The callback may refuse dispatch. Once GM is invoked even a synchronous
                // error cannot prove that the remote mutation was not accepted.
                try { if (typeof permit === "function") permit(); options.onDispatch?.(); }
                catch (error) { finish(reject, error); return; }
                if (settled) return;
                const progressCallback = options.onprogress ?? options.requestOptions?.onprogress;
                try { handle = this.requestImplementation({
                    ...options.requestOptions,
                    method: options.method ?? "GET", url: options.url, headers: options.headers,
                    data: options.body, responseType: options.responseType, timeout: options.timeout,
                    ...(options.maxResponseBytes || progressCallback ? { onprogress: (/** @type {any} */ progress) => {
                        if (options.maxResponseBytes && (progress.loaded > options.maxResponseBytes || progress.lengthComputable && progress.total > options.maxResponseBytes)) {
                            if (finish(reject, new JhsError("RESPONSE_TOO_LARGE", "响应超过文件大小上限", { source: "UserscriptHttpAdapter" }))) abortRequest();
                        } else if (typeof progressCallback === "function") progressCallback(progress);
                    } } : {}),
                    onload: (/** @type {any} */ response) => finish(resolve, {
                        status: response.status, data: response.response ?? response.responseText,
                        responseText: options.responseType === "arraybuffer" ? "" : response.responseText ?? "", finalUrl: response.finalUrl || options.url,
                        responseHeaders: response.responseHeaders ?? "",
                        transportUsed: "gm",
                    }),
                    onerror: (/** @type {unknown} */ cause) => finish(reject, new JhsError("NETWORK_ERROR", "网络请求失败", { source: "UserscriptHttpAdapter", cause, retryable: true })),
                    ontimeout: onTimeout,
                    onabort: () => finish(reject, new JhsError("ABORTED", "网络请求已取消", { source: "UserscriptHttpAdapter" })),
                }); }
                catch (cause) { finish(reject, new JhsError("NETWORK_ERROR", "网络请求失败", { source: "UserscriptHttpAdapter", cause, retryable: true })); }
                if (abortRequested) abortRequest();
            };
            if (options.beforeSend) Promise.resolve().then(() => options.beforeSend?.()).then(dispatch, error => finish(reject,error));
            else dispatch();
        });
    }
}
