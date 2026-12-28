// @vitest-environment jsdom
import { createBackupFile, parseBackupFile, previewBackupRestore } from "../src/services/portable-backup-service.js";
import { getNowStr } from "../src/core/ui-date-time.js";
import { describe, expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { initializeLoggerRuntime } from "../src/core/logger.js";
import { DiagnosticsService } from "../src/services/diagnostics-service.js";
import { WebDavService } from "../src/services/webdav-service.js";
import { HttpService } from "../src/services/http-service.js";
import { ExternalUrlPolicy } from "../src/services/external-url-policy.js";
import { UserscriptHttpAdapter } from "../src/platform/userscript/userscript-http-adapter.js";

vi.mock("../src/core/credential-crypto.js", () => ({
    decryptPortableBackup: vi.fn(),
    encryptPortableBackup: vi.fn(async value => `encrypted:${value}`),
}));

import { backupDataByWebDav, backupListBtnByWebDav, exportSettingData, importSettingData, openFileListDialog } from "../src/features/settings/setting-backup.js";

const getProfile = async () => ({ url: "https://dav.example", username: "user", password: "secret" });

function createDependencies(overrides = {}) {
    return {
        document: globalThis.document ?? {},
        backup: {
            exportData: vi.fn(async () => ({ records: [1] })),
        },
        utilities: { getNowStr: vi.fn(() => "2026_08_28") },
        notifications: { ok: vi.fn(), error: vi.fn() },
        logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
        domUi: { loading: vi.fn(() => ({ close: vi.fn() })), tableConstructor: null },
        window: { performance: globalThis.performance, setTimeout: vi.fn(), FileReader: class {} },
        jquery: vi.fn(),
        ...overrides,
    };
}

function stalledBackup(method) {
    const scope = new LifecycleScope("manual-backup"), abort = vi.fn(), close = vi.fn();
    const request = vi.fn(options => {
        if (options.method !== method) options.onload({ status: 405, finalUrl: options.url });
        return { abort };
    });
    const http = new HttpService(new UserscriptHttpAdapter(request), new ExternalUrlPolicy({ localOrigins: ["https://dav.example"] }), {
        settings: { snapshot: () => ({ httpTimeout: 1000, httpRetryCount: 10 }) },
    });
    const service = new WebDavService(http);
    service.getProfile = async () => ({ url: "https://dav.example/private-path", username: "private-user", password: "private-secret" });
    const dependencies = createDependencies({ scope, domUi: { loading: () => ({ close }) } });
    const run = () => backupDataByWebDav("private-folder", service, dependencies);
    return { request, abort, close, dependencies, scope, run };
}

describe("manual WebDAV backup failures", () => {
    it.each([
        ["MKCOL", "建目录", 20_000, /创建备份目录超时，尚未上传/],
        ["PUT", "上传", 60_000, /上传超时，结果不明.*查看备份.*核对/],
    ])("explains a stalled %s and keeps only safe stage data in copied logs and issue reports", async (method, stage, timeout, message) => {
        vi.useFakeTimers();
        const fixture = stalledBackup(method);
        const { scope, dependencies, close, abort, request } = fixture;
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            const { clog } = initializeLoggerRuntime(scope);
            dependencies.logger = clog;
            clog.copyText = vi.fn();
            const pending = fixture.run();
            await vi.advanceTimersByTimeAsync(timeout - 1);
            expect(close).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            await pending;
            const last = request.mock.calls.at(-1)[0];
            last.onload({ status: 201, finalUrl: last.url });
            last.ontimeout();
            await vi.runAllTimersAsync();
            expect(request.mock.calls.map(([options]) => options.method)).toEqual(method === "PUT" ? ["MKCOL", "PUT"] : ["MKCOL"]);
            expect(abort).toHaveBeenCalledOnce();
            expect(close).toHaveBeenCalledOnce();
            expect(dependencies.notifications.ok).not.toHaveBeenCalled();
            expect(dependencies.notifications.error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(message));
            expect(dependencies.notifications.error.mock.calls[0][0]).not.toMatch(/账号|授权|密码/);
            const copy = [...clog.container.querySelectorAll("button")].find(button => button.textContent === "复制全部日志");
            copy.click();
            const copied = clog.copyText.mock.calls[0][1];
            const { markdown } = new DiagnosticsService().buildIssueReport({ logs: clog.logs });
            for (const text of [copied, markdown]) {
                expect(text).toContain(`stage=${stage} status=TIMEOUT durationMs=${timeout}`);
                expect(text).toContain(`timeoutMs=${timeout}`);
                if (method === "PUT") expect(text).toContain(`bytes=${last.data.length}`);
                expect(text).not.toMatch(/结构化数据|private-|dav\.example|\.json|encrypted:|Basic |Authorization/);
            }
        } finally {
            scope.dispose();
            consoleError.mockRestore();
            vi.useRealTimers();
        }
    });

    it.each(["MKCOL", "PUT"])("aborts a pending %s when settings close and ignores late completion", async method => {
        vi.useFakeTimers();
        const { run, request, scope, abort, close, dependencies } = stalledBackup(method);
        try {
            const pending = run();
            await vi.advanceTimersByTimeAsync(1);
            scope.dispose();
            const last = request.mock.calls.at(-1)[0];
            last.onload({ status: 201, finalUrl: last.url });
            last.ontimeout();
            await pending;
            expect(abort).toHaveBeenCalledOnce();
            expect(close).toHaveBeenCalledOnce();
            expect(request).toHaveBeenCalledTimes(method === "PUT" ? 2 : 1);
            expect(dependencies.notifications.ok).not.toHaveBeenCalled();
            expect(dependencies.notifications.error).not.toHaveBeenCalled();
            expect(dependencies.logger.error).not.toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);
        } finally { scope.dispose(); vi.useRealTimers(); }
    });

    it.each([
        [403, "AUTH_REQUIRED", /写入权限/],
        [504, "TIMEOUT", /上传超时，结果不明/],
        [503, "HTTP_5XX", /上传结果不明/],
        [0, "INVALID_RESPONSE", /上传结果不明/],
    ])("distinguishes PUT status %i without logging server text", async (status, category, message) => {
        const { run, request, scope, dependencies } = stalledBackup("PUT");
        request.mockImplementation(options => {
            options.onload({ status: options.method === "MKCOL" ? 201 : status, responseText: "private-content", finalUrl: options.url });
        });
        try {
            await run();
            expect(request).toHaveBeenCalledTimes(2);
            expect(dependencies.notifications.error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(message));
            expect(dependencies.logger.error).toHaveBeenCalledWith("[WebDAV备份失败]", expect.stringContaining(`stage=上传 status=${category} `));
            expect(JSON.stringify(dependencies.logger.error.mock.calls)).not.toContain("private-");
        } finally { scope.dispose(); }
    });

    it("drops unexpected stage names, arbitrary uppercase codes, paths and non-numeric measurements", async () => {
        const dependencies = createDependencies();
        const backup = async (_folder, _name, _content, onStage) => {
            onStage({ stage: "PRIVATE_FOLDER", result: "error", durationMs: 1 });
            onStage({ stage: "上传", result: "error", code: "PRIVATE_USER", durationMs: "/private/file.json", bytes: "PRIVATE_PASSWORD", timeoutMs: "signature=PRIVATE" });
            throw Object.assign(new Error("private/file.json?signature=PRIVATE"), { code: "PRIVATE_USER" });
        };
        await backupDataByWebDav("JHS", { getProfile, createClient: () => ({ backup }) }, dependencies);
        expect(dependencies.logger.error).toHaveBeenCalledExactlyOnceWith("[WebDAV备份失败]", "stage=上传 status=UNKNOWN");
        expect(JSON.stringify(Object.values(dependencies.logger).map(mock => mock.mock.calls))).not.toMatch(/private|signature|\.json/i);
    });

    it.each([
        ["delete", "删除", /删除备份超时，结果不明.*核对/],
        ["import", "预览", /下载 WebDAV 备份超时/],
    ])("reports a timed-out %s without copying the target or raw failure", async (action, stage, message) => {
        const scope = new LifecycleScope("file-list");
        const root = document.body.appendChild(document.createElement("section"));
        const dependencies = createDependencies({ scope, utilities: { isMobileMode: () => true, getResponsiveArea: () => [] } });
        const failed = vi.fn().mockRejectedValue(Object.assign(new Error("private.json?signature=PRIVATE"), { code: "TIMEOUT" }));
        const dialog = {
            open(options) { root.innerHTML = options.content; options.success(root); return 1; },
            close: vi.fn(),
            confirm(_label, _options, confirm) { queueMicrotask(() => confirm(2)); return 2; },
        };
        try {
            const file = { name: "private.json", fileId: "private.json", size: 1, createTime: 1 };
            openFileListDialog([file], { deleteFile: failed, getFileContent: failed }, "WebDAV", "JHS", vi.fn(), dialog, dependencies);
            root.querySelector(`[data-backup-action="${action}"]`).click();
            await vi.waitFor(() => expect(dependencies.notifications.error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(message)));
            expect(failed).toHaveBeenCalledOnce();
            expect(dependencies.logger.error).toHaveBeenCalledExactlyOnceWith("[WebDAV备份失败]", expect.stringContaining(`stage=${stage} status=TIMEOUT`));
            expect(JSON.stringify(dependencies.logger.error.mock.calls)).not.toMatch(/private|signature|\.json/i);
        } finally { scope.dispose(); root.remove(); }
    });
});

