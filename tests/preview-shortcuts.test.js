// @vitest-environment jsdom

import jquery from "jquery";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { bindPreviewShortcuts, mountPreviewShortcutHint } from "../src/core/preview-shortcuts.js";
import { JavDbPreviewController } from "../src/features/detail/javdb-preview-controller.js";

const scopes = [];
beforeEach(() => {
    vi.stubGlobal("$", jquery);
    vi.stubGlobal("jQuery", jquery);
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});
afterEach(() => {
    while (scopes.length) scopes.pop().dispose();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
});

function createVideo({ paused = true, muted = true, currentTime = 10, duration = 60, volume = 0.5 } = {}) {
    const video = document.createElement("video");
    let isPaused = paused;
    Object.defineProperty(video, "paused", { configurable: true, get: () => isPaused });
    video.play = vi.fn(async () => { isPaused = false; });
    video.pause = vi.fn(() => { isPaused = true; });
    Object.defineProperty(video, "duration", { configurable: true, value: duration });
    video.currentTime = currentTime;
    video.muted = muted;
    video.volume = volume;
    video.tabIndex = 0;
    return video;
}

function press(code, options = {}, target = document.body) {
    const event = new window.KeyboardEvent("keydown", { code, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event);
    return event;
}

describe("preview shortcuts", () => {
    it("handles play/pause, mute, seek and volume keys with clamping and preventDefault", () => {
        const scope = new LifecycleScope("preview-shortcuts");
        scopes.push(scope);
        const video = createVideo({ paused: true, muted: true, currentTime: 3, duration: 12, volume: 0.2 });
        document.body.append(video);
        const settings = { snapshot: () => ({ detailShortcuts: {} }) };
        bindPreviewShortcuts({ scope, document, settings, getVideo: () => video, isActive: () => true });

        expect(press("Space").defaultPrevented).toBe(true);
        expect(video.play).toHaveBeenCalledOnce();
        expect(press("Space").defaultPrevented).toBe(true);
        expect(video.pause).toHaveBeenCalledOnce();

        expect(press("KeyM").defaultPrevented).toBe(true);
        expect(video.muted).toBe(false);
        expect(press("KeyM").defaultPrevented).toBe(true);
        expect(video.muted).toBe(true);

        press("ArrowLeft");
        expect(video.currentTime).toBe(0);
        press("KeyD");
        expect(video.currentTime).toBe(5);
        press("ArrowRight");
        expect(video.currentTime).toBe(10);
        press("ArrowRight");
        expect(video.currentTime).toBe(12);
        press("KeyA");
        expect(video.currentTime).toBe(7);

        press("ArrowUp");
        expect(video.volume).toBe(0.3);
        press("KeyW");
        expect(video.volume).toBe(0.4);
        for (let i = 0; i < 8; i++) press("ArrowUp");
        expect(video.volume).toBe(1);
        press("ArrowDown");
        expect(video.volume).toBe(0.9);
        for (let i = 0; i < 12; i++) press("KeyS");
        expect(video.volume).toBe(0);

        const unhandled = press("KeyF");
        expect(unhandled.defaultPrevented).toBe(false);

        scope.dispose();
        expect(scope.snapshot().listeners).toBe(0);
        press("KeyM");
        expect(video.muted).toBe(true);
    });

    it("yields to user-recorded detail shortcuts unless the video itself is focused", () => {
        const scope = new LifecycleScope("preview-shortcuts-yield");
        scopes.push(scope);
        const video = createVideo({ muted: true });
        document.body.append(video);
        const settings = {
            snapshot: () => ({
                detailShortcuts: {
                    favorite: { code: "KeyM", ctrl: false, alt: false, shift: false, meta: false },
                    watched: { code: "Space", ctrl: false, alt: false, shift: false, meta: false },
                },
            }),
        };
        bindPreviewShortcuts({ scope, document, settings, getVideo: () => video, isActive: () => true });

        expect(press("KeyM").defaultPrevented).toBe(false);
        expect(video.muted).toBe(true);
        expect(press("Space").defaultPrevented).toBe(false);
        expect(video.play).not.toHaveBeenCalled();

        video.focus();
        expect(document.activeElement).toBe(video);
        expect(press("KeyM", {}, video).defaultPrevented).toBe(true);
        expect(video.muted).toBe(false);
        expect(press("Space", {}, video).defaultPrevented).toBe(true);
        expect(video.play).toHaveBeenCalledOnce();
    });

    it("ignores inactive sessions, modifiers, editable focus, interactive Space targets and higher overlays", () => {
        const scope = new LifecycleScope("preview-shortcuts-ignore");
        scopes.push(scope);
        const video = createVideo({ muted: true, currentTime: 20 });
        let active = true;
        document.body.append(video);
        bindPreviewShortcuts({ scope, document, settings: { snapshot: () => ({}) }, getVideo: () => video, isActive: () => active });

        active = false;
        expect(press("KeyM").defaultPrevented).toBe(false);
        expect(video.muted).toBe(true);
        active = true;

        const prevented = new window.KeyboardEvent("keydown", { code: "KeyM", bubbles: true, cancelable: true });
        prevented.preventDefault();
        document.body.dispatchEvent(prevented);
        expect(video.muted).toBe(true);

        expect(press("KeyM", { isComposing: true }).defaultPrevented).toBe(false);
        expect(press("KeyM", { ctrlKey: true }).defaultPrevented).toBe(false);
        expect(press("KeyM", { altKey: true }).defaultPrevented).toBe(false);
        expect(press("KeyM", { metaKey: true }).defaultPrevented).toBe(false);
        expect(video.muted).toBe(true);

        for (const html of ['<input>', '<textarea></textarea>', '<select><option>a</option></select>', '<div contenteditable="true" tabindex="0"></div>']) {
            document.body.insertAdjacentHTML("beforeend", html);
            const field = document.body.lastElementChild;
            field.focus();
            expect(press("KeyM", {}, field).defaultPrevented).toBe(false);
            expect(video.muted).toBe(true);
            field.remove();
        }

        for (const html of ['<button type="button">Btn</button>', '<a href="#x">Link</a>']) {
            document.body.insertAdjacentHTML("beforeend", html);
            const control = document.body.lastElementChild;
            control.focus();
            expect(press("Space", {}, control).defaultPrevented).toBe(false);
            expect(video.play).not.toHaveBeenCalled();
            expect(press("KeyM", {}, control).defaultPrevented).toBe(true);
            expect(video.muted).toBe(false);
            video.muted = true;
            control.remove();
        }

        const dialog = document.createElement("div");
        dialog.setAttribute("role", "dialog");
        document.body.append(dialog);
        expect(press("KeyM").defaultPrevented).toBe(false);
        expect(video.muted).toBe(true);
        dialog.remove();

        expect(press("KeyM").defaultPrevented).toBe(true);
        expect(video.muted).toBe(false);
    });

    it("wires JavDbPreviewController without duplicate bindings across quality switch or native fallback", async () => {
        document.body.innerHTML = '<div class="fancybox-content"><video id="preview-video" controls></video></div>';
        const nativeVideo = document.querySelector("#preview-video");
        let readyState = 2;
        Object.defineProperty(nativeVideo, "readyState", { configurable: true, get: () => readyState });
        Object.defineProperty(HTMLMediaElement.prototype, "readyState", { configurable: true, get: () => readyState });

        const scope = new LifecycleScope("javdb-preview-shortcuts");
        scopes.push(scope);
        const settings = new EventTarget();
        const values = { enablePreviewVideo: "yes", enableLoadPreviewVideo: "yes", videoQuality: "hhb", videoMuted: true, detailShortcuts: {} };
        settings.snapshot = () => values;
        settings.set = vi.fn(async (key, value) => { values[key] = value; });

        const controller = new JavDbPreviewController({
            settings,
            events: { on: () => () => {} },
            scope,
            route: "detail",
            storage: { getLocal: () => JSON.stringify({ "ABC-123": { hhb: "https://example.test/720.mp4", mhb: "https://example.test/480.mp4" } }), setLocal: vi.fn() },
            movie: { carNum: "ABC-123", preview: vi.fn() },
            detailActions: { getPageInfo: () => ({ carNum: "ABC-123" }) },
            utilities: { getOwningLayerIndex: () => null, getDialogArea: () => ["800px", "600px"] },
            notifications: { error: vi.fn() },
            logger: { debug() {}, warn() {}, error() {} },
        });
        controller.lifecycleScope = scope;

        await controller.handleVideo();
        const dmmVideo = document.querySelector("#jhs-preview-video");
        expect(dmmVideo).not.toBeNull();
        dmmVideo.currentTime = 20;
        press("ArrowLeft");
        expect(dmmVideo.currentTime).toBe(15);

        document.querySelector('[data-quality="mhb"]').click();
        await vi.waitFor(() => expect(document.querySelector('[data-quality="mhb"]').getAttribute("aria-pressed")).toBe("true"));
        dmmVideo.currentTime = 20;
        press("ArrowRight");
        expect(dmmVideo.currentTime).toBe(25);

        await controller.restoreNativePlayer(jquery(nativeVideo), nativeVideo, false, true);
        nativeVideo.currentTime = 12;
        press("ArrowLeft");
        expect(nativeVideo.currentTime).toBe(7);

        controller.disposePreviewSession();
        nativeVideo.currentTime = 12;
        press("ArrowLeft");
        expect(nativeVideo.currentTime).toBe(12);
    });

    it("renders transient 900ms OSD pills and shortcut hint badge and cleans up on dispose", () => {
        vi.useFakeTimers();
        const scope = new LifecycleScope("preview-osd-test");
        scopes.push(scope);
        const stage = document.createElement("div");
        const video = createVideo({ paused: true, muted: true, currentTime: 10, duration: 60, volume: 0.5 });
        stage.append(video);
        document.body.append(stage);

        mountPreviewShortcutHint({ scope, container: stage, document });
        const hint = stage.querySelector(".jhs-preview-hint");
        expect(hint).not.toBeNull();
        expect(hint.textContent).toContain("Space 播放 · M 静音 · ←/→ 5s · ↑/↓ 音量");

        bindPreviewShortcuts({ scope, document, settings: { snapshot: () => ({}) }, getVideo: () => video, getContainer: () => stage, isActive: () => true });

        press("Space");
        const osd = stage.querySelector(".jhs-preview-osd");
        expect(osd).not.toBeNull();
        expect(osd.textContent).toBe("播放");
        expect(osd.classList.contains("is-visible")).toBe(true);

        vi.advanceTimersByTime(900);
        expect(osd.classList.contains("is-visible")).toBe(false);

        press("KeyM");
        expect(osd.textContent).toBe("取消静音");
        expect(osd.classList.contains("is-visible")).toBe(true);

        press("ArrowRight");
        expect(osd.textContent).toBe("快进 5s");
        press("ArrowUp");
        expect(osd.textContent).toBe("音量 60%");

        scope.dispose();
        expect(stage.querySelector(".jhs-preview-osd")).toBeNull();
        expect(stage.querySelector(".jhs-preview-hint")).toBeNull();
    });
});
