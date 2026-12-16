import { readFileSync } from "node:fs";
// @vitest-environment jsdom
import jquery from "jquery";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { JavBusPreviewController } from "../src/features/detail/javbus-preview-controller.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { LayerDialogAdapter } from "../src/platform/userscript/layer-dialog-adapter.js";

const scopes = [];
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
function holdMetadataOnLoad(media) {
    let readyState = 2;
    Object.defineProperty(media, "readyState", { get: () => readyState });
    media.load.mockImplementation(() => { readyState = 0; media.currentTime = 0; });
    return value => { readyState = value; };
}
beforeEach(() => {
    document.body.innerHTML = '<div id="gallery"><div class="sample-box"><div class="photo-frame"><img></div></div></div><button id="outside">背景</button>';
    vi.stubGlobal("clog", { debug() {}, warn() {}, error() {} });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(2);
});
afterEach(async () => { scopes.forEach(scope => scope.dispose()); scopes.length = 0; await flush(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });
function harness({ pendingSource = null, realLayer = false, startupReady = false } = {}) {
    const scope = new LifecycleScope("bus-owner"); scopes.push(scope);
    const settings = new EventTarget(), values = { enablePreviewVideo: "yes", enableLoadPreviewVideo: "yes", videoQuality: "hhb", videoMuted: true };
    settings.snapshot = () => values;
    settings.set = vi.fn(async (name, value) => { values[name] = value; settings.dispatchEvent(new CustomEvent("settings.changed", { detail: { names: [name] } })); });
    const dialogs = new Map(); let nextId = 0;
    let layer = {
        open: vi.fn(options => {
            const id = ++nextId, root = document.createElement("section");
            root.className = "layui-layer"; root.id = `layui-layer${id}`;
            root.innerHTML = '<div class="layui-layer-title">视频预览</div><div class="layui-layer-content"></div>';
            root.querySelector(".layui-layer-content").innerHTML = options.content; document.body.append(root);
            dialogs.set(id, { root, options }); options.success?.(root, id); return id;
        }),
        close: vi.fn(id => {
            const item = dialogs.get(id); if (!item) return;
            dialogs.delete(id); jquery(item.root).remove(); item.options.end?.();
        }), confirm() {}, alert() {},
    };
    if (realLayer) {
        vi.stubGlobal("jQuery", jquery);
        const script = document.createElement("script"); script.src = "https://example.test/layer.js"; document.body.append(script);
        window.eval(readFileSync(join(import.meta.dirname, "browser/fixtures/layer-runtime/layer-1.0.9.min.js"), "utf8"));
        script.remove();
        layer = window.layer;
    }
    const sources = { hhb: "https://example.test/720.mp4", mhb: "https://example.test/480.mp4" };
    const storage = { getLocal: () => pendingSource ? null : JSON.stringify({ "ABC-123": sources }), setLocal: vi.fn() };
    const movie = { preview: vi.fn(() => pendingSource.promise) }, notifications = { error: vi.fn(), info: vi.fn() };
    let ready;
    const owner = new JavBusPreviewController({
        document, window, scope, route: "detail",
        hostAdapter: { site: "javbus", locateNativeGallery: () => document.querySelector("#gallery"), readMovieRef: () => ({ carNum: "ABC-123" }) },
        settings, storage, movie, dialog: new LayerDialogAdapter(layer),
        isStartupReady: () => startupReady,
        events: { on: (_name, callback) => { ready = callback; return () => {}; } },
        ui: { jquery, notifications, getResponsiveArea: area => area, setupEscClose: vi.fn() }, diagnostics: { recordError: vi.fn() },
    });
    owner.start(); ready?.();
    return { owner, scope, settings, dialogs, layer, movie, notifications };
}

it("uses dialog focus and nested scroll ownership while preserving the player across close and reopen", async () => {
    const h = harness(), trigger = document.querySelector(".preview-video-container");
    trigger.focus(); await h.owner.handleVideo();
    const media = document.querySelector("#preview-video"), first = h.dialogs.get(1);
    expect(first.root.getAttribute("role")).toBe("dialog");
    expect(document.activeElement).toBe(media);
    expect(document.body.style.overflow).toBe("hidden");
    document.querySelector("#outside").focus(); expect(first.root.contains(document.activeElement)).toBe(true);
    media.currentTime = 17; media.muted = false; media.dispatchEvent(new Event("volumechange"));
    document.querySelector('[data-quality="mhb"]').click(); await flush();
    expect(document.querySelector('[data-quality="mhb"]').getAttribute("aria-pressed")).toBe("true");
    h.layer.close(1);
    expect(h.owner.session).toBeNull(); expect(document.activeElement).toBe(trigger);
    expect(document.body.style.overflow).toBe("");
    expect(media.isConnected).toBe(false); expect(media.pause).toHaveBeenCalled();
    await h.owner.handleVideo();
    expect(document.querySelector("#preview-video")).toBe(media);
    expect(media.currentTime).toBe(17); expect(media.muted).toBe(false);
    // Native player listeners survive vendor removal of the first dialog.
    document.querySelector('[data-quality="hhb"]').click(); await flush();
    expect(document.querySelector('[data-quality="hhb"]').getAttribute("aria-pressed")).toBe("true");
    expect(media.querySelector("source").src).toBe("https://example.test/720.mp4");
    first.options.end(); expect(h.dialogs.size).toBe(1);
    await h.settings.set("enablePreviewVideo", "no");
    expect(h.dialogs.size).toBe(0); expect(h.owner.player).toBeNull();
    expect(document.body.style.overflow).toBe("");
});

it.each(["resolve", "reject"])("discards a late media play %s after closing without replay or feedback", async settle => {
    const h = harness(), pending = deferred();
    HTMLMediaElement.prototype.play.mockReturnValue(pending.promise);
    const task = h.owner.handleVideo(); await vi.waitFor(() => expect(h.dialogs.size).toBe(1));
    const media = document.querySelector("#preview-video"); h.layer.close(1);
    const pauses = media.pause.mock.calls.length;
    pending[settle](settle === "reject" ? new Error("late decoder failure") : undefined); await task;
    expect(media.pause.mock.calls.length).toBeGreaterThan(pauses);
    expect(h.dialogs.size).toBe(0); expect(h.notifications.error).not.toHaveBeenCalled();
});

it("does not let a closed quality request alter a newly reopened player's selection", async () => {
    const h = harness(); await h.owner.handleVideo();
    const pending = deferred(); HTMLMediaElement.prototype.play.mockReturnValueOnce(pending.promise);
    const oldChoice = document.querySelector('[data-quality="mhb"]'); oldChoice.click();
    await vi.waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2));
    h.owner.closeVideoModal(); await h.owner.handleVideo();
    expect(h.owner.qualityTime).toBeNull();
    expect(document.querySelector("#preview-video source").src).toBe("https://example.test/720.mp4");
    expect(oldChoice.getAttribute("aria-pressed")).toBe("false");
    oldChoice.click(); await flush();
    pending.resolve(); await flush();
    expect(oldChoice.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector("#preview-video source").src).toBe("https://example.test/480.mp4");
    expect(h.dialogs.size).toBe(1); expect(h.notifications.error).not.toHaveBeenCalled();
});

