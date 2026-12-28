// @ts-check
import { consumeUntilAbort, waitForSettlement } from "../core/async-settlement.js";

import { JhsError, isTransientBlockError } from "../core/jhs-error.js";
import { sha256Hex, stableJson } from "../core/serialized-data.js";

// Existing digests of "null" and "{}" keep persisted GET cache keys compatible.
const EMPTY_BODY_HASH = "74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b";
const EMPTY_VARY_HASH = "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a";

/** @param {string | URL} input */
export function canonicalizeUrl(input) {
    const url = new URL(input);
    const entries = [...url.searchParams.entries()].sort(([leftKey, leftValue], [rightKey, rightValue]) => leftKey.localeCompare(rightKey) || leftValue.localeCompare(rightValue));
    url.search = "";
    for (const [key, value] of entries) url.searchParams.append(key, value);
    url.hash = "";
    return url.href;
}

/** @param {unknown} body @param {number} [status] */
export function isCloudflareChallenge(body, status = 0) {
    if (typeof body !== "string" || !body) return false;
    const text = body.toLowerCase(), hasTitle = /<title[^>]*>\s*just a moment(?:\.\.\.)?\s*<\/title>/i.test(body);
    const hasForm = /id=["']challenge-form["']/i.test(body), hasChallenge = text.includes("cf-chl-") || text.includes("cf_chl_opt");
    const hasPlatform = text.includes("/cdn-cgi/challenge-platform/") || text.includes("challenge-platform");
    const blockedPage = status === 403 && /<title[^>]*>\s*attention required!\s*\|\s*cloudflare\s*<\/title>/i.test(body);
    return hasTitle || blockedPage || hasForm && (hasChallenge || hasPlatform) || [403, 429, 503].includes(status) && hasChallenge && hasPlatform;
}

/** @param {number} delayMs @param {AbortSignal | undefined} signal */
function waitForRetry(delayMs, signal) {
    if (delayMs <= 0) return Promise.resolve();
    return new Promise((/** @type {(value?: void) => void} */ resolve, reject) => {
        const finish = () => { signal?.removeEventListener("abort", onAbort), resolve(); };
        const timer = setTimeout(finish, delayMs), onAbort = () => {
            clearTimeout(timer), reject(new JhsError("ABORTED", "请求已取消", { source: "HttpService" }));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        Promise.resolve().then(() => signal?.aborted && onAbort());
    });
}

/** @param {Record<string, any>} options */
export async function createRequestKey(options) {
    const method = String(options.method ?? "GET").toUpperCase();
    const varyHeaders = [...new Set((options.varyHeaders ?? []).map((/** @type {unknown} */ header) => String(header).toLowerCase()))].sort();
    let varyHeadersHash = EMPTY_VARY_HASH;
    if (varyHeaders.length) {
        const headers = Object.fromEntries(Object.entries(options.headers ?? {}).map(([key, value]) => [key.toLowerCase(), String(value)]));
        varyHeadersHash = await sha256Hex(stableJson(Object.fromEntries(varyHeaders.map(header => [header, headers[header] ?? ""]))));
    }
    const key = {
        providerId: String(options.providerId), cacheNamespace: String(options.cacheNamespace ?? options.providerId ?? "default"), method, canonicalUrl: canonicalizeUrl(options.url),
        bodyHash: options.body == null ? EMPTY_BODY_HASH : await sha256Hex(stableJson(options.body)), responseType: String(options.responseType ?? "text"),
        cacheScope: String(options.cacheScope ?? "none"), varyHeadersHash,
        sessionScopeId: options.cacheScope === "session" ? String(options.sessionScopeId ?? "") : "",
    };
    if (key.cacheScope === "session" && !key.sessionScopeId) throw new TypeError("sessionScopeId is required for session requests");
    return Object.freeze(key);
}

export class HttpService {
    /** @param {{request: (options: any) => Promise<any>}} port @param {import("./external-url-policy.js").ExternalUrlPolicy} urlPolicy @param {{diagnostics?: import("./diagnostics-service.js").DiagnosticsService, cache?: import("./cache-service.js").CacheService, settings?: {snapshot: () => Readonly<Record<string, unknown>>}}} [options] */
    constructor(port, urlPolicy, options = {}) {
        this.port = port;
        this.urlPolicy = urlPolicy;
        this.diagnostics = options.diagnostics ?? null;
        this.cache = options.cache ?? null;
        this.settings = options.settings ?? null;
        /** @type {Map<string, {promise: Promise<any>, controller: AbortController, consumers: number, refresh: boolean}>} */
        this.inflight = new Map();
        /** @type {Map<string, {state: "closed" | "open" | "half-open", failCount: number, openTime: number, cooldownMs: number, threshold: number, probing: boolean, connectionFailuresOnly: boolean}>} */
        this.circuitBreakers = new Map();
        this.connectionGeneration = 0;
        /** @type {Map<string, {count: number, errors: number, lastUsed: number}>} */
        this.domainStats = new Map();
    }

    /** @param {Record<string, any>} options @param {import("../core/lifecycle-scope.js").LifecycleScope} [scope] */
    async request(options, scope) {
        scope?.assertActive();
        const method = String(options.method ?? "GET").toUpperCase();
        if (this.settings) {
            const settings = this.settings.snapshot();
            options = { ...options,
                timeout: options.timeout ?? Math.max(1000, Math.min(120000, Number(settings.httpTimeout) || 5000)),
                retryCount: options.retryCount ?? (["GET", "HEAD"].includes(method) ? Math.max(1, Math.min(10, Math.trunc(Number(settings.httpRetryCount) || 3))) - 1 : 0),
                circuitThreshold: options.circuitThreshold ?? Number(settings.circuitBreakerThreshold ?? 3),
                circuitCooldownMs: options.circuitCooldownMs ?? Number(settings.circuitBreakerCooldown ?? 60000),
            };
        }
        if (options.transport === "native-fetch" && options.nativeTimeout == null) {
            options = { ...options, nativeTimeout: options.timeout };
        }
        const cacheScope = options.cacheScope ?? "none";
        if (method !== "GET" && cacheScope !== "none") throw new TypeError("Mutation requests cannot use generic cache/dedupe");
        const urlPolicy = /** @type {{trustClass: string, hosts?: string[], expectedOrigin?: string}} */ (options.urlPolicy);
        const initialUrl = this.urlPolicy.assertAllowed(options.url, urlPolicy);
        if (method !== "GET" || cacheScope === "none") return this.executeUnderlying({ ...options, method, url: initialUrl.href, signal: scope?.signal }, urlPolicy);
        const cacheNamespace = String(options.cacheNamespace ?? options.providerId ?? "default");
        const requestKey = await createRequestKey({ ...options, method, url: initialUrl.href, cacheScope, cacheNamespace });
        scope?.assertActive();
        const serializedKey = stableJson(requestKey);
        const cachePolicy = { scope: cacheScope, sessionScopeId: options.sessionScopeId };
        const cacheAccept = (/** @type {any} */ response) => !options.cacheAccept || options.cacheAccept(response);
        if (!options.refreshCache && this.cache) {
            const cached = await this.cache.get(cacheNamespace, serializedKey, cachePolicy);
            scope?.assertActive();
            if (cached.hit && cacheAccept(cached.value)) return cached.value;
        }
        const cacheGeneration = cacheScope === "public" && this.cache ? this.cache.generation(cacheNamespace) : undefined;
        const inflightKey = JSON.stringify([serializedKey, cacheGeneration ?? null]);
        let entry = this.inflight.get(inflightKey);
        // Finish any older response/write before refreshing this exact key. Other
        // consumers keep their request; concurrent refreshers share the new one.
        if (options.refreshCache && entry && !entry.refresh && !entry.controller.signal.aborted) {
            try { await this.consume(entry, scope); } catch { scope?.assertActive(); }
            scope?.assertActive();
            entry = this.inflight.get(inflightKey);
        }
        if (!entry || entry.controller.signal.aborted) {
            const controller = new AbortController();
            entry = { controller, consumers: 0, promise: Promise.resolve(), refresh: options.refreshCache === true };
            entry.promise = this.executeUnderlying({ ...options, method, url: initialUrl.href, signal: controller.signal }, urlPolicy)
                .then(async (response) => {
                    if (this.cache && cacheAccept(response) && (cacheGeneration == null || cacheGeneration === this.cache.generation(cacheNamespace))) {
                        await this.cache.set(cacheNamespace, serializedKey, response, { ...cachePolicy, ttlMs: options.ttlMs ?? 0, negative: options.negative === true, generation: cacheGeneration });
                    }
                    return response;
                })
                .finally(() => {
                    if (this.inflight.get(inflightKey) === entry) this.inflight.delete(inflightKey);
                    this.updateDiagnostics();
                });
            this.inflight.set(inflightKey, entry);
        }
        return this.consume(entry, scope);
    }

    /** @param {Record<string, any>} options @param {{trustClass: string, hosts?: string[], expectedOrigin?: string}} urlPolicy */
    async executeUnderlying(options, urlPolicy) {
        const domain = new URL(options.url).hostname, retryCount = Math.max(0, Math.min(9, Math.trunc(Number(options.retryCount ?? 0) || 0))), acceptableStatuses = new Set((options.acceptableStatuses ?? []).map((/** @type {unknown} */ status) => Number(status)).filter(Number.isFinite));
        // Advisory/detail reads must not prevent a user from authenticating or submitting.
        const circuitKey = ["account-mutation", "account-read"].includes(options.circuitGroup) ? `${domain}#${options.circuitGroup}` : domain;
        const state = this.ensureCircuit(circuitKey, options);
        const connection = this.connectionGeneration;
        let ownsProbe = false;
        let finalError = null;
        for (let attempt = 0; attempt <= retryCount; attempt += 1) {
            if (options.signal?.aborted) { finalError = new JhsError("ABORTED", "请求已取消", { source: options.providerId }); break; }
            const blocked = ownsProbe ? null : this.checkCircuit(circuitKey);
            if (blocked) {
                finalError = new JhsError("CIRCUIT_OPEN", `站点 ${domain} 已熔断，${blocked.remaining}秒后重试`, { source: options.providerId, details: { domain, remainingSeconds: blocked.remaining } });
                break;
            }
            if (state.state === "half-open") state.probing = true, ownsProbe = true;
            try {
                const response = await this.port.request(options.manualRedirects === true ? {
                    ...options, assertRedirectAllowed: (/** @type {string} */ nextUrl) => this.urlPolicy.assertAllowed(nextUrl, urlPolicy).href,
                } : options);
                this.urlPolicy.assertFinalUrl(response.finalUrl || options.url, urlPolicy);
                if (isCloudflareChallenge(response.responseText ?? response.data, response.status)) {
                    throw new JhsError("CF_BLOCKED", `Cloudflare challenge blocked: ${domain}`, {
                        source: options.providerId, details: { domain, status: Number(response.status) || 0, contentLength: String(response.responseText ?? "").length },
                    });
                }
                if (acceptableStatuses.has(Number(response.status))) {
                    this.recordSuccess(circuitKey);
                    return response;
                }
                if (response.status >= 400) {
                    const code = [401, 403].includes(response.status) ? "AUTH_REQUIRED" : response.status === 404 ? "NOT_FOUND" : response.status === 429 ? "RATE_LIMITED" : response.status >= 500 ? "NETWORK_ERROR" : "INVALID_RESPONSE";
                    const responseHeaders = String(response.responseHeaders || "");
                    const contentType = responseHeaders.match(/(?:^|\n)content-type:\s*([^;\r\n]+)/i)?.[1] || "";
                    const retryAfter = response.status === 429 ? responseHeaders.match(/(?:^|\n)retry-after:\s*([^\r\n]+)/i)?.[1]?.trim() || "" : "";
                    const responseClass = /json/i.test(contentType) ? "json" : /html/i.test(contentType) ? "html" : "other";
                    const reason = options.httpErrorReason?.(response);
                    const details = { status: response.status, domain, transport: options.transport === "native-fetch" && !response.nativeFallbackCode && !options.onDispatch ? "native-fetch" : "gm-xhr", responseClass, ...(retryAfter ? { retryAfter } : {}) };
                    throw new JhsError(code, `HTTP ${response.status}${reason ? " · " + reason : ""}`, { source: options.providerId, retryable: response.status === 429 || response.status >= 500, details });
                }
                this.recordSuccess(circuitKey);
                return response;
            } catch (error) {
                const original = JhsError.from(error, options.providerId);
                const normalized = new JhsError(original.code, original.message, { source: original.source, retryable: original.retryable, cause: original, details: { ...original.details, transport: original.details?.transport ?? (options.transport === "native-fetch" && !options.onDispatch ? "native-fetch" : "gm-xhr"), responseClass: original.details?.responseClass ?? (original.code === "TIMEOUT" ? "timeout" : original.code === "ABORTED" ? "cancelled" : "no-response") } });
                this.recordAttempt(domain, true);
                finalError = normalized;
                if (!normalized.retryable || attempt >= retryCount || isTransientBlockError(normalized)) break;
                try { await waitForRetry(Number(options.retryDelayMs ?? 250) * (attempt + 1), options.signal); }
                catch (abortError) { finalError = JhsError.from(abortError, options.providerId); break; }
            }
        }
        if (finalError && ["NETWORK_ERROR", "TIMEOUT", "CF_BLOCKED"].includes(finalError.code)) {
            const connectionFailure = finalError.code !== "CF_BLOCKED" && !finalError.details?.status;
            if (!connectionFailure || connection === this.connectionGeneration) this.recordBreakerFailure(circuitKey, options, connectionFailure);
        }
        if (ownsProbe) {
            state.probing = false;
            // A valid client-error response proves the domain is reachable.
            const status = Number(finalError?.details?.status);
            if (state.state === "half-open" && status >= 400 && status < 500 && finalError?.code !== "CF_BLOCKED") state.state = "closed";
        }
        this.diagnostics?.recordError(finalError);
        throw finalError;
    }

    /** @param {string} domain @param {Record<string, any>} options */
    ensureCircuit(domain, options = {}) {
        let state = this.circuitBreakers.get(domain);
        if (!state) {
            state = { state: "closed", failCount: 0, openTime: 0, cooldownMs: Math.max(1000, Number(options.circuitCooldownMs ?? 60_000) || 60_000), threshold: Math.max(1, Number(options.circuitThreshold ?? 3) || 3), probing: false, connectionFailuresOnly: false };
            this.circuitBreakers.set(domain, state);
        } else {
            if (options.circuitCooldownMs != null) state.cooldownMs = Math.max(1000, Number(options.circuitCooldownMs) || 60_000);
            if (options.circuitThreshold != null) state.threshold = Math.max(1, Number(options.circuitThreshold) || 3);
        }
        return state;
    }
    /** @param {string} domain */
    checkCircuit(domain) {
        const state = this.circuitBreakers.get(domain);
        if (!state) return null;
        if (state.state === "open") {
            const elapsed = Date.now() - state.openTime;
            if (elapsed < state.cooldownMs) return { state: "open", remaining: Math.ceil((state.cooldownMs - elapsed) / 1000) };
            state.state = "half-open", state.failCount = 0, state.probing = false;
        }
        return state.state === "half-open" && state.probing ? { state: "half-open", remaining: 0 } : null;
    }
    /** @param {string} domain */
    recordSuccess(domain) {
        const state = this.circuitBreakers.get(domain);
        if (state) state.state = "closed", state.failCount = 0, state.probing = false;
        this.recordAttempt(domain, false);
    }
    /** @param {string} domain @param {boolean} error */
    recordAttempt(domain, error) {
        const stats = this.domainStats.get(domain) ?? { count: 0, errors: 0, lastUsed: 0 };
        stats.count += 1, stats.errors += error ? 1 : 0, stats.lastUsed = Date.now(), this.domainStats.set(domain, stats);
    }
    /** @param {string} domain @param {Record<string, any>} options @param {boolean} [connectionFailure] */
    recordBreakerFailure(domain, options = {}, connectionFailure = false) {
        const state = this.ensureCircuit(domain, options);
        state.connectionFailuresOnly = connectionFailure && (state.failCount === 0 || state.connectionFailuresOnly);
        state.failCount += 1;
        if (state.state === "half-open" || state.failCount >= state.threshold) state.state = "open", state.openTime = Date.now(), state.probing = false;
    }
    /** @param {string} domain @param {Record<string, any>} options */
    recordFailure(domain, options = {}) {
        this.recordAttempt(domain, true);
        this.recordBreakerFailure(domain, options);
    }
    getCircuitBreakerStatus() { return Object.fromEntries([...this.circuitBreakers].map(([domain, state]) => [domain, { ...state }])); }
    getDomainStats() { return Object.fromEntries([...this.domainStats].map(([domain, stats]) => [domain, { ...stats }])); }
    /** @param {string} domain */
    resetCircuitBreaker(domain) { this.circuitBreakers.delete(domain); }
    resetConnectionFailures() {
        this.connectionGeneration += 1;
        for (const [domain, state] of this.circuitBreakers) {
            if (state.failCount && state.connectionFailuresOnly) this.resetCircuitBreaker(domain);
        }
    }
    resetAllCircuitBreakers() { this.circuitBreakers.clear(); }
    clearDomainStats() { this.domainStats.clear(); }

    /** @param {{promise: Promise<any>, controller: AbortController, consumers: number}} entry @param {import("../core/lifecycle-scope.js").LifecycleScope} [scope] */
    consume(entry, scope) {
        entry.consumers += 1;
        let released = false;
        const consumer = { release: () => {
            if (released) return;
            released = true;
            entry.consumers -= 1;
            if (entry.consumers === 0 && !this.isSettled(entry)) entry.controller.abort();
            this.updateDiagnostics();
        } };
        let removeFromScope;
        try { removeFromScope = scope?.ownRequestConsumer(consumer); }
        catch (error) { void waitForSettlement(entry.promise); consumer.release(); throw error; }
        this.updateDiagnostics();
        const result = scope ? consumeUntilAbort(entry.promise, scope.signal,
            () => new JhsError("ABORTED", "LifecycleScope 已释放", { source: scope.id })) : entry.promise;
        return result.finally(() => {
            removeFromScope?.();
            consumer.release();
        });
    }

    /** @param {{promise: Promise<any>}} entry */
    isSettled(entry) { return ![...this.inflight.values()].includes(/** @type {any} */ (entry)); }
    updateDiagnostics() {
        const consumers = [...this.inflight.values()].reduce((sum, entry) => sum + entry.consumers, 0);
        this.diagnostics?.updateRequests(consumers, this.inflight.size);
    }
}
