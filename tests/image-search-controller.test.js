// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { ImageSearchController } from "../src/features/identity/image-search-controller.js";

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

function createController({ resolve = vi.fn(async () => ({ imageUrl: "https://imgur.com/image", targets: [
    { id: "google", name: "Google", url: "https://lens.google.com/search", iconUrl: "https://google.com/favicon.ico" },
    { id: "yandex", name: "Yandex", url: "https://yandex.ru/search", iconUrl: "https://yandex.ru/favicon.ico" },
] })), selections = "{}" } = {}) {
    let activeDialog = null;
    let nextId = 1;
    const dialog = {
        open: vi.fn((options) => {
            const layerRoot = document.createElement("div");
            layerRoot.className = "layui-layer";
            layerRoot.innerHTML = options.content;
            document.body.append(layerRoot);
            activeDialog = { id: nextId++, options, layerRoot };
            options.success(layerRoot, activeDialog.id);
            return activeDialog.id;
        }),
        close: vi.fn((id) => {
            if (activeDialog?.id !== id) return;
            const closed = activeDialog;
            activeDialog = null;
            closed.options.end();
            closed.layerRoot.remove();
        }),
        get active() { return activeDialog; },
    };
    const local = new Map([["jhs_selectedSites", selections]]);
    const storage = {
        getLocal: vi.fn((key) => local.get(key) ?? null),
        setLocal: vi.fn((key, value) => local.set(key, value)),
    };
    const notifications = { info: vi.fn(), error: vi.fn() };
    const settings = { snapshot: vi.fn(() => ({ mobileMode: "off" })) };
    const featureScope = new LifecycleScope("feature:identity");
    const controller = new ImageSearchController({
        document, window, dialog, storage, imageSearch: { resolve }, notifications, settings,
    });
    controller.start(featureScope);
    return { controller, featureScope, dialog, storage, notifications, settings, resolve, local };
}

function pasteText(text, target = document) {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { items: [], getData: () => text } });
    target.dispatchEvent(event);
    return event;
}

