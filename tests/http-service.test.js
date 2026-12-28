import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { CacheService } from "../src/services/cache-service.js";
import { DiagnosticsService } from "../src/services/diagnostics-service.js";
import { ExternalUrlPolicy } from "../src/services/external-url-policy.js";
import { canonicalizeUrl, createRequestKey, HttpService, isCloudflareChallenge } from "../src/services/http-service.js";
import { SettingsService } from "../src/services/settings-service.js";
import { deferred } from "./helpers/deferred.js";

describe("HTTP, URL and settings contracts", () => {
    it("reuses legacy cache-key hashes for requests without a body or varying headers", async () => {
        const hash = value => createHash("sha256").update(value).digest("hex");
        const digest = vi.spyOn(crypto.subtle, "digest");
        const options = { url: "https://example.test/films", providerId: "fixture", cacheScope: "shared" };
        try {
            const key = await createRequestKey(options);
            expect(key).toMatchObject({ bodyHash: hash("null"), varyHeadersHash: hash("{}") });
            await expect(createRequestKey({ ...options, body: null, varyHeaders: [] })).resolves.toEqual(key);
            expect(digest).not.toHaveBeenCalled();
            await expect(createRequestKey({ ...options, body: { b: 2, a: 1 }, headers: { Accept: "text/html" }, varyHeaders: ["accept"] })).resolves.toMatchObject({
                bodyHash: hash('{"a":1,"b":2}'), varyHeadersHash: hash('{"accept":"text/html"}'),
            });
            expect(digest).toHaveBeenCalledTimes(2);
        } finally { digest.mockRestore(); }
    });

    it("clears transport circuits after reconnection and disregards late transport failures from the old connection", async () => {
        const delayed = deferred();
        const port = { request: vi.fn()
            .mockRejectedValueOnce(new Error("connection lost"))
            .mockResolvedValueOnce({ status: 503, data: "" })
            .mockResolvedValueOnce({ status: 403, data: "<title>Just a moment...</title>" })
            .mockReturnValueOnce(delayed.promise)
            .mockResolvedValue({ status: 200, data: "ok" }) };
        const http = new HttpService(port, new ExternalUrlPolicy());
        const request = subdomain => http.request({ url: `https://${subdomain}.example.test/`, retryCount: 0, circuitThreshold: 1,
            urlPolicy: { trustClass: "builtin-public", hosts: ["example.test"] } });

        await expect(request("dropped")).rejects.toMatchObject({ code: "NETWORK_ERROR" });
        await expect(request("server")).rejects.toMatchObject({ details: { status: 503 } });
        await expect(request("challenge")).rejects.toMatchObject({ code: "CF_BLOCKED" });
        const pending = expect(request("old")).rejects.toMatchObject({ code: "NETWORK_ERROR" });
        http.resetConnectionFailures();
        delayed.reject(new Error("old connection"));
        await pending;

        await expect(request("dropped")).resolves.toMatchObject({ status: 200 });
        await expect(request("old")).resolves.toMatchObject({ status: 200 });
        await expect(request("server")).rejects.toMatchObject({ code: "CIRCUIT_OPEN" });
        await expect(request("challenge")).rejects.toMatchObject({ code: "CIRCUIT_OPEN" });
        expect(port.request).toHaveBeenCalledTimes(6);
    });
    it("isolates authoritative account reads from advisory and mutation failures", async () => {
        const port = {request:vi.fn().mockResolvedValueOnce({status:500,data:{}}).mockResolvedValueOnce({status:500,data:{}}).mockImplementation(async options=>({status:200,data:{},finalUrl:options.url}))};
        const service = new HttpService(port,new ExternalUrlPolicy());
        const options = {providerId:"javdb",url:"https://javdb.com/users/simple_lists",retryCount:0,circuitThreshold:1,urlPolicy:{trustClass:"builtin-public",hosts:["javdb.com"]}};
        await expect(service.request(options)).rejects.toThrow();
        await expect(service.request({...options,method:"POST",circuitGroup:"account-mutation"})).rejects.toThrow();
        await expect(service.request({...options,circuitGroup:"account-read"})).resolves.toMatchObject({status:200});
        await expect(service.request(options)).rejects.toMatchObject({code:"CIRCUIT_OPEN"});
        await expect(service.request({...options,method:"POST",circuitGroup:"account-mutation"})).rejects.toMatchObject({code:"CIRCUIT_OPEN"});
        expect(port.request).toHaveBeenCalledTimes(3);
    });
    it("keeps explicit account mutations available when an advisory read opens the circuit", async () => {
        const port = { request: vi.fn(async options => ({ status: options.method === "POST" ? 200 : 500, data: {}, finalUrl: options.url, responseHeaders: "content-type: text/html" })) };
        const service = new HttpService(port, new ExternalUrlPolicy());
        const options = { providerId: "javdb", url: "https://jdforrepam.com/api/detail", retryCount: 0, circuitThreshold: 1, urlPolicy: { trustClass: "builtin-public", hosts: ["jdforrepam.com"] } };
        await expect(service.request(options)).rejects.toMatchObject({ details: { status: 500, transport: "gm-xhr", responseClass: "html" } });
        await expect(service.request(options)).rejects.toMatchObject({ code: "CIRCUIT_OPEN" });
        await expect(service.request({ ...options, method: "POST", circuitGroup: "account-mutation" })).resolves.toMatchObject({ status: 200 });
        expect(port.request).toHaveBeenCalledTimes(2);
    });
    it("passes the configured request deadline to native fetch without changing GM requests", async () => {
        const port = { request: vi.fn(async options => ({ status: 200, data: "ok", finalUrl: options.url })) };
        const service = new HttpService(port, new ExternalUrlPolicy());
        const options = { providerId: "host-page", url: "https://javdb.com/tags", cacheScope: "none", timeout: 9000,
            urlPolicy: { trustClass: "builtin-public", hosts: ["javdb.com"] } };
        await service.request({ ...options, transport: "native-fetch" });
        expect(port.request).toHaveBeenLastCalledWith(expect.objectContaining({ nativeTimeout: 9000 }));
        await service.request(options);
        expect(port.request).toHaveBeenLastCalledWith(expect.not.objectContaining({ nativeTimeout: expect.anything() }));
    });
    it("does not derive RequestKeys for mutation or no-cache requests", async () => {
        const digest = vi.spyOn(crypto.subtle, "digest"), port = { request: vi.fn(async options => ({ status: 200, data: {}, finalUrl: options.url })) };
        const service = new HttpService(port, new ExternalUrlPolicy());
        await service.request({ providerId: "account", method: "POST", url: "https://api.example.test/login?password=secret", responseType: "json", cacheScope: "none", urlPolicy: { trustClass: "builtin-public", hosts: ["example.test"] } });
        expect(digest).not.toHaveBeenCalled();
        digest.mockRestore();
    });
    it("canonicalizes RequestKey without retaining credential values", async () => {
        expect(canonicalizeUrl("https://api.example.test/a?z=2&a=1#secret")).toBe("https://api.example.test/a?a=1&z=2");
        const key = await createRequestKey({ providerId: "example", method: "GET", url: "https://api.example.test/a", headers: { Authorization: "Bearer secret" }, varyHeaders: ["Authorization"], cacheScope: "session", sessionScopeId: "account-a" });
        expect(JSON.stringify(key)).not.toContain("Bearer secret");
        expect(key.varyHeadersHash).toHaveLength(64);
    });

    it("deduplicates scoped GET consumers and aborts only after the last consumer", async () => {
        let resolveRequest;
        const request = vi.fn(() => new Promise((resolve) => { resolveRequest = resolve; }));
        const diagnostics = new DiagnosticsService();
        const service = new HttpService({ request }, new ExternalUrlPolicy(), { diagnostics, cache: new CacheService({ diagnostics }) });
        const firstScope = new LifecycleScope("first");
        const secondScope = new LifecycleScope("second");
        const options = { providerId: "example", url: "https://api.example.test/data", urlPolicy: { trustClass: "builtin-public", hosts: ["api.example.test"] }, cacheScope: "public", ttlMs: 1000 };
        const first = service.request(options, firstScope);
        const second = service.request(options, secondScope);
        await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
        firstScope.dispose();
        await expect(first).rejects.toMatchObject({ code: "ABORTED" });
        expect(request.mock.calls[0][0].signal.aborted).toBe(false);
        resolveRequest({ status: 200, data: { ok: true }, finalUrl: "https://api.example.test/data" });
        await expect(second).resolves.toMatchObject({ data: { ok: true } });
        expect(diagnostics.exportSnapshot()).toMatchObject({ requestConsumers: 0, underlyingRequests: 0 });
    });

    it("shares a fresh retry and keeps it alive when another retry consumer closes", async () => {
        let finish;
        const request = vi.fn(() => new Promise(resolve => { finish = resolve; }));
        const service = new HttpService({request}, new ExternalUrlPolicy(), {cache:new CacheService()});
        const options = {providerId:"example",url:"https://api.example.test/data",urlPolicy:{trustClass:"builtin-public",hosts:["example.test"]},cacheScope:"public",ttlMs:1000,refreshCache:true};
        const firstScope = new LifecycleScope("retry-first"), secondScope = new LifecycleScope("retry-second");
        const first = service.request(options, firstScope);
        await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
        const second = service.request(options, secondScope);
        await vi.waitFor(() => expect(service.inflight.values().next().value.consumers).toBe(2));
        firstScope.dispose();
        await expect(first).rejects.toMatchObject({code:"ABORTED"});
        expect(request.mock.calls[0][0].signal.aborted).toBe(false);
        finish({status:200,data:"fresh",finalUrl:options.url});
        await expect(second).resolves.toMatchObject({data:"fresh"});
        expect(request).toHaveBeenCalledOnce();
        secondScope.dispose();
    });

    it("starts a fresh shared request after the last consumer cancels and observes the old rejection", async () => {
        const late = deferred(), scope = new LifecycleScope("abandoned");
        const request = vi.fn().mockReturnValueOnce(late.promise).mockResolvedValue({ status: 200, data: "fresh" });
        const http = new HttpService({ request }, new ExternalUrlPolicy());
        const options = { providerId: "example", url: "https://api.example.test/data", urlPolicy: { trustClass: "builtin-public", hosts: ["example.test"] }, cacheScope: "public" };
        const cancelled = expect(http.request(options, scope)).rejects.toMatchObject({ code: "ABORTED" });
        await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
        scope.dispose();
        await cancelled;
        await expect(http.request(options)).resolves.toMatchObject({ data: "fresh" });
        late.reject(new Error("late transport failure"));
        await vi.waitFor(() => expect(http.getDomainStats()["api.example.test"]?.errors).toBe(1));
        expect(http.inflight.size).toBe(0);
        expect(request).toHaveBeenCalledTimes(2);
    });

    it("waits for an older cache write before refreshing without overwriting the new value", async () => {
        let finishWrite;
        const values = new Map();
        const storage = {get:async key=>values.get(key), set:vi.fn(async (key,value)=>{
            if (!values.size) await new Promise(resolve=>{finishWrite=resolve;});
            values.set(key,value);
        })};
        const request = vi.fn(async options=>({status:200,data:request.mock.calls.length,finalUrl:options.url}));
        const service = new HttpService({request}, new ExternalUrlPolicy(), {cache:new CacheService({storage})});
        const options = {providerId:"example",url:"https://api.example.test/data",urlPolicy:{trustClass:"builtin-public",hosts:["example.test"]},cacheScope:"public",ttlMs:1000};
        const old = service.request(options);
        await vi.waitFor(()=>expect(finishWrite).toBeTypeOf("function"));
        const fresh = service.request({...options,refreshCache:true});
        await vi.waitFor(()=>expect(service.inflight.values().next().value.consumers).toBe(2));
        finishWrite();
        expect((await old).data).toBe(1);
        expect((await fresh).data).toBe(2);
        expect((await service.request(options)).data).toBe(2);
        expect(request).toHaveBeenCalledTimes(2);
        expect([...values.values()][0].value.data).toBe(2);
    });

    it("does not refill public cache when an in-flight network response crosses clearPublic", async () => {
        let resolveRequest;
        const request = vi.fn(() => new Promise((resolve) => { resolveRequest = resolve; })), cache = new CacheService({ storage: {
            get: vi.fn(async () => undefined), set: vi.fn(async () => {}), remove: vi.fn(async () => {}), keys: vi.fn(async () => []),
        } });
        const service = new HttpService({ request }, new ExternalUrlPolicy(), { cache });
        const options = { providerId: "example", url: "https://api.example.test/data", urlPolicy: { trustClass: "builtin-public", hosts: ["api.example.test"] }, cacheScope: "public", ttlMs: 1000 };
        const pending = service.request(options);
        await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
        await cache.clearPublic();
        resolveRequest({ status: 200, data: { value: "stale" }, finalUrl: options.url });
        await expect(pending).resolves.toMatchObject({ data: { value: "stale" } });
        expect(cache.publicCache.size).toBe(0);
    });

    it("revalidates finalUrl for every trust class", async () => {
        const service = new HttpService({ request: async () => ({ status: 200, finalUrl: "https://evil.example/data" }) }, new ExternalUrlPolicy());
        await expect(service.request({ providerId: "example", url: "https://api.example.test/data", urlPolicy: { trustClass: "builtin-public", hosts: ["api.example.test"] }, cacheScope: "none" })).rejects.toMatchObject({ code: "INVALID_URL" });
    });

    it("cancels non-cached requests with their LifecycleScope", async () => {
        const request = vi.fn(options => new Promise((resolve, reject) => options.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true })));
        const service = new HttpService({ request }, new ExternalUrlPolicy()), scope = new LifecycleScope("settings:test-source");
        const pending = service.request({ providerId: "example", url: "https://api.example.test/data", urlPolicy: { trustClass: "builtin-public", hosts: ["api.example.test"] }, cacheScope: "none" }, scope);
        await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
        scope.dispose();
        await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
        expect(request.mock.calls[0][0].signal.aborted).toBe(true);
    });

    it("normalizes authentication and rate-limit HTTP statuses", async () => {
        const policy = new ExternalUrlPolicy(), options = { providerId: "example", url: "https://api.example.test/data", urlPolicy: { trustClass: "builtin-public", hosts: ["api.example.test"] }, cacheScope: "none" };
        const unauthorized = new HttpService({ request: async () => ({ status: 401, finalUrl: options.url }) }, policy);
        await expect(unauthorized.request(options)).rejects.toMatchObject({ code: "AUTH_REQUIRED", retryable: false, details: { status: 401 } });
        const request = vi.fn(async () => ({ status: 429, finalUrl: options.url }));
        const limited = new HttpService({ request }, policy);
        await expect(limited.request({ ...options, retryCount: 2, retryDelayMs: 0 })).rejects.toMatchObject({ code: "RATE_LIMITED", retryable: true, details: { status: 429 } });
        expect(request).toHaveBeenCalledOnce();
    });

    it("accepts declared WebDAV statuses and counts one breaker failure per logical request", async () => {
        const policy = new ExternalUrlPolicy(), options = { providerId: "webdav", url: "https://dav.example.test/JHS", urlPolicy: { trustClass: "builtin-public", hosts: ["dav.example.test"] }, cacheScope: "none", retryCount: 2, retryDelayMs: 0, circuitThreshold: 3 };
        const accepted = new HttpService({ request: async () => ({ status: 405, finalUrl: options.url }) }, policy);
        await expect(accepted.request({ ...options, acceptableStatuses: [405, 409] })).resolves.toMatchObject({ status: 405 });
        expect(accepted.getCircuitBreakerStatus()["dav.example.test"]).toMatchObject({ failCount: 0, state: "closed" });

        const request = vi.fn(async () => ({ status: 503, finalUrl: options.url }));
        const failed = new HttpService({ request }, policy);
        await expect(failed.request(options)).rejects.toMatchObject({ code: "NETWORK_ERROR" });
        expect(request).toHaveBeenCalledTimes(3);
        expect(failed.getCircuitBreakerStatus()["dav.example.test"]).toMatchObject({ failCount: 1, state: "closed" });

        const limited = new HttpService({ request: async () => ({ status: 429, finalUrl: options.url }) }, policy);
        await expect(limited.request({ ...options, retryCount: 0 })).rejects.toMatchObject({ code: "RATE_LIMITED" });
        expect(limited.getCircuitBreakerStatus()["dav.example.test"]).toMatchObject({ failCount: 0, state: "closed" });
    });

    it("retries transient failures and records domain health", async () => {
        const request = vi.fn()
            .mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"))
            .mockResolvedValueOnce({ status: 200, data: "ok", finalUrl: "https://api.example.test/data" });
        const service = new HttpService({ request }, new ExternalUrlPolicy());
        await expect(service.request({ providerId: "example", url: "https://api.example.test/data", cacheScope: "none", retryCount: 1, retryDelayMs: 0, urlPolicy: { trustClass: "builtin-public", hosts: ["example.test"] } })).resolves.toMatchObject({ data: "ok" });
        expect(request).toHaveBeenCalledTimes(2);
        expect(service.getDomainStats()["api.example.test"]).toMatchObject({ count: 2, errors: 1 });
    });

    it("detects Cloudflare challenges and opens a domain circuit", async () => {
        const challenge = '<title>Just a moment...</title><form id="challenge-form"><script src="/cdn-cgi/challenge-platform/x"></script></form>';
        expect(isCloudflareChallenge(challenge, 503)).toBe(true);
        const request = vi.fn(async options => ({ status: 503, data: challenge, responseText: challenge, finalUrl: options.url }));
        const service = new HttpService({ request }, new ExternalUrlPolicy()), options = {
            providerId: "example", url: "https://api.example.test/data?token=secret", cacheScope: "none", retryCount: 0, circuitThreshold: 2,
            urlPolicy: { trustClass: "builtin-public", hosts: ["example.test"] },
        };
        await expect(service.request(options)).rejects.toMatchObject({ code: "CF_BLOCKED", details: { domain: "api.example.test", status: 503 } });
        await expect(service.request(options)).rejects.toMatchObject({ code: "CF_BLOCKED" });
        await expect(service.request(options)).rejects.toMatchObject({ code: "CIRCUIT_OPEN", details: { domain: "api.example.test" } });
        expect(request).toHaveBeenCalledTimes(2);
        expect(JSON.stringify(service.getCircuitBreakerStatus())).not.toContain("secret");
    });

    it("can constrain builtin requests and redirects to an exact origin", () => {
        const policy = new ExternalUrlPolicy(), contract = { trustClass: "builtin-public", hosts: ["example.test"], expectedOrigin: "https://example.test" };
        expect(policy.assertAllowed("https://example.test/page", contract).pathname).toBe("/page");
        expect(() => policy.assertAllowed("https://api.example.test/page", contract)).toThrow(/精确 origin/);
        expect(() => policy.assertFinalUrl("https://api.example.test/page", contract)).toThrow(/精确 origin/);
    });

    it("permits user-local only for an explicitly authorized exact origin", () => {
        const policy = new ExternalUrlPolicy({ localOrigins: ["http://192.168.1.10:5244"] });
        expect(policy.assertAllowed("http://192.168.1.10:5244/dav", { trustClass: "user-local", expectedOrigin: "http://192.168.1.10:5244" }).pathname).toBe("/dav");
        expect(() => policy.assertFinalUrl("http://192.168.1.10:8080/dav", { trustClass: "user-local", expectedOrigin: "http://192.168.1.10:5244" })).toThrow();
        expect(() => policy.assertAllowed("https://127.0.0.1/data", { trustClass: "custom-public" })).toThrow();
    });

    it("updates a settings snapshot only after persistence succeeds", async () => {
        const values = new Map([["setting", { theme: "light" }]]);
        const storage = { get: async (key) => values.get(key), set: vi.fn(async (key, value) => values.set(key, value)) };
        const settings = new SettingsService(storage, { validators: { theme: (value) => ["light", "dark"].includes(String(value)) } });
        await settings.load();
        await settings.set("theme", "dark");
        expect(settings.snapshot()).toEqual({ theme: "dark" });
        await expect(settings.set("theme", "invalid")).rejects.toThrow(/Invalid/);
    });

    it("serializes concurrent settings writes without dropping fields", async () => {
        const values = new Map([["setting", { existing: true }]]), storage = {
            get: vi.fn(async key => values.get(key)),
            set: vi.fn(async (key, value) => { await Promise.resolve(); values.set(key, value); }),
        };
        const settings = new SettingsService(storage);
        await settings.load();
        await Promise.all([settings.set("sortMethod", "date"), settings.set("theme", "dark")]);
        expect(settings.snapshot()).toEqual({ existing: true, sortMethod: "date", theme: "dark" });
        expect(values.get("setting")).toEqual(settings.snapshot());
    });

    it("replaces, patches and refreshes the single runtime settings snapshot", async () => {
        const values = new Map([["setting", { mobileMode: "auto", reviewCount: 20 }]]), afterPersist = vi.fn(), storage = {
            get: vi.fn(async key => values.get(key)),
            set: vi.fn(async (key, value) => values.set(key, value)),
        };
        const settings = new SettingsService(storage, { afterPersist });
        await settings.load();
        await settings.patch({ reviewCount: 50, themeMode: "dark" });
        expect(settings.snapshot()).toEqual({ mobileMode: "auto", reviewCount: 50, themeMode: "dark" });
        await settings.replace({ mobileMode: "off" });
        expect(settings.snapshot()).toEqual({ mobileMode: "off" });
        values.set("setting", { mobileMode: "on", legacyWrite: true });
        await settings.refresh();
        expect(settings.snapshot()).toEqual({ mobileMode: "on", legacyWrite: true });
        expect(afterPersist).toHaveBeenCalledTimes(2);
    });

    it("uses the bound HTTP service for network diagnostics through DiagnosticsService", () => {
        const http = {
            getCircuitBreakerStatus: vi.fn(() => ({ "api.example": { state: "open" } })),
            getDomainStats: vi.fn(() => ({ "api.example": { count: 2, errors: 1 } })),
            resetCircuitBreaker: vi.fn(), resetAllCircuitBreakers: vi.fn(), clearDomainStats: vi.fn(),
        };
        const diagnostics = new DiagnosticsService();
        diagnostics.setNetworkController(http);
        expect(diagnostics.getNetworkDiagnostics()).toEqual({
            circuitBreakers: { "api.example": { state: "open" } },
            domainStats: { "api.example": { count: 2, errors: 1 } },
        });
        diagnostics.resetCircuitBreaker("api.example");
        diagnostics.resetAllCircuitBreakers();
        diagnostics.clearDomainStats();
        expect(http.resetCircuitBreaker).toHaveBeenCalledWith("api.example");
        expect(http.resetAllCircuitBreakers).toHaveBeenCalledOnce();
        expect(http.clearDomainStats).toHaveBeenCalledOnce();
    });
});

