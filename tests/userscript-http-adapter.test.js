import { describe, expect, it, vi } from "vitest";
import { UserscriptHttpAdapter } from "../src/platform/userscript/userscript-http-adapter.js";

describe("UserscriptHttpAdapter", () => {
    it("never replays a native-only session mutation through GM after a lost response", async () => {
        const gm = vi.fn(), native = vi.fn(async () => { throw new Error("response lost"); });
        const adapter = new UserscriptHttpAdapter(gm, native);
        await expect(adapter.request({ url: "https://javdb.com/users/save_video_to_list", method: "POST", transport: "native-fetch", nativeFallback: false, requestOptions: { redirect: "error", cache: "no-store" } })).rejects.toMatchObject({ code: "NETWORK_ERROR" });
        expect(native).toHaveBeenCalledOnce();
        expect(native.mock.calls[0][1]).toMatchObject({ credentials: "same-origin", redirect: "error", cache: "no-store" });
        expect(gm).not.toHaveBeenCalled();
        await expect(new UserscriptHttpAdapter(gm, null).request({ url: "https://javdb.com/users/simple_lists", transport: "native-fetch", nativeFallback: false })).rejects.toMatchObject({ code: "UNSUPPORTED" });
        expect(gm).not.toHaveBeenCalled();
    });
    it("bounds binary downloads while preserving original bytes without reading responseText", async () => {
        const bytes = new Uint8Array([1, 2, 3]).buffer;
        const adapter = new UserscriptHttpAdapter(options => options.onload({ status: 200, response: bytes, get responseText() { throw new Error("binary responseText is unavailable"); } }));
        expect(await adapter.request({ url: "https://example.test/sub.srt", responseType: "arraybuffer", maxResponseBytes: 10 })).toMatchObject({ data: bytes, responseText: "" });
        const abort = vi.fn();
        const oversized = new UserscriptHttpAdapter(options => { options.onprogress({ loaded: 11 }); return { abort }; });
        await expect(oversized.request({ url: "https://example.test/sub.srt", maxResponseBytes: 10 })).rejects.toMatchObject({ code: "RESPONSE_TOO_LARGE" });
        expect(abort).toHaveBeenCalledOnce();
    });
    it("marks dispatch only at the GM boundary and lets a preflight callback refuse it", async () => {
        const order = [], onDispatch = vi.fn(() => order.push("dispatch"));
        const request = vi.fn(options => { order.push("gm"); options.onload({ status: 200 }); });
        const adapter = new UserscriptHttpAdapter(request);
        await adapter.request({ url: "https://example.test/task", onDispatch });
        expect(order).toEqual(["dispatch", "gm"]);
        const cancelled = new AbortController(); cancelled.abort();
        await expect(adapter.request({ url: "https://example.test/task", onDispatch, signal: cancelled.signal })).rejects.toMatchObject({ code: "ABORTED" });
        expect(onDispatch).toHaveBeenCalledOnce();
        const failure = Object.assign(new Error("disabled"), { code: "SERVICE_DISABLED" });
        await expect(adapter.request({ url: "https://example.test/task", onDispatch: () => { throw failure; } })).rejects.toBe(failure);
        expect(request).toHaveBeenCalledOnce();
    });

    it("never falls back or replays a mutation carrying a dispatch callback", async () => {
        const native = vi.fn(), onDispatch = vi.fn();
        const request = vi.fn(options => options.ontimeout());
        await expect(new UserscriptHttpAdapter(request, native).request({ method: "POST", url: "https://example.test/task", transport: "native-fetch", onDispatch })).rejects.toMatchObject({ code: "TIMEOUT" });
        expect(native).not.toHaveBeenCalled();
        expect(request).toHaveBeenCalledOnce();
        expect(onDispatch).toHaveBeenCalledOnce();
    });

    it.each([{}, { redirect: "manual" }, { anonymous: true }, { fetch: true }])("times out a silent GM request independently of native callbacks (%j)", async requestOptions => {
        vi.useFakeTimers();
        try {
            let callbacks;
            const abort = vi.fn(() => callbacks.onabort());
            const request = vi.fn(options => { callbacks = options; return { abort }; });
            const pending = new UserscriptHttpAdapter(request).request({ url: "https://example.test/file", timeout: 10_000, requestOptions });
            const rejected = expect(pending).rejects.toMatchObject({ code: "TIMEOUT" });
            await vi.advanceTimersByTimeAsync(9_999);
            expect(abort).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            await rejected;
            expect(abort).toHaveBeenCalledOnce();
            callbacks.onload({ status: 200, responseText: "late", finalUrl: callbacks.url });
            callbacks.onerror(new Error("late"));
            callbacks.ontimeout();
            expect(abort).toHaveBeenCalledOnce();
            expect(vi.getTimerCount()).toBe(0);
        } finally { vi.useRealTimers(); }
    });

    it("cleans up its timer after success just before the deadline", async () => {
        vi.useFakeTimers();
        try {
            const abort = vi.fn();
            const request = options => { setTimeout(() => options.onload({ status: 200, responseText: "ok" }), 9_999); return { abort }; };
            const pending = new UserscriptHttpAdapter(request).request({ url: "https://example.test/file", timeout: 10_000 });
            await vi.advanceTimersByTimeAsync(9_999);
            await expect(pending).resolves.toMatchObject({ data: "ok" });
            await vi.advanceTimersByTimeAsync(1);
            expect(abort).not.toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);
        } finally { vi.useRealTimers(); }
    });

    it.each(["success", "error", "throw", "abort"])("cleans timer and signal listener after synchronous %s", async outcome => {
        vi.useFakeTimers();
        try {
            const controller = new AbortController(), remove = vi.spyOn(controller.signal, "removeEventListener"), abort = vi.fn();
            const request = options => {
                if (outcome === "success") options.onload({ status: 200, responseText: "ok" });
                if (outcome === "error") options.onerror(new Error("failed"));
                if (outcome === "throw") throw new Error("failed");
                if (outcome === "abort") controller.abort();
                return { abort };
            };
            const pending = new UserscriptHttpAdapter(request).request({ url: "https://example.test/file", timeout: 10_000, signal: controller.signal });
            if (outcome === "success") await expect(pending).resolves.toMatchObject({ data: "ok" });
            else await expect(pending).rejects.toMatchObject({ code: outcome === "abort" ? "ABORTED" : "NETWORK_ERROR" });
            expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
            expect(vi.getTimerCount()).toBe(0);
            expect(abort).toHaveBeenCalledTimes(outcome === "abort" ? 1 : 0);
        } finally { vi.useRealTimers(); }
    });

    it("does not start a GM request for an already cancelled signal", async () => {
        const controller = new AbortController(), request = vi.fn();
        controller.abort();
        await expect(new UserscriptHttpAdapter(request).request({ url: "https://example.test/file", signal: controller.signal, timeout: 10_000 })).rejects.toMatchObject({ code: "ABORTED" });
        expect(request).not.toHaveBeenCalled();
    });

    it("cancels a running GM request once and ignores its late callbacks", async () => {
        const controller = new AbortController();
        let callbacks;
        const abort = vi.fn(() => callbacks.onabort());
        const pending = new UserscriptHttpAdapter(options => { callbacks = options; return { abort }; }).request({ url: "https://example.test/file", signal: controller.signal, timeout: 10_000 });
        controller.abort();
        await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
        callbacks.onload({ status: 200, responseText: "late" });
        expect(abort).toHaveBeenCalledOnce();
    });

    it("passes declared userscript request options without allowing core fields to be overridden", async () => {
        const request = vi.fn(options => {
            options.onload({ status: 200, responseText: "ok", finalUrl: options.url });
            return { abort: vi.fn() };
        });
        const response = await new UserscriptHttpAdapter(request).request({
            method: "GET", url: "https://123av.com/cn/search", responseType: "text",
            requestOptions: { cookiePartition: { topLevelSite: "https://123av.com" }, method: "POST", url: "https://invalid.example" },
        });
        expect(response.data).toBe("ok");
        expect(request).toHaveBeenCalledWith(expect.objectContaining({
            method: "GET", url: "https://123av.com/cn/search", cookiePartition: { topLevelSite: "https://123av.com" },
        }));
    });

    it("uses native fetch for latency-sensitive public requests", async () => {
        const request = vi.fn(), nativeFetch = vi.fn(async url => ({
            status: 200, url, headers: new Headers({ "content-type": "application/json" }),
            text: async () => JSON.stringify({ translation: "译文" }),
        }));
        const response = await new UserscriptHttpAdapter(request, nativeFetch).request({
            method: "GET", url: "https://translate-pa.googleapis.com/v1/translate", responseType: "json", transport: "native-fetch",
        });
        expect(response.data).toEqual({ translation: "译文" });
        expect(response).toMatchObject({ transportUsed: "native-fetch" });
        expect(nativeFetch).toHaveBeenCalledOnce();
        expect(nativeFetch).toHaveBeenCalledWith("https://translate-pa.googleapis.com/v1/translate", expect.objectContaining({ credentials: "same-origin" }));
        expect(request).not.toHaveBeenCalled();
    });

    it("falls back to GM requests when native fetch is unavailable for the origin", async () => {
        const request = vi.fn(options => {
            options.onload({ status: 200, response: { translation: "回退译文" }, responseText: '{"translation":"回退译文"}', finalUrl: options.url });
            return { abort: vi.fn() };
        }), nativeFetch = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
        const response = await new UserscriptHttpAdapter(request, nativeFetch).request({
            method: "GET", url: "https://translate-pa.googleapis.com/v1/translate", responseType: "json", transport: "native-fetch",
        });
        expect(response.data).toEqual({ translation: "回退译文" });
        expect(response).toMatchObject({ transportUsed: "gm", nativeFallbackCode: "NETWORK_ERROR" });
        expect(request).toHaveBeenCalledOnce();
    });

    it("aborts a hung native request at its own deadline and falls back exactly once", async () => {
        vi.useFakeTimers();
        try {
            const request = vi.fn(options => {
                options.onload({ status: 200, response: { translation: "超时回退" }, finalUrl: options.url });
                return { abort: vi.fn() };
            });
            const nativeFetch = vi.fn((_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })));
            const pending = new UserscriptHttpAdapter(request, nativeFetch).request({
                url: "https://translate-pa.googleapis.com/v1/translate", responseType: "json", transport: "native-fetch", nativeTimeout: 1_500, timeout: 5_000,
            });
            await vi.advanceTimersByTimeAsync(1_500);
            await expect(pending).resolves.toMatchObject({ data: { translation: "超时回退" } });
            expect(request).toHaveBeenCalledOnce();
        } finally { vi.useRealTimers(); }
    });

    it("does not fall back when the lifecycle aborts the native request", async () => {
        const request = vi.fn(), controller = new AbortController();
        const nativeFetch = vi.fn((_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })));
        const pending = new UserscriptHttpAdapter(request, nativeFetch).request({
            url: "https://translate-pa.googleapis.com/v1/translate", transport: "native-fetch", nativeTimeout: 1_500, signal: controller.signal,
        });
        controller.abort();
        await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
        expect(request).not.toHaveBeenCalled();
    });
});

