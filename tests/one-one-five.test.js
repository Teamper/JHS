// @vitest-environment jsdom
import jquery from "jquery";
import { describe, expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalize115SearchResults } from "../src/integrations/one115/manifest.js";
import { OneOneFiveMatchController } from "../src/features/external-bridge/one-one-five-match-controller.js";
import { format115Size, matches115FileName, normalize115Keyword, preview115Rename } from "../src/features/external-bridge/one-one-five-utils.js";

const mixedMatches = normalize115SearchResults(JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/integrations/one115/mixed-matches.json"), "utf8")));

function createController({ enabled = false, route = "detail", carNum = "ABC-123", searchFiles = vi.fn(async () => []) } = {}) {
    if (!window.IntersectionObserver) {
        window.IntersectionObserver = class {
            constructor(callback) { this.callback = callback; }
            observe() {}
            unobserve() {}
            disconnect() {}
        };
    }
    const settings = new EventTarget();
    let value = enabled;
    settings.snapshot = () => ({ enable115Match: value, oneOneFiveConcurrency: 4, oneOneFiveCacheMinutes: 60 });
    settings.setEnabled = (next) => {
        value = next;
        settings.dispatchEvent(new CustomEvent("settings.changed", { detail: { names: ["enable115Match"] } }));
    };
    const eventListeners = new Map();
    const events = {
        on: (name, listener) => {
            const listeners = eventListeners.get(name) ?? new Set();
            listeners.add(listener);
            eventListeners.set(name, listeners);
            return () => listeners.delete(listener);
        },
        emit: (name, payload) => eventListeners.get(name)?.forEach((listener) => listener(payload)),
    };
    const summary = document.createElement("section");
    document.body.replaceChildren(summary);
    const root = document.createElement("div");
    root.className = "movie-list";
    document.body.append(root);
    const host = {
        readMovieRef: () => ({ carNum, url: location.href }),
        locateDetailSlots: () => ({ summary }),
        locateListRoot: () => root,
    };
    const scope = new LifecycleScope("test-one-one-five");
    const dialog = { open: vi.fn(), close: vi.fn(), confirm: vi.fn((_message, _options, accept) => { queueMicrotask(() => accept(20)); return 20; }) };
    const ui = { jquery, getResponsiveArea: area => area };
    const notifications = { error: vi.fn(), info: vi.fn(), ok: vi.fn(), debug: vi.fn() };
    const offline = {
        searchFiles,
        getPlayUrl: (_provider, match) => `https://115.com/?file=${match.fileId}`,
        getIntegrationHomeUrl: () => "https://115.com/",
        renameFile: vi.fn(async () => ({ success: true, accountId: "1" })),
    };
    const controller = new OneOneFiveMatchController({
        document, window, route, host, offline, settings, events, dialog, ui, notifications, scope,
        diagnostics: { recordError: vi.fn() },
    });
    return { controller, scope, settings, events, root, summary, offline, dialog, ui, notifications };
}

describe("115 domain", () => {
    it("applies list concurrency and cache settings to newly added visible cards", async () => {
        const releases = [];
        const searchFiles = vi.fn(() => new Promise(resolve => releases.push(() => resolve([]))));
        const { controller, scope, settings, root, events } = createController({ route: "list", searchFiles });
        settings.snapshot = () => ({ enable115Match: true, oneOneFiveConcurrency: 2, oneOneFiveCacheMinutes: 7 });
        try {
            controller.start();
            await vi.waitFor(() => expect(controller.observer).not.toBeNull());
            root.innerHTML = [101, 102, 103].map(code =>
                '<div class="item"><div class="video-title"><strong>ABC-' + code + '</strong></div></div>').join("");
            const items = [...root.children];
            events.emit("list-items-added", { items });
            expect(items.every(item => item.dataset.jhs115Observed === "true")).toBe(true);
            controller.observer.callback(items.map(target => ({ target, isIntersecting: true })));
            await vi.waitFor(() => expect(searchFiles).toHaveBeenCalledTimes(2));
            expect(searchFiles).toHaveBeenNthCalledWith(1, "one115", "ABC-101", expect.objectContaining({ ttlMs: 420000 }));
            for (const release of releases.splice(0)) release();
            await vi.waitFor(() => expect(searchFiles).toHaveBeenCalledTimes(3));
            for (const release of releases.splice(0)) release();
            await vi.waitFor(() => expect(root.querySelectorAll(".jhs-115-list-match")).toHaveLength(3));
        } finally { scope.dispose(); }
    });

    it("restores focus after continuation without stealing focus moved during the request", async () => {
        const h = createController(), matching = new LifecycleScope("matching");
        h.controller.lifecycleScope = matching;
        const first = { name: "ABC-123.mp4", fileId: "one", accountId: "1" };
        let resolve;
        h.controller.match = { matchMovie: vi.fn().mockResolvedValueOnce({ matches: [first], complete: false, continuation: { offset: 1000 } }).mockImplementation(() => new Promise(done => { resolve = done; })) };
        await h.controller.mountDetailMatching(matching);
        const more = [...h.summary.querySelectorAll("button")].find(button => button.textContent.includes("继续加载"));
        more.focus();
        const loading = h.controller.mountDetailMatching(matching, { offset: 1000 });
        resolve({ matches: [first], complete: true, continuation: null });
        await loading;
        expect(document.activeElement.textContent).toBe("ABC-123.mp4（0 B）");
        const next = h.controller.mountDetailMatching(matching, { offset: 1000 });
        const elsewhere = document.createElement("button");
        document.body.append(elsewhere); elsewhere.focus();
        resolve({ matches: [first], complete: true, continuation: null });
        await next;
        expect(document.activeElement).toBe(elsewhere);
        matching.dispose(); h.scope.dispose();
    });
    it("normalizes FC2 keywords and sizes", () => {
        expect(normalize115Keyword("FC2-123456")).toBe("123456");
        expect(normalize115Keyword("FC2-PPV-123456")).toBe("123456");
        expect(normalize115Keyword("fc2ppv123456")).toBe("123456");
        expect(format115Size(1024 ** 3)).toBe("1.00 GB");
    });

    it("preserves rename suffixes", () => {
        expect(preview115Rename("old-4K-U.mkv", "abc-1")).toBe("ABC-1-4K-U.mkv");
    });

    it.each([false, "false", "no", 0, "0", null, "invalid"])("disabled 115 value %j owns no matching requests", async value => {
        const { controller, scope, settings, summary } = createController({ enabled: value });
        settings.snapshot = () => ({ enable115Match: value });
        controller.start();
        await vi.waitFor(() => expect(controller.lifecycleScope).toBeNull());
        expect(controller.getRuntimeService("offline").searchFiles).not.toHaveBeenCalled();
        expect(summary.querySelector(".jhs-115-match")).toBeNull();
        scope.dispose();
    });

    it("cancels late detail results on OFF and starts one fresh request on ON", async () => {
        const requests = [];
        const searchFiles = vi.fn((_provider, _keyword, { scope: requestScope }) => new Promise((resolve) => requests.push({ requestScope, resolve })));
        const { controller, scope, settings, summary } = createController({ searchFiles });
        controller.start();
        await vi.waitFor(() => expect(controller.lifecycleScope).toBeNull());
        settings.setEnabled(true);
        await vi.waitFor(() => expect(requests).toHaveLength(1));
        settings.setEnabled(false);
        expect(requests[0].requestScope.signal.aborted).toBe(true);
        requests[0].resolve([{ name: "ABC-123.mp4", fileId: "1" }]);
        await Promise.resolve();
        expect(summary.querySelector(".jhs-115-match")).toBeNull();
        settings.setEnabled(true);
        await vi.waitFor(() => expect(requests).toHaveLength(2));
        requests[1].resolve([]);
        await vi.waitFor(() => expect(summary.querySelector(".jhs-115-match")?.textContent).toBe("115 匹配：未匹配 重试"));
        scope.dispose();
    });

    it("renders multi-match links as inert text plus validated HTTPS anchors", async () => {
        const searchFiles = vi.fn(async () => [{ name: "ABC-123 <img src=x onerror=alert(1)>.mp4", fileId: "1" }, { name: "ABC-123-CD2.mp4", fileId: "2" }]);
        const { controller, scope, settings, root, dialog } = createController({ route: "list", enabled: true, searchFiles });
        const item = document.createElement("div");
        item.className = "item";
        item.innerHTML = '<div class="video-title"><strong>ABC-123</strong></div>';
        root.append(item);
        controller.start();
        await vi.waitFor(() => expect(controller.observer).not.toBeNull());
        const observer = controller.observer;
        observer.callback([{ target: item, isIntersecting: true }]);
        await new Promise((resolve) => setTimeout(resolve, 70));
        await vi.waitFor(() => expect(item.querySelector(".jhs-115-list-match")).not.toBeNull());
        item.querySelector(".jhs-115-list-match").click();
        expect(dialog.open).toHaveBeenCalledOnce();
        const modalContent = dialog.open.mock.calls[0][0].content;
        const modalHtml = modalContent?.jquery ? modalContent[0].outerHTML : String(modalContent);
        expect(modalHtml).not.toContain("<img src=x");
        expect(modalHtml).toContain("&lt;img src=x");
        expect(modalHtml).toContain("rel=\"noopener noreferrer\"");
        settings.setEnabled(false);
        scope.dispose();
    });
});

describe("115 complete movie identity matching", () => {
    it.each(["START-657.mp4", "start_657.mkv", "START657.mp4", "ＳＴＡＲＴ－６５７.mp4", "标题 START 657-C.mp4", "START-657-4K-H265.mp4", "START-657-CD1.mp4", "START-657-CD12.mp4", "START-657 普通标题.mp4"])("accepts equivalent complete filenames: %s", name => {
        expect(matches115FileName(name, "START-657")).toBe(true);
    });
    it.each(["START-651.mp4", "START-6570.mp4", "START-0657.mp4", "XSTART-657.mp4", "START-657X.mp4", "START-657_START-651.mp4", "START-657 ABC123.mp4", "unknown.mp4", "657.mp4", ""])("rejects unrelated or conflicting filenames: %s", name => {
        expect(matches115FileName(name, "START-657")).toBe(false);
    });
    it.each(["FC2-1234567.mp4", "FC2-PPV-1234567.mp4", "fc2ppv1234567.mp4", "FC2_PPV_1234567-CD1.mp4", "1234567.mp4", "1234567-C.mp4"])("accepts FC2 aliases and standalone numbers: %s", name => {
        for (const target of ["FC2-1234567", "FC2-PPV-1234567"]) expect(matches115FileName(name, target)).toBe(true);
    });
    it.each(["12345670.mp4", "91234567.mp4", "ABC-1234567.mp4", "ABC1234567.mp4", "010123-1234567.mp4", "FC2-1234568.mp4", "FC2-1234567_FC2-7654321.mp4", "1234567_7654321.mp4"])("rejects ambiguous FC2 numeric evidence: %s", name => {
        expect(matches115FileName(name, "FC2-1234567")).toBe(false);
    });
    it.each([null, undefined, "", "START", "FC2", "FC2-PPV", "unknown", "ABC.*123"])("rejects incomplete target %s", target => {
        expect(matches115FileName("START-657.mp4", target)).toBe(false);
    });
    it("handles invalid names and preserves complex numeric identities", () => {
        expect(matches115FileName(null, "START-657")).toBe(false);
        expect(matches115FileName("010123_001.mp4", "010123-001")).toBe(true);
        expect(matches115FileName("1PONDO-010123_001.mp4", "1PONDO-010123-001")).toBe(true);
        expect(matches115FileName("T28-123.mp4", "T28-123")).toBe(true);
        expect(matches115FileName("T28-123_T28-124.mp4", "T28-123")).toBe(false);
    });
    it.each(["detail", "list"])("only exposes filtered candidates on %s", async route => {
        const searchFiles = vi.fn(async () => mixedMatches);
        const { controller, scope, root, summary, dialog, offline } = createController({ route, enabled: true, carNum: "START-657", searchFiles });
        const item = document.createElement("div");
        item.className = "item";
        item.innerHTML = '<div class="video-title"><strong>START-657</strong></div>';
        root.append(item);
        try {
            controller.start();
            if (route === "list") {
                await vi.waitFor(() => expect(controller.observer).not.toBeNull());
                await controller.matchCard(item, controller.lifecycleScope);
                expect(item.querySelector(".jhs-115-list-match").textContent).toBe("115 匹配2个");
                item.querySelector(".jhs-115-list-match").click();
                const modalContent = dialog.open.mock.calls[0][0].content;
                const modalHtml = modalContent?.jquery ? modalContent[0].outerHTML : String(modalContent);
                expect(modalHtml).toContain("file=correct-c");
                expect(modalHtml).not.toContain("wrong-");
            } else {
                await vi.waitFor(() => expect(summary.querySelectorAll(".jhs-115-match-row")).toHaveLength(2));
                expect([...summary.querySelectorAll("a")].map(link => link.textContent)).toEqual(["start_657-C.mp4（0 B）", "START657-CD2.mkv（0 B）"]);
                expect(summary.querySelectorAll(".jhs-115-rename")).toHaveLength(2);
                summary.querySelector(".jhs-115-rename").click();
                await vi.waitFor(() => expect(offline.renameFile).toHaveBeenCalledWith("one115", "correct-c", expect.any(String), expect.any(Object)));
                expect(summary.innerHTML).not.toContain("wrong-");
            }
            expect(searchFiles).toHaveBeenCalledWith("one115", "START-657", expect.any(Object));
            expect(mixedMatches).toHaveLength(8);
        } finally { scope.dispose(); }
    });
    it("opens the list match panel for one non-playable file", async () => {
        const match = { ...mixedMatches.find(file => file.fileId === "correct-c"), name: "START-657.nfo" };
        const { controller, scope, root, dialog, offline } = createController({ route: "list", enabled: true, carNum: "START-657", searchFiles: async () => [match] });
        root.innerHTML = '<div class="item"><div class="video-title"><strong>START-657</strong></div></div>';
        offline.getPlayUrl = () => null;
        try {
            controller.start();
            await vi.waitFor(() => expect(controller.observer).not.toBeNull());
            await controller.matchCard(root.firstElementChild, controller.lifecycleScope);
            root.querySelector(".jhs-115-list-match").click();
            const modalContent = dialog.open.mock.calls[0][0].content;
            const modalHtml = modalContent?.jquery ? modalContent[0].outerHTML : String(modalContent);
            expect(modalHtml).toContain("START-657.nfo · 不可播放");
        } finally { scope.dispose(); }
    });

    it("serializes rename for the same file and updates non-playable text", async () => {
        const { controller, scope, offline, dialog } = createController();
        const match = { name: "start_657.nfo", fileId: "metadata", accountId: "1", size: 0 };
        const first = controller.createRenameButton(match, "START-657", scope);
        const second = controller.createRenameButton({ ...match }, "START-657", scope);
        const row = document.createElement("div");
        row.dataset.jhs115FileId = match.fileId;
        row.innerHTML = '<span class="jhs-115-match-filename">start_657.nfo</span>';
        row.append(first, second); document.body.append(row);
        let finish;
        offline.renameFile.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        try {
            first.click(); second.click();
            expect(dialog.confirm).toHaveBeenCalledOnce();
            await vi.waitFor(() => expect(offline.renameFile).toHaveBeenCalledOnce());
            expect(first.getAttribute("aria-busy")).toBe("true");
            finish();
            await vi.waitFor(() => expect(row.querySelector("span").textContent).toBe("START-657.nfo（0 B） · 不可播放"));
            expect(first.disabled).toBe(false);
        } finally { scope.dispose(); }
    });

    it.each(["AUTH_REQUIRED", "LOGIN_REQUIRED"])("stops a single batch rename at %s", async code => {
        const { controller, scope, offline, dialog, summary } = createController({ enabled: true });
        const trigger = document.createElement("button");
        summary.append(trigger);
        const matches = ["first", "second"].map((fileId, i) => ({ fileId, accountId: "1", name: `start_657-${i + 1}.mp4`, size: 0 }));
        offline.renameFile.mockRejectedValueOnce(Object.assign(new Error("expired"), { code }));
        try {
            controller.start();
            controller.openRenamePreview(matches, "START-657", trigger, controller.lifecycleScope);
            controller.openRenamePreview(matches, "START-657", trigger, controller.lifecycleScope);
            expect(dialog.open).toHaveBeenCalledOnce();
            const root = document.querySelector(".jhs-115-rename-preview");
            const submit = [...root.querySelectorAll("button")].find(button => button.textContent === "确认重命名所选（2）");
            expect(submit.disabled).toBe(false);
            submit.click(); submit.click();
            await vi.waitFor(() => expect(root.textContent).toContain("成功 0 · 失败 1 · 未开始 1"));
            expect(offline.renameFile).toHaveBeenCalledTimes(1);
            expect(root.textContent).toContain("请核对 115 账号后重新匹配");
        } finally { scope.dispose(); }
    });

    it("uses the first verified account for the rest of a batch from live search results", async () => {
        const { controller, scope, offline, summary } = createController({ enabled: true });
        const trigger = document.createElement("button");
        summary.append(trigger);
        const matches = ["1", "2"].map(fileId => ({ fileId, name: `start_657-${fileId}.mp4`, size: 0 }));
        try {
            controller.start();
            controller.openRenamePreview(matches, "START-657", trigger, controller.lifecycleScope);
            const dialog = document.querySelector(".jhs-115-rename-preview");
            const submit = [...dialog.querySelectorAll("button")].find(button => button.textContent === "确认重命名所选（2）");
            submit.click();
            await vi.waitFor(() => expect(dialog.textContent).toContain("成功 2 · 失败 0"));
            expect(offline.renameFile.mock.calls.map(([, , , { expectedAccountId, expectedName }]) => [expectedAccountId, expectedName])).toEqual([
                [undefined, "start_657-1.mp4"], ["1", "start_657-2.mp4"],
            ]);
        } finally { scope.dispose(); }
    });

    it.each(["detail", "list"])("keeps the no-match retry on %s after excluding every candidate", async route => {
        const searchFiles = vi.fn(async () => mixedMatches.slice(0, 5));
        const { controller, scope, summary, root } = createController({ route, enabled: true, carNum: "START-657", searchFiles });
        const item = document.createElement("div");
        item.innerHTML = '<div class="video-title"><strong>START-657</strong></div>';
        root.append(item);
        try {
            controller.start();
            if (route === "list") {
                await vi.waitFor(() => expect(controller.observer).not.toBeNull());
                await controller.matchCard(item, controller.lifecycleScope);
                const retry = item.querySelector(".jhs-115-list-match");
                expect(retry.textContent).toBe("115 未匹配");
                retry.click();
                await vi.waitFor(() => expect(searchFiles).toHaveBeenCalledTimes(2));
                expect(searchFiles.mock.calls[1][2].force).toBe(true);
            } else {
                await vi.waitFor(() => expect(summary.textContent).toContain("未匹配 重试"));
                expect(summary.querySelector("button")).not.toBeNull();
                expect(summary.querySelectorAll("a,.jhs-115-rename")).toHaveLength(0);
            }
        } finally { scope.dispose(); }
    });
});

it("focuses the replacement card badge when disabling the focused retry blurs it", async () => {
    const { controller, scope, root } = createController({ route: "list", enabled: true });
    controller.start();
    await vi.waitFor(() => expect(controller.lifecycleScope).not.toBeNull());
    root.innerHTML = '<div class="item"><div class="video-title"><strong>ABC-123</strong><button class="jhs-115-list-match">重试</button></div></div>';
    const item = root.firstElementChild, trigger = item.querySelector("button"), setAttribute = trigger.setAttribute.bind(trigger);
    trigger.setAttribute = (name, value) => {
        setAttribute(name, value);
        if (name === "disabled") trigger.blur();
    };
    trigger.focus();
    await controller.matchCard(item, controller.lifecycleScope, true, null, trigger);
    expect(trigger.isConnected).toBe(false);
    expect(document.activeElement).toBe(item.querySelector("button"));
    expect(document.activeElement.textContent).toBe("115 未匹配");
    scope.dispose();
});

it("unlocks a single rename if opening its confirmation throws", async () => {
    const { controller, scope, summary, offline, dialog, notifications } = createController();
    const trigger = document.createElement("button"), match = { fileId: "1", name: "old.mp4" };
    summary.append(trigger);
    dialog.confirm.mockImplementationOnce(() => { throw new Error("layer unavailable"); });
    controller.renameWithPreview(trigger, match, "ABC-123", scope);
    expect(trigger.disabled).toBe(false);
    expect(notifications.error).toHaveBeenCalledWith("无法打开重命名确认，请重试");
    controller.renameWithPreview(trigger, match, "ABC-123", scope);
    await vi.waitFor(() => expect(offline.renameFile).toHaveBeenCalledOnce());
    expect(trigger.disabled).toBe(false);
    scope.dispose();
});

it("releases the rename reservation when the trigger detaches before confirmation executes", async () => {
    const { controller, scope, summary, offline, dialog } = createController();
    const match = { fileId: "detached-1", name: "old.mp4" };
    const trigger = document.createElement("button");
    summary.append(trigger);
    let acceptConfirm;
    let endConfirm;
    dialog.confirm.mockImplementationOnce((_message, options, accept) => {
        acceptConfirm = accept;
        endConfirm = options.end;
        return 42;
    });
    dialog.close.mockImplementationOnce(() => { endConfirm?.(); });

    controller.renameWithPreview(trigger, match, "ABC-123", scope);
    expect(controller.match.activeRenames.has("detached-1")).toBe(true);
    trigger.remove();
    await acceptConfirm(42);
    expect(offline.renameFile).not.toHaveBeenCalled();
    expect(controller.match.activeRenames.has("detached-1")).toBe(false);
    expect(trigger.disabled).toBe(false);

    // A fresh rename button for the same file can acquire the lock and finish.
    const nextTrigger = document.createElement("button");
    summary.append(nextTrigger);
    controller.renameWithPreview(nextTrigger, match, "ABC-123", scope);
    await vi.waitFor(() => expect(offline.renameFile).toHaveBeenCalledOnce());
    expect(controller.match.activeRenames.has("detached-1")).toBe(false);
    scope.dispose();
});

it("performs debounced directed refresh on verified update without calling configureMatching", async () => {
    vi.useFakeTimers();
    try {
        const h = createController({ route: "detail", enabled: true, carNum: "ABC-123" });
        let listener;
        h.offline.onVerificationUpdate = vi.fn((cb) => { listener = cb; return () => {}; });
        h.match = { matchMovie: vi.fn(async () => ({ matches: [{ fileId: "1", name: "ABC-123.mp4", size: 100 }], complete: true })), invalidate: vi.fn(), clear: vi.fn() };
        h.controller.match = h.match;
        h.controller.start();
        await vi.waitFor(() => expect(h.match.matchMovie).toHaveBeenCalledTimes(1));
        const configureSpy = vi.spyOn(h.controller, "configureMatching");
        listener({ status: "verified", carNum: "OTHER-999" });
        listener({ status: "verified", carNum: "ABC-123" });
        listener({ status: "verified", carNum: "ABC-123" });
        vi.advanceTimersByTime(360);
        await vi.waitFor(() => expect(h.match.matchMovie).toHaveBeenCalledTimes(2));
        expect(h.match.invalidate).toHaveBeenCalledWith("ABC-123");
        expect(configureSpy).not.toHaveBeenCalled();
        h.scope.dispose();
    } finally {
        vi.useRealTimers();
    }
});

it("detects batch rename collisions and pauses list polling after AUTH_REQUIRED", async () => {
    const h = createController({ route: "list", enabled: true, searchFiles: vi.fn(async () => { throw Object.assign(new Error("unauth"), { code: "AUTH_REQUIRED" }); }) });
    const card1 = document.createElement("div"); card1.className = "movie-box"; card1.innerHTML = '<div class="photo-info"><span><date>ABC-101</date></span></div>';
    const card2 = document.createElement("div"); card2.className = "movie-box"; card2.innerHTML = '<div class="photo-info"><span><date>ABC-102</date></span></div>';
    h.root.append(card1, card2);
    h.controller.start();
    await vi.waitFor(() => expect(h.controller.lifecycleScope).not.toBeNull());
    await h.controller.matchCard(card1, h.controller.lifecycleScope);
    expect(card1.querySelector(".jhs-115-list-match")?.textContent).toBe("115 未登录");
    await h.controller.matchCard(card2, h.controller.lifecycleScope);
    expect(card2.querySelector(".jhs-115-list-match")?.textContent).toBe("115 未登录");
    expect(h.offline.searchFiles).toHaveBeenCalledTimes(1);

    const trigger = document.createElement("button");
    h.summary.append(trigger);
    h.controller.openRenamePreview([
        { fileId: "a", accountId: "1", folderId: "10", name: "abc-123.mp4", size: 1 },
        { fileId: "b", accountId: "1", folderId: "10", name: "ABC_123.mp4", size: 1 },
    ], "ABC-123", trigger, h.controller.lifecycleScope);
    const preview = document.querySelector(".jhs-115-rename-preview");
    expect(preview.textContent).toContain("冲突");
    expect([...preview.querySelectorAll('input[type="checkbox"]')].every(cb => cb.disabled && !cb.checked)).toBe(true);
    expect(preview.querySelector(".jhs-btn--primary").disabled).toBe(true);
    h.scope.dispose();
});