it("passes the original host policy to manual redirects", async () => {
    const request = vi.fn(async options => ({ status: 200, finalUrl: options.url }));
    const http = new HttpService({ request }, new ExternalUrlPolicy());
    await http.request({ url: "https://example.test/", manualRedirects: true, urlPolicy: { trustClass: "builtin-public", hosts: ["example.test"] } });
    const check = request.mock.calls[0][0].assertRedirectAllowed;
    expect(check("https://example.test")).toBe("https://example.test/");
    expect(() => check("https://another.test/")).toThrow();
});

it("forwards only Retry-After on HTTP 429 without leaking other response headers", async () => {
    const request = vi.fn(async options => ({
        status: 429,
        finalUrl: options.url,
        responseHeaders: "Content-Type: text/html\r\nSet-Cookie: sid=secret\r\nRetry-After: 45 \r\nX-Internal: nope\r\n",
    }));
    const http = new HttpService({ request }, new ExternalUrlPolicy());
    const error = await http.request({
        url: "https://example.test/api",
        urlPolicy: { trustClass: "builtin-public", hosts: ["example.test"] },
    }).catch(err => err);
    expect(error?.code).toBe("RATE_LIMITED");
    expect(error?.details?.retryAfter).toBe("45");
    expect(JSON.stringify(error?.details)).not.toContain("sid=secret");
    expect(JSON.stringify(error?.details)).not.toContain("X-Internal");

    const non429 = new HttpService({
        request: vi.fn(async options => ({
            status: 503,
            finalUrl: options.url,
            responseHeaders: "Retry-After: 30\r\n",
        })),
    }, new ExternalUrlPolicy());
    const err503 = await non429.request({
        url: "https://example.test/api",
        urlPolicy: { trustClass: "builtin-public", hosts: ["example.test"] },
    }).catch(err => err);
    expect(err503?.code).toBe("NETWORK_ERROR");
    expect(err503?.details?.retryAfter).toBeUndefined();
});