describe("portable backup files", () => {
    it("encrypts the same JSON used for local restore and compares it with current data", async () => {
        const incoming = { data_version: 4, highlighted_tags: ["first"] }, current = { data_version: 4, highlighted_tags: ["second"] };
        const source = { exportData: async () => incoming };
        const local = await createBackupFile(source);
        const remote = await createBackupFile(source, { encrypted: true });
        expect(remote.content).toBe(`encrypted:${local.content}`);
        const diffData = vi.fn(() => "diff");
        const backup = { exportData: async () => current, diffData };
        expect(await previewBackupRestore(backup, parseBackupFile(local.content), () => true)).toBe("diff");
        expect(diffData).toHaveBeenCalledWith(current, incoming);
    });

    it.each(["null", "[]", "1", "{"])("rejects invalid restore content %s", content => {
        expect(() => parseBackupFile(content)).toThrow();
    });
});

describe("backup loading lifecycle", () => {
    it("shows loading before exporting and keeps it until upload completes", async () => {
        const close = vi.fn(), loading = vi.fn(() => ({ close })), exportData = vi.fn(async () => ({ records: [1] })), backup = vi.fn(async () => {});
        const dependencies = createDependencies({
            backup: {
                exportData,
            },
            domUi: { loading, tableConstructor: null },
        });
        await backupDataByWebDav("JHS", { getProfile, createClient: vi.fn(() => ({ backup })) }, dependencies);
        expect(loading.mock.invocationCallOrder[0]).toBeLessThan(exportData.mock.invocationCallOrder[0]);
        expect(backup.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
    });

    it("records each backup stage and payload size without recording credentials or content", async () => {
        const log = vi.fn(), warn = vi.fn(), close = vi.fn(), backup = vi.fn(async (_folder, _name, content, onStage) => {
            onStage({ stage: "建目录", result: "success", durationMs: 2, timeoutMs: 20_000 });
            onStage({ stage: "上传", result: "success", durationMs: 8, bytes: content.length, timeoutMs: 60_000 });
        });
        const dependencies = createDependencies({
            backup: { exportData: async () => ({ records: ["private-record"] }) },
            utilities: { getNowStr: () => "2026_09_25" },
            notifications: { ok: vi.fn(), error: vi.fn() },
            logger: { log, warn, error: vi.fn() },
            domUi: { loading: () => ({ close }), tableConstructor: null },
        });
        await backupDataByWebDav("JHS", {
            getProfile: async () => ({ url: "https://dav.example/secret", username: "private-user", password: "private-password" }),
            createClient: () => ({ backup }),
        }, dependencies);
        const records = log.mock.calls.map(([, record]) => record);
        expect(records.map(record => record.split(" ")[0])).toEqual(["stage=读取凭据", "stage=导出数据", "stage=加密", "stage=建目录", "stage=上传", "stage=合计"]);
        expect(records.at(-1)).toMatch(/^stage=合计 status=SUCCESS durationMs=\d+ bytes=\d+$/);
        expect(warn).not.toHaveBeenCalled();
        expect(JSON.stringify(log.mock.calls)).not.toMatch(/private-password|private-user|private-record|dav\.example/);
        expect(close).toHaveBeenCalledOnce();
    });

    it("records credential lookup failure and closes loading without uploading", async () => {
        const log = vi.fn(), warn = vi.fn(), error = vi.fn(), close = vi.fn(), backup = vi.fn();
        const dependencies = createDependencies({
            notifications: { ok: vi.fn(), error },
            logger: { log, warn, error: vi.fn() },
            domUi: { loading: () => ({ close }), tableConstructor: null },
        });
        await backupDataByWebDav("JHS", {
            getProfile: async () => { throw Object.assign(new Error("credential lookup failed"), { code: "CREDENTIAL_READ_FAILED" }); },
            createClient: () => ({ backup }),
        }, dependencies);
        expect(dependencies.logger.error).toHaveBeenCalledWith("[WebDAV备份失败]", expect.stringContaining("stage=读取凭据 status=CREDENTIAL_READ_FAILED"));
        expect(warn).toHaveBeenCalledWith("[WebDAV备份]", expect.stringContaining("stage=合计 status=CREDENTIAL_READ_FAILED"));
        expect(error).toHaveBeenCalledOnce();
        expect(backup).not.toHaveBeenCalled();
        expect(close).toHaveBeenCalledOnce();
    });

    it("does not report an uploaded backup as failed when its success notification fails", async () => {
        const backup = vi.fn(async () => {}), error = vi.fn(), close = vi.fn();
        const dependencies = createDependencies({
            notifications: { ok: vi.fn(() => { throw new Error("synthetic notification failure"); }), error },
            domUi: { loading: () => ({ close }), tableConstructor: null },
        });
        await backupDataByWebDav("JHS", { getProfile, createClient: () => ({ backup }) }, dependencies);
        expect(backup).toHaveBeenCalledOnce();
        expect(error).not.toHaveBeenCalled();
        expect(close).toHaveBeenCalledOnce();
    });

    it("does not reject or invite a retry when closing the loading indicator fails after upload", async () => {
        const backup = vi.fn(async () => {}), ok = vi.fn(), error = vi.fn(), warn = vi.fn();
        const dependencies = createDependencies({
            notifications: { ok, error },
            logger: { log: vi.fn(), warn, error: vi.fn() },
            domUi: { loading: () => ({ close: () => { throw new Error("synthetic layer cleanup failure"); } }), tableConstructor: null },
        });
        await expect(backupDataByWebDav("JHS", { getProfile, createClient: () => ({ backup }) }, dependencies)).resolves.toBeUndefined();
        expect(backup).toHaveBeenCalledOnce();
        expect(ok).toHaveBeenCalledWith("已备份数据");
        expect(error).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith("[WebDAV备份] 关闭加载提示失败");
    });

    it("lists WebDAV backups through injected services and releases loading after rendering", async () => {
        const files = [{ name: "backup.json", size: 12, createTime: "2026-09-27", fileId: "id-1" }];
        const close = vi.fn(), getBackupList = vi.fn(async () => files), openList = vi.fn();
        const dependencies = createDependencies({
            notifications: { error: vi.fn() },
            domUi: { loading: vi.fn(() => ({ close })), tableConstructor: null },
        });
        await backupListBtnByWebDav("JHS", openList, {
            getProfile: async () => ({ url: "https://dav.example", username: "user", password: "secret" }),
            createClient: vi.fn(() => ({ getBackupList })),
        }, dependencies);
        expect(getBackupList).toHaveBeenCalledWith("JHS");
        expect(openList).toHaveBeenCalledWith(files, expect.any(Object), "WebDAV");
        expect(close).toHaveBeenCalledOnce();
    });

    it("imports a selected JSON backup using injected document, reader, storage, and UI services", async () => {
        const imported = { records: ["synthetic"] }, diff = { summary: { added: 1 } };
        const input = { remove: vi.fn(), click: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
        let reader;
        class FakeFileReader {
            constructor() { reader = this; }
            readAsText(file) {
                this.result = file.contents;
                this.pending = this.onload?.({ currentTarget: this });
            }
        }
        const close = vi.fn(), preview = vi.fn();
        const dependencies = createDependencies({
            document: { createElement: vi.fn(() => input), body: { appendChild: vi.fn() } },
            backup: { exportData: vi.fn(async () => ({ records: [] })), diffData: vi.fn(async () => diff) },
            domUi: { loading: vi.fn(() => ({ close })), tableConstructor: null },
            window: { performance: globalThis.performance, setTimeout: vi.fn(), clearTimeout: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), FileReader: FakeFileReader },
        });
        await importSettingData(preview, dependencies);
        await input.onchange({ currentTarget: { files: [{ contents: JSON.stringify(imported) }] } });
        await reader.pending;
        expect(preview).toHaveBeenCalledWith(diff, imported, null);
        expect(close).toHaveBeenCalledOnce();
        expect(input.remove).toHaveBeenCalledOnce();
        expect(input.hidden).toBe(true);
        expect(input.addEventListener).toHaveBeenCalledWith("cancel", expect.any(Function), { once: true });
    });

    it("exports data through injected storage and download services", async () => {
        const download = vi.fn(), ok = vi.fn();
        const dependencies = createDependencies({
            backup: { exportData: vi.fn(async () => ({ records: [1] })) },
            utilities: { getNowStr: vi.fn(() => "2026_09_27"), download },
            notifications: { ok, error: vi.fn() },
        });
        await exportSettingData(dependencies);
        expect(download).toHaveBeenCalledWith(JSON.stringify({ records: [1] }), getNowStr("_", "_") + ".json");
        expect(ok).toHaveBeenCalledWith("已导出数据");
    });
});