it("restores the confirmed quality's position once its metadata is available after closing", async () => {
    const h = harness(); await h.owner.handleVideo();
    const media = document.querySelector("video"), setReadyState = holdMetadataOnLoad(media);
    media.currentTime = 17;
    document.querySelector('[data-quality="mhb"]').click();
    h.owner.closeVideoModal();
    expect(media.querySelector("source").src).toBe("https://example.test/720.mp4");
    expect(media.currentTime).toBe(0);
    setReadyState(1);
    media.dispatchEvent(new Event("loadedmetadata"));
    expect(media.currentTime).toBe(17);
    media.currentTime = 22;
    media.dispatchEvent(new Event("loadedmetadata"));
    expect(media.currentTime).toBe(22);
    await h.owner.handleVideo();
    expect(document.querySelector("video")).toBe(media);
    expect(media.currentTime).toBe(22);
});

it("cancels a pending rollback seek before another quality reload and carries the position forward", async () => {
    const h = harness(); await h.owner.handleVideo();
    const media = document.querySelector("video"), setReadyState = holdMetadataOnLoad(media);
    media.currentTime = 17;
    document.querySelector('[data-quality="mhb"]').click();
    h.owner.closeVideoModal();
    await h.owner.handleVideo();
    const changing = h.owner.changeQuality(media, "https://example.test/480.mp4", h.owner.session);
    setReadyState(1);
    media.dispatchEvent(new Event("loadedmetadata"));
    expect(media.currentTime).toBe(0);
    setReadyState(2);
    media.dispatchEvent(new Event("canplay"));
    await changing;
    expect(media.querySelector("source").src).toBe("https://example.test/480.mp4");
    expect(media.currentTime).toBe(17);
});