describe("ImageSearchController", () => {
    it("preserves URL search, remembered site choices, safe target text, and selected open-all behavior", async () => {
        const loaded = createController({ selections: JSON.stringify({ Yandex: false }) });
        loaded.controller.open();
        const input = document.querySelector('[data-role="image-url"]');
        const event = pasteText("https://example.com/poster.jpg", input);
        expect(event.defaultPrevented).toBe(true);
        expect(input.value).toBe("https://example.com/poster.jpg");
        expect(document.querySelector('[data-role="preview-image"]').src).toBe("https://example.com/poster.jpg");
        document.querySelector('[data-action="search"]').click();
        await vi.waitFor(() => expect(document.querySelectorAll('[data-role="targets"] .jhs-image-search__target')).toHaveLength(2));

        const checkboxes = document.querySelectorAll('[data-role="targets"] input[type="checkbox"]');
        expect(checkboxes[0].checked).toBe(true);
        expect(checkboxes[1].checked).toBe(false);
        checkboxes[0].checked = false;
        checkboxes[0].dispatchEvent(new Event("change", { bubbles: true }));
        expect(JSON.parse(loaded.local.get("jhs_selectedSites"))).toMatchObject({ Google: false, Yandex: false });

        loaded.resolve.mockResolvedValueOnce({ imageUrl: "https://imgur.com/image", targets: [
            { id: "unsafe-label", name: "<b>plain text</b>", url: "https://lens.google.com/search", iconUrl: "https://google.com/favicon.ico" },
            { id: "yandex", name: "Yandex", url: "https://yandex.ru/search", iconUrl: "https://yandex.ru/favicon.ico" },
        ] });
        document.querySelector('[data-role="image-url"]').value = "https://example.com/poster-2.jpg";
        document.querySelector('[data-role="image-url"]').dispatchEvent(new Event("change", { bubbles: true }));
        document.querySelector('[data-action="search"]').click();
        await vi.waitFor(() => expect(document.querySelector('[data-role="targets"]')?.textContent).toContain("<b>plain text</b>"));
        expect(document.querySelector('[data-role="targets"] b')).toBeNull();

        const opened = vi.spyOn(window, "open").mockReturnValue(null);
        const checkboxesAfterSearch = document.querySelectorAll('[data-role="targets"] input[type="checkbox"]');
        checkboxesAfterSearch[0].checked = false;
        checkboxesAfterSearch[1].checked = false;
        document.querySelector('[data-action="open-all"]').click();
        expect(opened).not.toHaveBeenCalled();
        expect(loaded.notifications.info).toHaveBeenCalledWith("请先选择识图网站");
        checkboxesAfterSearch[0].checked = true;
        document.querySelector('[data-action="open-all"]').click();
        expect(opened).toHaveBeenCalledTimes(1);
        expect(opened).toHaveBeenCalledWith("https://lens.google.com/search", "_blank", "noopener");

        loaded.featureScope.dispose();
        expect(loaded.dialog.active).toBeNull();
        expect(document.querySelector(".jhs-image-search")).toBeNull();
    });

    it("starts a replacement image search immediately and ignores the previous result", async () => {
        let finishFirst;
        const resolve = vi.fn().mockImplementationOnce(() => new Promise(done => { finishFirst = done; }))
            .mockResolvedValue({ targets: [{ id: "new", name: "New", url: "https://example.test/new", iconUrl: "https://example.test/icon" }] });
        const loaded = createController({ resolve });
        loaded.controller.open();
        pasteText("https://example.test/old.jpg");
        const button = document.querySelector('[data-action="search"]');
        button.click();
        const oldScope = loaded.controller.session.requestScope;
        loaded.controller.handleImageFile(new File(["fixture"], "new.png", { type: "image/png" }));
        await vi.waitFor(() => expect(resolve).toHaveBeenCalledTimes(2));
        expect(oldScope.disposed).toBe(true);
        expect(button.disabled).toBe(false);
        finishFirst({ targets: [{ id: "old", name: "Old", url: "https://example.test/old", iconUrl: "https://example.test/icon" }] });
        await Promise.resolve();
        expect(document.querySelector('[data-role="targets"]').textContent).toBe("New");
        loaded.featureScope.dispose();
    });

    it("rejects non-HTTP image URLs before preview and keeps upload selection functional", async () => {
        const loaded = createController();
        loaded.controller.open();
        const input = document.querySelector('[data-role="image-url"]');
        input.value = "javascript:alert(1)";
        input.dispatchEvent(new Event("change", { bubbles: true }));
        expect(document.querySelector('[data-role="preview"]').hidden).toBe(true);
        expect(loaded.notifications.info).toHaveBeenCalledWith("请输入有效的图片链接");
        expect(loaded.resolve).not.toHaveBeenCalled();

        const file = new File(["synthetic image"], "poster.png", { type: "image/png" });
        loaded.controller.handleImageFile(file);
        await vi.waitFor(() => expect(loaded.resolve).toHaveBeenCalledOnce());
        expect(loaded.resolve.mock.calls[0][0]).toMatch(/^data:image\/png;base64,/);
        expect(loaded.notifications.info).toHaveBeenCalledWith("正在上传图片…");
        loaded.controller.close();
        expect(loaded.dialog.active).toBeNull();
    });

    it("does not render a late response after its dialog closes and releases the request scope", async () => {
        let finishRequest;
        const resolve = vi.fn(() => new Promise((resolvePromise) => { finishRequest = resolvePromise; }));
        const loaded = createController({ resolve });
        loaded.controller.open();
        pasteText("https://example.com/poster.jpg");
        document.querySelector('[data-action="search"]').click();
        expect(resolve).toHaveBeenCalledOnce();
        const requestScope = loaded.controller.session.requestScope;
        loaded.controller.close();
        expect(requestScope.disposed).toBe(true);
        finishRequest({ imageUrl: "https://imgur.com/image", targets: [{ id: "late", name: "Late", url: "https://example.com", iconUrl: "https://example.com/icon.png" }] });
        await Promise.resolve();
        expect(document.querySelector(".jhs-image-search")).toBeNull();
        expect(loaded.notifications.error).not.toHaveBeenCalled();
    });

    it("uses the shared responsive form shell and submits a URL with Enter", async () => {
        const loaded = createController();
        loaded.controller.open();
        expect(loaded.dialog.open.mock.calls[0][0]).toMatchObject({ ui: { size: "form", body: "scroll" }, scrollbar: false });
        const input = document.querySelector('[data-role="image-url"]');
        input.value = "https://example.com/image.png";
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await vi.waitFor(() => expect(loaded.resolve).toHaveBeenCalled());
        loaded.controller.close();
    });
});
