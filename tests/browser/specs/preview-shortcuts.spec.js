import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";
import { injectRealLayer } from "../harness/real-layer.js";

test.beforeEach(({}, info) => test.skip(!["desktop-wide", "mobile"].includes(info.project.name), "桌面与移动端预览快捷键覆盖"));

function stubMedia(page) {
    return page.evaluate(() => {
        localStorage.setItem("jhs_dmm_video", JSON.stringify({
            "ABC-123": { hhb: "https://example.test/720.mp4", mhb: "https://example.test/480.mp4", time: Date.now() },
        }));
        HTMLMediaElement.prototype.play = async function () { this.dataset.paused = "false"; };
        HTMLMediaElement.prototype.pause = function () { this.dataset.paused = "true"; };
        HTMLMediaElement.prototype.load = function () {};
        Object.defineProperty(HTMLMediaElement.prototype, "paused", { configurable: true, get() { return this.dataset.paused !== "false"; } });
        Object.defineProperty(HTMLMediaElement.prototype, "readyState", { configurable: true, get() { return 2; } });
        Object.defineProperty(HTMLMediaElement.prototype, "duration", { configurable: true, get() { return 60; } });
        Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
            configurable: true,
            get() { return Number(this.dataset.time || 0); },
            set(value) { this.dataset.time = String(value); },
        });
    });
}

test("JavBus preview modal supports playback shortcuts, detail shortcut yield, and higher overlay blocking", async ({ page, context }) => {
    await fulfillHostFixtures(context);
    await page.goto("https://www.javbus.com/ABC-123");
    await page.evaluate(() => { document.querySelector("#sample-waterfall").style.display = ""; });
    await stubMedia(page);
    await injectUserscriptRuntime(page, {
        hostStyles: true,
        realFeedback: true,
        beforeUserscriptInjection: injectRealLayer,
        settingOverrides: {
            enablePreviewVideo: "yes",
            enableLoadPreviewVideo: "yes",
            videoQuality: "hhb",
            enableLoadReview: "no",
            detailShortcuts: { favorite: { code: "KeyM" } },
        },
    });

    await page.locator(".preview-video-container").click();
    const modal = page.getByRole("dialog", { name: "视频预览", exact: true });
    const video = modal.locator("video");
    await expect(modal).toBeVisible();
    await expect(video).toBeFocused();

    await video.evaluate(media => { media.currentTime = 15; media.volume = 0.5; media.muted = true; });
    await page.keyboard.press("m");
    expect(await video.evaluate(media => media.muted)).toBe(false);
    await page.keyboard.press("ArrowLeft");
    expect(await video.evaluate(media => media.currentTime)).toBe(10);
    await page.keyboard.press("ArrowRight");
    expect(await video.evaluate(media => media.currentTime)).toBe(15);
    await page.keyboard.press("ArrowUp");
    expect(await video.evaluate(media => media.volume)).toBe(0.6);
    await page.keyboard.press("ArrowDown");
    expect(await video.evaluate(media => media.volume)).toBe(0.5);
    await page.keyboard.press("Space");
    expect(await video.evaluate(media => media.paused)).toBe(true);

    // Yield to user-recorded detail shortcut when focus moves to a toolbar button inside the modal.
    await modal.locator('[data-quality="mhb"]').focus();
    await page.keyboard.press("m");
    expect(await video.evaluate(media => media.muted)).toBe(false);

    // Higher image viewer blocks shortcuts.
    await page.evaluate(() => window.showImageViewer("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20'%3E%3Crect width='20' height='20' fill='red'/%3E%3C/svg%3E"));
    await expect(page.locator(".jhs-image-viewer.viewer-in")).toBeVisible();
    await page.keyboard.press("ArrowRight");
    expect(await video.evaluate(media => media.currentTime)).toBe(15);
    await page.keyboard.press("Escape");
    await expect(page.locator(".jhs-image-viewer")).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);

    // Once the modal closes, detail shortcut works again on the page.
    await page.evaluate(() => { document.activeElement?.blur?.(); });
    await page.keyboard.press("m");
    await expect(page.locator("#favoriteBtn")).toHaveAttribute("aria-pressed", "true");
});

test("JavDB list inline preview binds shortcuts and cleans up on cover restore", async ({ page, context }) => {
    await fulfillHostFixtures(context);
    await page.goto("https://javdb.com/");
    await stubMedia(page);
    await page.evaluate(() => {
        Object.defineProperty(HTMLVideoElement.prototype, "src", {
            configurable: true,
            get() { return this.dataset.src || ""; },
            set(value) { this.dataset.src = String(value); },
        });
    });
    await injectUserscriptRuntime(page, {
        hostStyles: true,
        realFeedback: true,
        beforeUserscriptInjection: injectRealLayer,
        settingOverrides: {
            enablePreviewVideo: "yes",
            enableLoadPreviewVideo: "yes",
            enableVideoSvg: "yes",
            autoPage: "no",
            enableLoadReview: "no",
        },
    });
    await page.evaluate(() => {
        const card = document.querySelector(".movie-list .item");
        if (card) {
            card.querySelector("strong").textContent = "ABC-123";
            const link = card.querySelector("a");
            if (link) { link.style.position = "relative"; link.style.display = "block"; }
            const tags = card.querySelector(".tags");
            if (tags) tags.style.display = "";
        }
    });

    const playBtn = page.locator(".movie-list .item").first().locator(".videoSvg");
    await playBtn.click();
    const video = page.locator(".jhs-card-preview video");
    await expect(video).toBeVisible();
    await video.evaluate(media => { media.currentTime = 20; media.muted = true; });

    await page.keyboard.press("a");
    expect(await video.evaluate(media => media.currentTime)).toBe(15);
    await page.keyboard.press("d");
    expect(await video.evaluate(media => media.currentTime)).toBe(20);
    await page.keyboard.press("m");
    expect(await video.evaluate(media => media.muted)).toBe(false);

    await playBtn.click();
    await expect(video).toHaveCount(0);
});

test("JavDB detail preview supports shortcuts without duplicate listeners across quality switches", async ({ page, context }) => {
    await fulfillHostFixtures(context);
    const body = await readFile(new URL("../fixtures/javdb-detail-interactions.html", import.meta.url), "utf8");
    await context.route("https://javdb.com/v/**", route => route.fulfill({ contentType: "text/html", body }));
    await page.goto("https://javdb.com/v/test-id");
    await page.evaluate(() => { document.querySelector("#preview-video")?.remove(); });
    await stubMedia(page);
    await injectUserscriptRuntime(page, {
        hostStyles: true,
        realFeedback: true,
        beforeUserscriptInjection: injectRealLayer,
        settingOverrides: {
            enablePreviewVideo: "yes",
            enableLoadPreviewVideo: "yes",
            videoQuality: "hhb",
            enableLoadReview: "no",
            enableLoadRelatedList: "no",
            enableLoadOtherSite: "no",
            enableLoadScreenShot: "no",
        },
    });

    await page.locator('[data-jhs-dmm-trigger="true"]').click();
    const dialog = page.getByRole("dialog", { name: "预告片", exact: true });
    const video = dialog.locator("#jhs-preview-video");
    await expect(video).toBeVisible();
    await dialog.locator('[data-quality="mhb"]').click();
    await expect(dialog.locator('[data-quality="mhb"]')).toHaveAttribute("aria-pressed", "true");

    await video.evaluate(media => { media.currentTime = 12; });
    await page.keyboard.press("ArrowRight");
    expect(await video.evaluate(media => media.currentTime)).toBe(17);
});