it("drops a deferred rollback seek when the player is unloaded", async () => {
    const h = harness(); await h.owner.handleVideo();
    const media = document.querySelector("video"), setReadyState = holdMetadataOnLoad(media);
    media.currentTime = 17;
    document.querySelector('[data-quality="mhb"]').click();
    h.owner.closeVideoModal();
    await h.settings.set("enablePreviewVideo", "no");
    expect(h.owner.player).toBeNull();
    setReadyState(1);
    media.dispatchEvent(new Event("loadedmetadata"));
    expect(media.currentTime).toBe(0);
});

it("mounts after startup, releases the media source on disable and opens a fresh player after re-enable", async () => {
    const h = harness({ startupReady: true });
    expect(document.querySelector(".preview-video-container")).not.toBeNull();
    await h.owner.handleVideo();
    const media = document.querySelector("video"), source = media.querySelector("source");
    await h.settings.set("enablePreviewVideo", "no");
    expect(media.pause).toHaveBeenCalled();
    expect(media.load).toHaveBeenCalled();
    expect(source.hasAttribute("src")).toBe(false);
    expect(document.querySelector(".preview-video-container")).toBeNull();
    await h.settings.set("enablePreviewVideo", "yes");
    await h.owner.handleVideo();
    expect(document.querySelector("video")).not.toBe(media);
    expect(document.querySelector("video source").src).toBe("https://example.test/720.mp4");
});

it("cancels the pending source when closed and permits a new session after a late response", async () => {
    const pendingSource = deferred(), h = harness({ pendingSource });
    const task = h.owner.handleVideo(); await vi.waitFor(() => expect(h.movie.preview).toHaveBeenCalledOnce());
    const requestScope = h.movie.preview.mock.calls[0][2].scope;
    h.owner.closeVideoModal(); expect(requestScope.disposed).toBe(true);
    pendingSource.resolve({ sources: { hhb: "https://example.test/late.mp4" } }); await task;
    expect(h.dialogs.size).toBe(0); expect(h.notifications.error).not.toHaveBeenCalled();
    await h.owner.handleVideo(); expect(h.dialogs.size).toBe(1);
});

it("releases the session if its dialog is externally removed without an end callback", async () => {
    const h = harness(); await h.owner.handleVideo();
    const old = h.owner.session; h.dialogs.get(1).root.remove(); await flush();
    expect(old.scope.disposed).toBe(true); expect(h.owner.session).toBeNull();
    expect(document.body.style.overflow).toBe("");
});

it("opens and closes the retained DOM player through the real Layer string-content path", async () => {
    const h = harness({ realLayer: true });
    await h.owner.handleVideo();
    const media = document.querySelector("#preview-video");
    expect(media).not.toBeNull(); expect(media.closest('[role="dialog"]')).not.toBeNull();
    media.currentTime = 17;
    document.querySelector(".layui-layer-close").click();
    await vi.waitFor(() => expect(document.querySelector(".layui-layer")).toBeNull());
    expect(h.owner.session).toBeNull(); expect(document.querySelector(".layui-layer-shade")).toBeNull();
    await h.owner.handleVideo();
    expect(document.querySelector("#preview-video")).toBe(media); expect(media.currentTime).toBe(17);
    document.querySelector('[data-quality="mhb"]').click(); await flush();
    expect(media.querySelector("source").src).toBe("https://example.test/480.mp4");
    h.owner.closeVideoModal();
    await vi.waitFor(() => expect(document.querySelector(".layui-layer")).toBeNull());
    expect(document.querySelector(".layui-layer-shade")).toBeNull();
    expect(document.querySelector("#bus-preview-modal")).toBeNull();
    expect(document.body.style.overflow).toBe("");
});

