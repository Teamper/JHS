// @vitest-environment jsdom

import jquery from "jquery";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { LayerDialogAdapter } from "../src/platform/userscript/layer-dialog-adapter.js";
import { formatInspectionSize, magnetInspectionErrorMessage, openMagnetInspectionDialog } from "../src/ui/detail/magnet-inspection-dialog.js";

const scopes = [];
afterEach(() => {
    while (scopes.length) scopes.pop().dispose();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
});

function deferred() {
    let resolve, reject;
    const promise = new Promise((a, b) => { resolve = a; reject = b; });
    return { promise, resolve, reject };
}

function createDialogHarness() {
    const dialogs = new Map();
    let nextId = 0;
    const layer = {
        open: vi.fn((options) => {
            const id = ++nextId;
            const root = document.createElement("section");
            root.className = "layui-layer";
            root.id = `layui-layer${id}`;
            root.innerHTML = '<div class="layui-layer-title"></div><div class="layui-layer-content"></div>';
            root.querySelector(".layui-layer-title").textContent = String(options.title || "");
            const content = options.content?.jquery ? options.content[0] : options.content;
            if (typeof content === "string") root.querySelector(".layui-layer-content").innerHTML = content;
            else if (content) root.querySelector(".layui-layer-content").append(content);
            document.body.append(root);
            dialogs.set(id, { root, options });
            options.success?.(root, id);
            return id;
        }),
        close: vi.fn((id) => {
            const item = dialogs.get(id);
            if (!item) return;
            dialogs.delete(id);
            item.root.remove();
            item.options.end?.();
        }),
        confirm() {},
        alert() {},
    };
    const openImageViewer = vi.fn();
    const ui = { jquery, setupEscClose: vi.fn(), openImageViewer };
    return { dialog: new LayerDialogAdapter(layer), layer, dialogs, ui, openImageViewer };
}

