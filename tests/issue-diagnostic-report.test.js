import { record115Verification } from "../src/core/one115-verification-diagnostic.js";
import { describe, expect, it, vi } from "vitest";
import { DiagnosticsService } from "../src/services/diagnostics-service.js";
import { readKeywordCounts } from "../src/services/keyword-rules-service.js";

const timestamp = new Date("2026-12-10T01:00:00Z");
const log = (type, message) => ({ type, message, json: false, html: false, timestamp });

describe("Issue diagnostic report", () => {
    it("projects the runtime, effective settings and recent health into a GitHub details block", () => {
        const diagnostics = new DiagnosticsService();
        diagnostics.setBrowserMetadata({ userAgent: "Fixture Browser", platform: "Fixture OS", fixture: true });
        diagnostics.setFeature("list", true);
        diagnostics.setContribution("list.core", true);
        diagnostics.contributionDescriptors = [{ id: "list.auto-page", disableable: true }];
        diagnostics.recordCache(true);
        diagnostics.recordCache(false);
        diagnostics.updateProvider("javstore", { ok: false, error: "HTTP 503" });
        diagnostics.setNetworkController({
            getCircuitBreakerStatus: () => ({
                "cdn.example.test": { state: "open", failCount: 2 },
                "cdn.example.test#account-read": { state: "closed", failCount: 0 },
            }),
            getDomainStats: () => ({ "cdn.example.test": { count: 4, errors: 2 } }),
        });
        diagnostics.recordError({ source: "HttpService", code: "HTTP_ERROR", message: "HTTP 503", details: { status: 503, transport: "gm-xhr" } });
        const snapshot = diagnostics.exportSnapshot();
        const { report, markdown } = diagnostics.buildIssueReport({
            version: "7.0.0-dev.202612100100", site: "javdb", route: "list", mobile: true,
            settings: { themeMode: "dark", mobileMode: "on", defaultQuickFilterTab: "waitCheck", autoPage: "no", enableLoadReview: true, httpTimeout: "5000",
                disabledPlugins: '["AutoPagePlugin","unknown-id"]', customMagnetSources: '[{"url":"https://private.test"}]' },
            keywordCounts: { filterTitleKeywords: 2, reviewKeywords: 3 },
            logs: [log("base", "info"), log("warn", "recent warning"), log("debug", "debug"), log("error", "recent failure")],
        });

        expect(report).toMatchObject({
            version: "7.0.0-dev.202612100100", site: "javdb", route: "list", mobile: true,
            browser: { userAgent: "Fixture Browser", platform: "Fixture OS" },
            settings: {
                themeMode: "dark", mobileMode: "on", defaultQuickFilterTab: "waitCheck", autoPage: "no", enableLoadReview: true, httpTimeout: 5000,
                disabledPlugins: ["list.auto-page"], customMagnetSourcesCount: 1, filterTitleKeywordsCount: 2, reviewKeywordsCount: 3,
            },
            activeFeatures: ["list"], activeContributions: ["list.core"], cacheHits: 1, cacheMisses: 1,
            providerHealth: { javstore: { ok: false, error: "HTTP 503" } },
            network: {
                circuitBreakers: {
                    "cdn.example.test": { state: "open", failCount: 2 },
                    "cdn.example.test#account-read": { state: "closed", failCount: 0 },
                },
                domainStats: { "cdn.example.test": { count: 4, errors: 2 } },
            },
            errors: [{ source: "HttpService", code: "HTTP_ERROR", message: "HTTP 503", details: { status: 503, transport: "gm-xhr" } }],
            logs: [
                { timestamp: timestamp.toISOString(), level: "warn", message: "recent warning" },
                { timestamp: timestamp.toISOString(), level: "error", message: "recent failure" },
            ],
            omitted: { errors: 0, logs: 0 },
        });
        expect(markdown).toMatch(/^<details>\n<summary>JHS 诊断报告 · 7\.0\.0-dev\.202612100100 · javdb\/list<\/summary>/);
        expect(markdown).toMatch(/\n```\n\n<\/details>$/);
        expect(JSON.parse(markdown.match(/\n```json\n([\s\S]+?)\n```/)[1])).toEqual(report);
        expect(diagnostics.exportSnapshot()).toEqual({ ...snapshot, uptimeMs: expect.any(Number) });
    });

    it("drops unapproved settings and strips credentials, HTML and personal URL components throughout", () => {
        const diagnostics = new DiagnosticsService();
        diagnostics.setBrowserMetadata({ userAgent: "Fixture UA", platform: "Fixture OS", cookie: "PRIVATE-platform" });
        diagnostics.recordError({
            message: "连接失败 https://PRIVATE-http-user:PRIVATE-http-pass@invalid[host]/dav/PRIVATE-folder?token=PRIVATE-query",
            details: { password: "PRIVATE-nested", transport: "gm-xhr", domain: "https://PRIVATE-domain-user@edge.example.test/v/PRIVATE-movie" },
        });
        diagnostics.updateProvider("sample", { ok: false, error: "failed <span>Cookie: UID=PRIVATE-cookie; SID=PRIVATE-session</span>", password: "PRIVATE-provider" });
        diagnostics.setNetworkController({
            getCircuitBreakerStatus: () => ({
                "https://PRIVATE-net-user:PRIVATE-net-pass@api.example.test/users/PRIVATE-user-id?access_token=PRIVATE-access": { state: "open", authorization: "PRIVATE-net-auth" },
            }),
            getDomainStats: () => ({ "https://api.example.test/v/PRIVATE-path": { count: 5, lastError: "GET /v/PRIVATE-car?q=PRIVATE-search", token: "PRIVATE-net-token" } }),
        });
        const { report, markdown } = diagnostics.buildIssueReport({
            version: "</summary>PRIVATE-version", site: "https://javdb.com/users/PRIVATE-site", route: "/v/PRIVATE-route",
            settings: {
                themeMode: "PRIVATE-theme", enableClog: "yes", autoPage: "PRIVATE-toggle", httpTimeout: "PRIVATE-number",
                webDavUrl: "https://PRIVATE-webdav-user:PRIVATE-webdav-pass@dav.example.test/private", webDavUsername: "PRIVATE-webdav-name", webDavPassword: "PRIVATE-password",
                appAuthorization: "PRIVATE-cloud", cookie: "PRIVATE-settings-cookie", translationApiKey: "PRIVATE-translation", mediaLibraryConnections: [{ token: "PRIVATE-media" }],
                customMagnetSources: [{ url: "https://PRIVATE-custom.example.test" }], filterTitleKeywords: ["PRIVATE-title"], reviewKeywords: '["PRIVATE-review"]',
                unknownSetting: true, disabledPlugins: '["PRIVATE-disabled"]',
            },
            logs: [
                log("warn", '<strong>failed</strong> Bear<b>er</b>&nbsp;PRIVATE-bearer'),
                log("error", 'request Cookie:\r\n UID=PRIVATE-folded-cookie'),
                log("error", 'client {"credentials": {\n"example": "PRIVATE-structured"\n}}'),
                log("warn", 'visit //PRIVATE-url-user@other.example.test/v/PRIVATE-url?token=PRIVATE-param'),
                log("error", "failed using Authorization: Basic PRIVATE-basic"),
                log("warn", "hidden <a href='https://PRIVATE-href.example.test'>link</a><!--PRIVATE-comment-->"),
            ],
        });
        expect(markdown).not.toMatch(/PRIVATE-|<strong|<span|<a |<b>/);
        expect(report).toMatchObject({ version: "unknown", site: "unknown", route: "other" });
        expect(report.settings).toEqual({ enableClog: "yes", disabledPlugins: [], customMagnetSourcesCount: 1, filterTitleKeywordsCount: 1, reviewKeywordsCount: 1 });
        expect(report.network).toEqual({
            circuitBreakers: { "api.example.test": { state: "open" } },
            domainStats: { "api.example.test": { count: 5, lastError: "GET [地址已隐藏]" } },
        });
        expect(report.errors[0]).toMatchObject({ message: "连接失败 [地址已隐藏]", details: { transport: "gm-xhr", domain: "edge.example.test" } });
    });

    it("bounds each diagnostic section and keeps the most recent warnings and errors", () => {
        const diagnostics = new DiagnosticsService();
        const entries = Array.from({ length: 150 }, (_, i) => {
            const message = `entry ${i} ${"内容".repeat(10000)}`;
            diagnostics.recordError({ message });
            diagnostics.setFeature(`feature-${i}-${"字".repeat(100)}`, true);
            diagnostics.setContribution(`contribution-${i}-${"字".repeat(100)}`, true);
            diagnostics.updateProvider(`provider-${i}`, { error: message });
            return log("warn", message);
        });
        const domains = Object.fromEntries(entries.map((entry, i) => [`host-${i}.example.test`, { lastError: entry.message }]));
        diagnostics.setNetworkController({ getCircuitBreakerStatus: () => domains, getDomainStats: () => domains });
        const { report, markdown } = diagnostics.buildIssueReport({ logs: entries });
        expect(Buffer.byteLength(markdown)).toBeLessThanOrEqual(32 * 1024);
        for (const list of [report.errors, report.logs]) {
            expect(list.length).toBeGreaterThan(0);
            expect(list.length).toBeLessThanOrEqual(30);
            expect(list.at(-1).message).toMatch(/^entry 149 .*…$/);
            expect(list.every(({ message }) => message.length <= 501)).toBe(true);
        }
        expect(report.omitted).toEqual({ errors: diagnostics.errors.length - report.errors.length, logs: entries.length - report.logs.length });
        expect(markdown).not.toContain("entry 0 ");
    });

    it("counts saved keywords and merges legacy review entries without writing to storage", async () => {
        const values = {
            filter_keyword_title: ["hidden title", "hidden actor"],
            filter_keyword_review: ["shared", "current"],
            review_filter_keyword: ["shared", "legacy"],
        };
        const storage = { get: async key => values[key], set: vi.fn(), remove: vi.fn() };
        await expect(readKeywordCounts(storage)).resolves.toEqual({ filterTitleKeywords: 2, reviewKeywords: 3 });
        expect(storage.set).not.toHaveBeenCalled();
        expect(storage.remove).not.toHaveBeenCalled();
    });
});

it("exports only known JavDB states and the enabled flag", () => {
    const diagnostics = new DiagnosticsService();
    diagnostics.updateProvider("javdb-app", { profile: "android-10944", deviceState: "ready", protocolState: "ok",
        deviceId: "private", uuid: "private", secret: "private", token: "private", account: "private",
        captcha: "private", signature: "private", movieCode: "private", response: "private", error: "private" });
    diagnostics.updateProvider("javdb.movie.related", { activeSource: "web", preferredSource: "app", lastFallback: "web",
        lastCode: "RATE_LIMITED", consecutiveFailures: 1, cooldownUntil: 500, protocolState: "private" });
    const { report, markdown } = diagnostics.buildIssueReport({ settings: { enableJavDbApp: "yes", token: "private" } });
    expect(report.settings.enableJavDbApp).toBe("yes");
    expect(report.providerHealth["javdb-app"]).toEqual({ profile: "android-10944", deviceState: "ready", protocolState: "ok" });
    expect(report.providerHealth["javdb.movie.related"]).toEqual({ activeSource: "web", preferredSource: "app",
        lastFallback: "web", lastCode: "RATE_LIMITED", consecutiveFailures: 1, cooldownUntil: 500 });
    expect(markdown).not.toContain("private");
});

it("shares only recent, allowlisted verification diagnostics across same-tab frames", () => {
    let stored;
    vi.stubGlobal("sessionStorage", { setItem: (_, value) => { stored = value; }, getItem: () => stored });
    try {
        const read = () => new DiagnosticsService().buildIssueReport({}).report.last115Verification;
        record115Verification("SIZE_CONFLICT", true);
        expect(read()).toEqual({ type: "ed2k", code: "SIZE_CONFLICT", at: expect.any(Number) });
        record115Verification("WAIT_SCAN", false, 966, { taskPage: 3, taskPages: 7, taskScan: { head: "private" } });
        expect(read()).toEqual({ type: "magnet", code: "WAIT_SCAN", taskPage: 3, taskPages: 7, at: expect.any(Number), elapsedMs: 966 });
        expect(stored).not.toContain("private");
        record115Verification("TASK_SCAN_INCOMPLETE", false, 1000, { taskPage: 7, taskPages: 3 });
        expect(read()).toEqual({ type: "magnet", code: "TASK_SCAN_INCOMPLETE", at: expect.any(Number), elapsedMs: 1000 });
        stored = JSON.stringify({ code: "private-name", ed2k: true, at: Date.now() });
        expect(read()).toBeUndefined();
        stored = JSON.stringify({ code: "VERIFIED", ed2k: true, at: Date.now() - 1800001 });
        expect(read()).toBeUndefined();
    } finally {
        vi.unstubAllGlobals();
    }
});

it("keeps the last ED2K and magnet results separate when jobs overlap", () => {
    const values = new Map();
    vi.stubGlobal("sessionStorage", { setItem: (k, v) => values.set(k, v), getItem: k => values.get(k) });
    try {
        record115Verification("VERIFIED", false, 3300);
        record115Verification("PARENT_MISSING", true, 24356);
        const { report } = new DiagnosticsService().buildIssueReport({});
        expect(report.last115Magnet.code).toBe("VERIFIED");
        expect(report.last115Ed2k.code).toBe("PARENT_MISSING");
        expect(report.last115Verification).toEqual(report.last115Ed2k);
    } finally { vi.unstubAllGlobals(); }
});

it("allows safe queue/phase/reverify verification fields while stripping identifying values", () => {
    const values = new Map();
    vi.stubGlobal("sessionStorage", { setItem: (k, v) => values.set(k, v), getItem: k => values.get(k) });
    try {
        record115Verification("WAIT_INDEX", false, 45000, {
            phase: "slow",
            queued: 3,
            reverified: true,
            delayMs: 120000,
            indexRetry: 20,
            waitReason: "INDEX_PENDING",
            carNum: "PRIVATE-CAR-123",
            fileName: "PRIVATE-CAR-123.mp4",
            infoHash: "deadbeef0123456789abcdef0123456789abcdef",
            accountId: "PRIVATE-ACCOUNT-999",
        });
        const { report, markdown } = new DiagnosticsService().buildIssueReport({});
        expect(report.last115Magnet).toEqual({
            type: "magnet",
            code: "WAIT_INDEX",
            at: expect.any(Number),
            elapsedMs: 45000,
            waitReason: "INDEX_PENDING",
            indexRetry: 20,
            delayMs: 120000,
            phase: "slow",
            queued: 3,
            reverified: true,
        });
        expect(markdown).not.toMatch(/PRIVATE-CAR-123|PRIVATE-ACCOUNT-999|deadbeef0123456789/);

        record115Verification("VERIFYING", true, 1200, {
            phase: "fast",
            queued: 0,
            reverified: false,
            delayMs: 120001,
            indexRetry: 21,
        });
        const second = new DiagnosticsService().buildIssueReport({}).report.last115Ed2k;
        expect(second).toEqual({
            type: "ed2k",
            code: "VERIFYING",
            at: expect.any(Number),
            elapsedMs: 1200,
            phase: "fast",
            queued: 0,
        });
        expect(second).not.toHaveProperty("reverified");
        expect(second).not.toHaveProperty("delayMs");
        expect(second).not.toHaveProperty("indexRetry");

        values.set("jhs_115_verification_v1", JSON.stringify({
            code: "VERIFIED",
            ed2k: false,
            at: Date.now(),
            phase: "invalid",
            queued: 101,
            reverified: "yes",
            carNum: "INJECTED-CAR",
            fileName: "INJECTED-FILE.mkv",
            infoHash: "INJECTED-HASH",
            accountId: "INJECTED-ACC",
        }));
        const tampered = new DiagnosticsService().buildIssueReport({});
        expect(tampered.report.last115Verification).toEqual({
            type: "magnet",
            code: "VERIFIED",
            at: expect.any(Number),
        });
        expect(tampered.markdown).not.toContain("INJECTED-");
    } finally { vi.unstubAllGlobals(); }
});