it("allows changing back while quality playback is pending and ignores its late rejection", async () => {
    const h=harness(); await h.owner.handleVideo();
    const pending=deferred(); HTMLMediaElement.prototype.play.mockReturnValueOnce(pending.promise);
    const lower=document.querySelector('[data-quality="mhb"]'), original=document.querySelector('[data-quality="hhb"]');
    lower.focus(); lower.click(); await flush();
    expect(lower.getAttribute("aria-busy")).toBe("true"); expect(document.activeElement).toBe(lower);
    lower.click(); expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2);
    original.click(); await flush();
    expect(document.querySelector("source").src).toBe("https://example.test/720.mp4");
    expect(original.getAttribute("aria-pressed")).toBe("true");
    pending.reject(Object.assign(new Error("old source failed"),{name:"NotSupportedError"})); await flush();
    expect(document.querySelector("source").src).toBe("https://example.test/720.mp4");
    expect(h.notifications.error).not.toHaveBeenCalled();
});

it("rolls a failed quality back once without losing progress or preventing another try", async () => {
    const h=harness(); await h.owner.handleVideo(); const media=document.querySelector("video");
    media.currentTime=17; media.muted=false;
    HTMLMediaElement.prototype.play.mockRejectedValueOnce(Object.assign(new Error("unsupported"),{name:"NotSupportedError"}));
    document.querySelector('[data-quality="mhb"]').click(); await flush();
    expect(media.querySelector("source").src).toBe("https://example.test/720.mp4");
    expect(media.currentTime).toBe(17); expect(media.muted).toBe(false);
    expect(document.querySelector('[data-quality="hhb"]').getAttribute("aria-pressed")).toBe("true");
    expect(h.notifications.error).toHaveBeenCalledOnce();
    document.querySelector('[data-quality="mhb"]').click(); await flush();
    expect(document.querySelector('[data-quality="mhb"]').getAttribute("aria-pressed")).toBe("true");
});

it("retains the selected source for manual playback after an autoplay policy rejection", async () => {
    const h=harness(); await h.owner.handleVideo();
    HTMLMediaElement.prototype.play.mockRejectedValueOnce(Object.assign(new Error("gesture required"),{name:"NotAllowedError"}));
    document.querySelector('[data-quality="mhb"]').click(); await flush();
    expect(document.querySelector("source").src).toBe("https://example.test/480.mp4");
    expect(document.querySelector('[data-quality="mhb"]').getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector('[aria-busy="true"]')).toBeNull(); expect(h.notifications.error).not.toHaveBeenCalled();
});

it("allows retrying the restored quality when both sources fail", async () => {
    const h = harness(); await h.owner.handleVideo();
    HTMLMediaElement.prototype.play.mockRejectedValueOnce(new Error("target failed")).mockRejectedValueOnce(new Error("rollback failed"));
    document.querySelector('[data-quality="mhb"]').click(); await flush();
    expect(h.notifications.error).toHaveBeenCalledOnce();
    const original = document.querySelector('[data-quality="hhb"]');
    expect(original.getAttribute("aria-pressed")).toBe("true");
    original.click(); await flush();
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(4);
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
});