describe("magnet inspection dialog", () => {
    it("formats sizes and maps error codes accurately", () => {
        expect(formatInspectionSize(512)).toBe("512 B");
        expect(formatInspectionSize(1536)).toBe("1.50 KB");
        expect(formatInspectionSize(2 * 1024 ** 3)).toBe("2 GB");
        expect(formatInspectionSize(null)).toBe("大小未知");
        expect(magnetInspectionErrorMessage({ code: "TIMEOUT" }).retryable).toBe(true);
        expect(magnetInspectionErrorMessage({ code: "NETWORK_ERROR" }).retryable).toBe(true);
        for (const code of ["INVALID_MAGNET", "NOT_FOUND", "RATE_LIMITED", "CIRCUIT_OPEN", "INVALID_RESPONSE", "PARSE_ERROR"]) {
            expect(magnetInspectionErrorMessage({ code }).retryable).toBe(false);
        }
    });

    it("renders loading, safe metadata, screenshot thumbnails and opens image viewer with expected context", async () => {
        const pending = deferred();
        const scope = new LifecycleScope("inspect-dialog");
        scopes.push(scope);
        const h = createDialogHarness();
        const inspect = vi.fn(() => pending.promise);

        openMagnetInspectionDialog({
            document, dialog: h.dialog, ui: h.ui, scope,
            magnet: "magnet:?xt=urn:btih:1111111111111111111111111111111111111111",
            inspect,
        });

        const layerRoot = h.dialogs.get(1).root;
        expect(layerRoot.textContent).toContain("正在验车");

        const unsafeName = 'ABC-123 <img src=x onerror="window.__xss=1">';
        const screenshots = ["https://images.example.test/1.jpg", "https://images.example.test/2.jpg"];
        pending.resolve({
            name: unsafeName,
            type: "video",
            fileType: "mp4",
            sizeBytes: 3 * 1024 ** 3,
            count: 4,
            screenshots,
        });

        await vi.waitFor(() => expect(layerRoot.querySelector(".jhs-magnet-inspection__name")).not.toBeNull());
        expect(layerRoot.querySelector('img[src="x"]')).toBeNull();
        expect(layerRoot.querySelector(".jhs-magnet-inspection__name").textContent).toBe(unsafeName);
        expect(layerRoot.textContent).toContain("video");
        expect(layerRoot.textContent).toContain("mp4");
        expect(layerRoot.textContent).toContain("3 GB");
        expect(layerRoot.textContent).toContain("4 个文件");

        const thumbs = [...layerRoot.querySelectorAll(".jhs-magnet-inspection__thumb")];
        expect(thumbs).toHaveLength(2);
        thumbs[1].click();
        expect(h.openImageViewer).toHaveBeenCalledWith(screenshots[1], {
            images: screenshots,
            initialViewIndex: 1,
            owner: layerRoot,
            trigger: thumbs[1],
            scope,
            imageKind: "photo",
        });
    });

    it("shows empty screenshot copy when screenshots list is empty", async () => {
        const scope = new LifecycleScope("inspect-empty");
        scopes.push(scope);
        const h = createDialogHarness();
        openMagnetInspectionDialog({
            document, dialog: h.dialog, ui: h.ui, scope,
            magnet: "magnet:?xt=urn:btih:2222222222222222222222222222222222222222",
            inspect: async () => ({ name: "No Screens", type: "video", fileType: "mkv", sizeBytes: 1024, count: 1, screenshots: [] }),
        });

        const layerRoot = h.dialogs.get(1).root;
        await vi.waitFor(() => expect(layerRoot.textContent).toContain("暂无截图"));
        expect(layerRoot.querySelectorAll(".jhs-magnet-inspection__thumb")).toHaveLength(0);
    });

    it("offers retry on TIMEOUT/NETWORK_ERROR, hides retry on non-retryable errors, and ignores late responses after close", async () => {
        const h = createDialogHarness();

        const scopeRetry = new LifecycleScope("inspect-retry");
        scopes.push(scopeRetry);
        const inspectRetry = vi.fn()
            .mockRejectedValueOnce(Object.assign(new Error("timed out"), { code: "TIMEOUT" }))
            .mockResolvedValueOnce({ name: "Recovered", type: "video", fileType: "mp4", sizeBytes: 2048, count: 2, screenshots: [] });

        openMagnetInspectionDialog({
            document, dialog: h.dialog, ui: h.ui, scope: scopeRetry,
            magnet: "magnet:?xt=urn:btih:3333333333333333333333333333333333333333",
            inspect: inspectRetry,
        });

        const retryLayer = h.dialogs.get(1).root;
        await vi.waitFor(() => expect(retryLayer.querySelector("button")).not.toBeNull());
        expect(retryLayer.textContent).toContain("超时");
        expect(retryLayer.querySelector("button").textContent).toBe("重试");
        retryLayer.querySelector("button").click();
        await vi.waitFor(() => expect(retryLayer.textContent).toContain("Recovered"));
        expect(inspectRetry).toHaveBeenCalledTimes(2);
        h.dialog.close(1);

        const scopeNonRetry = new LifecycleScope("inspect-non-retry");
        scopes.push(scopeNonRetry);
        openMagnetInspectionDialog({
            document, dialog: h.dialog, ui: h.ui, scope: scopeNonRetry,
            magnet: "bad-magnet",
            inspect: async () => { throw Object.assign(new Error("invalid"), { code: "INVALID_MAGNET" }); },
        });
        const nonRetryLayer = h.dialogs.get(2).root;
        await vi.waitFor(() => expect(nonRetryLayer.textContent).toContain("磁力链接无效"));
        expect(nonRetryLayer.querySelector("button")).toBeNull();
        h.dialog.close(2);

        const late = deferred();
        const scopeLate = new LifecycleScope("inspect-late");
        scopes.push(scopeLate);
        openMagnetInspectionDialog({
            document, dialog: h.dialog, ui: h.ui, scope: scopeLate,
            magnet: "magnet:?xt=urn:btih:4444444444444444444444444444444444444444",
            inspect: () => late.promise,
        });
        h.dialog.close(3);
        expect(scopeLate.disposed).toBe(true);
        late.resolve({ name: "Late", screenshots: [] });
        await Promise.resolve();
        expect(document.querySelector("#layui-layer3")).toBeNull();
    });
});