describe("Tampermonkey manual redirects", () => {
    const info = { scriptHandler: "Tampermonkey", version: "5.10.0" };
    const options = { url: "https://a.test/start", manualRedirects: true, assertRedirectAllowed: url => url };
    it("checks each hop, runs dispatch once and drops credentials across origins", async () => {
        const assertRedirectAllowed = vi.fn(url => url), beforeSend = vi.fn(), onDispatch = vi.fn();
        const gm = vi.fn()
            .mockImplementationOnce(o => o.onload({ status: 301, responseHeaders: "Location: /next" }))
            .mockImplementationOnce(o => o.onload({ status: 307, responseHeaders: "location: https://b.test/end" }))
            .mockImplementationOnce(o => o.onload({ status: 200 }));
        const response = await new UserscriptHttpAdapter(gm, null, info).request({
            ...options, beforeSend, onDispatch, assertRedirectAllowed, requestOptions: { cookie: "a", cookiePartition: {} },
            headers: { COOKIE: "a", Authorization: "b", "proxy-Authorization": "c", Accept: "text/html" },
        });
        expect(response.finalUrl).toBe("https://b.test/end");
        expect(beforeSend).toHaveBeenCalledOnce();
        expect(onDispatch).toHaveBeenCalledOnce();
        expect(assertRedirectAllowed.mock.calls.flat()).toEqual(["https://a.test/next", "https://b.test/end"]);
        const [first, second, third] = gm.mock.calls.flat();
        expect(first).not.toHaveProperty("onprogress");
        expect(second.cookie).toBe("a");
        expect(third).toMatchObject({ anonymous: true, redirect: "manual" });
        expect(third.headers).toEqual({ Accept: "text/html" });
        expect(third).not.toHaveProperty("cookiePartition");
        expect(third).not.toHaveProperty("cookie");
    });
    it.each([
        ["5.3.1", {}, undefined], ["5.3.2", { method: "HEAD" }, "manual"], ["5.3.2", { method: "POST" }, undefined],
        ["5.4", { maxResponseBytes: 10 }, undefined], ["6.0", { requestOptions: { redirect: "error" } }, "error"],
        ["6.0", { requestOptions: { onprogress: vi.fn() } }, undefined],
    ])("gates manual mode on version and options %s %o", async (version, extra, expected) => {
        const gm = vi.fn(o => o.onload({ status: 200 }));
        await new UserscriptHttpAdapter(gm, null, { ...info, version }).request({ ...options, ...extra });
        expect(gm.mock.calls[0][0].redirect).toBe(expected);
    });
    it("rejects missing, disallowed and looping redirects", async () => {
        for (const [location, reject, code, calls] of [["", false, "INVALID_RESPONSE", 1], ["/next", true, "INVALID_URL", 1], ["/next", false, "INVALID_RESPONSE", 6]]) {
            const gm = vi.fn(o => o.onload({ status: 302, responseHeaders: "Location: " + location }));
            await expect(new UserscriptHttpAdapter(gm, null, info).request({ ...options, assertRedirectAllowed(url) {
                if (reject) throw new Error("denied");
                return url;
            } })).rejects.toMatchObject({ code });
            expect(gm).toHaveBeenCalledTimes(calls);
        }
    });
    it("shares the deadline and cancels the current handle", async () => {
        vi.useFakeTimers();
        try {
            const abort = vi.fn(), controller = new AbortController();
            const gm = vi.fn().mockImplementationOnce(o => {
                setTimeout(() => o.onload({ status: 308, responseHeaders: "Location: /next" }), 40);
            }).mockReturnValue({ abort });
            const pending = new UserscriptHttpAdapter(gm, null, info).request({ ...options, signal: controller.signal, timeout: 100 });
            await vi.advanceTimersByTimeAsync(40);
            expect(gm.mock.calls[1][0].timeout).toBe(60);
            controller.abort();
            await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
            expect(abort).toHaveBeenCalledOnce();
        } finally { vi.useRealTimers(); }
    });
});