it("bounds a stalled quality play and clears its session resources on close", async () => {
    const h = harness(); await h.owner.handleVideo();
    vi.useFakeTimers();
    try {
        const pending = deferred(); HTMLMediaElement.prototype.play.mockReturnValueOnce(pending.promise);
        document.querySelector('[data-quality="mhb"]').click();
        await vi.advanceTimersByTimeAsync(5001);
        expect(document.querySelector("source").src).toBe("https://example.test/720.mp4");
        expect(h.notifications.error).toHaveBeenCalledOnce();
        const request = h.owner.session.qualityScope;
        expect(request.disposed).toBe(true); expect(request.snapshot().listeners).toBe(0);
        h.owner.closeVideoModal(); pending.reject(new Error("late failure"));
        await vi.advanceTimersByTimeAsync(0);
        expect(h.notifications.error).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
});

it("ignores a play request for an already closed session without advancing its generation", async () => {
    const h = harness(); await h.owner.handleVideo();
    const session = h.owner.session, media = document.querySelector("video");
    h.owner.closeVideoModal();
    await expect(h.owner.playVideo(media, session)).resolves.toBe(false);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce();
});

it("does not let a superseded rollback overwrite a newer successful quality", async () => {
    const h = harness(); await h.owner.handleVideo(); const pending = deferred();
    HTMLMediaElement.prototype.play.mockRejectedValueOnce(new Error("target failed")).mockReturnValueOnce(pending.promise);
    document.querySelector('[data-quality="mhb"]').click(); await flush();
    expect(document.querySelector('[data-quality="hhb"]').getAttribute("aria-busy")).toBe("true");
    document.querySelector('[data-quality="mhb"]').click(); await flush();
    pending.reject(new Error("stale rollback failure")); await flush();
    expect(document.querySelector("source").src).toBe("https://example.test/480.mp4");
    expect(document.querySelector('[data-quality="mhb"]').getAttribute("aria-pressed")).toBe("true");
    expect(h.owner.qualityFailed).toBe(false); expect(h.notifications.error).not.toHaveBeenCalled();
});

it("cancels readiness listeners and waiting feedback when closed before media is ready", async () => {
    const h = harness(); await h.owner.handleVideo();
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(0);
    const lower = document.querySelector('[data-quality="mhb"]'); lower.click();
    const scope = h.owner.session.qualityScope;
    expect(lower.getAttribute("aria-busy")).toBe("true");
    h.owner.closeVideoModal(); await flush();
    expect(scope.disposed).toBe(true); expect(scope.cleanups.size).toBe(0);
    expect(lower.getAttribute("aria-busy")).toBe("false");
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce(); expect(h.notifications.error).not.toHaveBeenCalled();
});

it.each(["change", "reopen"])("preserves the seek origin across a pending source load followed by %s", async action => {
    const h = harness(); await h.owner.handleVideo(); const media = document.querySelector("video");
    media.currentTime = 17;
    const ready = vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(0);
    HTMLMediaElement.prototype.load.mockImplementation(function () { this.currentTime = 0; });
    document.querySelector('[data-quality="mhb"]').click(); await flush();
    expect(media.currentTime).toBe(0);
    if (action === "change") {
        document.querySelector('[data-quality="hhb"]').click();
        ready.mockReturnValue(2); media.dispatchEvent(new Event("loadeddata")); await flush();
    } else {
        h.owner.closeVideoModal(); const reopened = h.owner.handleVideo(); await flush();
        ready.mockReturnValue(1); media.dispatchEvent(new Event("loadedmetadata"));
        ready.mockReturnValue(2); media.dispatchEvent(new Event("loadeddata")); await reopened;
    }
    expect(media.currentTime).toBe(17);
    expect(h.notifications.error).not.toHaveBeenCalled();
});

it("binds preview playback shortcuts per open session without duplicating across reopen or quality switches", async () => {
    const h = harness();
    await h.owner.handleVideo();
    const media = document.querySelector("#preview-video");
    Object.defineProperty(media, "duration", { configurable: true, value: 40 });
    let isPaused = false;
    Object.defineProperty(media, "paused", { configurable: true, get: () => isPaused });
    media.play.mockImplementation(async () => { isPaused = false; });
    media.pause.mockImplementation(() => { isPaused = true; });
    media.currentTime = 10;
    media.volume = 0.5;
    media.muted = true;

    const press = (code, target = document.body) => {
        const event = new window.KeyboardEvent("keydown", { code, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        return event;
    };

    expect(press("KeyM").defaultPrevented).toBe(true);
    expect(media.muted).toBe(false);
    press("ArrowLeft");
    expect(media.currentTime).toBe(5);
    press("ArrowUp");
    expect(media.volume).toBe(0.6);
    press("Space");
    expect(isPaused).toBe(true);

    document.querySelector('[data-quality="mhb"]').click();
    await flush();
    media.currentTime = 10;
    press("ArrowRight");
    expect(media.currentTime).toBe(15);

    const viewer = document.createElement("div");
    viewer.className = "viewer-container";
    document.body.append(viewer);
    expect(press("KeyM").defaultPrevented).toBe(false);
    expect(media.muted).toBe(false);
    viewer.remove();

    h.settings.snapshot().detailShortcuts = { favorite: { code: "KeyM" } };
    const qualityBtn = document.querySelector('[data-quality="mhb"]');
    qualityBtn.focus();
    expect(document.activeElement).toBe(qualityBtn);
    expect(press("KeyM", qualityBtn).defaultPrevented).toBe(false);
    media.focus();
    expect(press("KeyM", media).defaultPrevented).toBe(true);
    expect(media.muted).toBe(true);

    h.layer.close(1);
    media.muted = false;
    expect(press("KeyM").defaultPrevented).toBe(false);
    expect(media.muted).toBe(false);

    await h.owner.handleVideo();
    media.currentTime = 10;
    press("ArrowRight");
    expect(media.currentTime).toBe(15);
});
