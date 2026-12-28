import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";
import { clickSettingsCategory } from "../harness/settings-navigation.js";
import { injectRealLayer } from "../harness/real-layer.js";

test.beforeEach(async ({ page, context }, info) => {
    test.skip(!["desktop-wide", "mobile"].includes(info.project.name), "desktop and touch workflows");
    await fulfillHostFixtures(context);
    await page.goto("https://javdb.com/");
    await injectUserscriptRuntime(page, {
        hostStyles: true, realFeedback: true,
        settingOverrides: { mobileMode: "auto", autoPage: "no", defaultQuickFilterTab: "all", enableHandleSvg: "yes", needClosePage: "yes",
            enableSaveActressCarInfo: "no", enablePreviewVideo: "no", enableLoadOtherSite: "no", enableLoadReview: "no" },
        beforeUserscriptInjection: async page => {
            await injectRealLayer(page);
            await page.evaluate(() => {
                const first = document.querySelector(".movie-list .item");
                first.querySelector(".tags").style.display = "flex";
                const second = first.cloneNode(true);
                second.querySelector("a").href = "/v/def-456";
                second.querySelector(".video-title strong").textContent = "DEF-456";
                first.after(first.cloneNode(true), second);
            });
        },
    });
    await expect(page.locator(".handleSvg .jhs-card-menu-trigger").first()).toBeVisible();
});

test("a card state can be found by filename and undone without affecting neighboring cards", async ({ page }) => {
    await page.locator(".handleSvg .jhs-card-menu-trigger").first().click();
    await page.locator(".jhs-owned-popover .favoriteBtn").click();
    const undo = page.locator(".jhs-toast__content button").filter({ hasText: "撤销" });
    await expect(undo).toBeVisible();
    await page.keyboard.press("Control+k");
    await page.locator(".jhs-command-palette__input").fill("ABC-123.1080p.mkv");
    await expect(page.locator(".jhs-command-palette__group-title").filter({ hasText: "ABC-123" })).toContainText("已收藏");
    await page.keyboard.press("Escape");
    await undo.click();
    await expect.poll(() => page.evaluate(async () => !!(await window.stateService.getState("ABC-123"))?.stateFlags?.favorite)).toBe(false);
    await expect(page.locator(".movie-list .item .status-tag")).toHaveCount(0);
});

test("undo from another tab preserves a favorite removed and recreated since the toast", async ({ page, context }, info) => {
    test.skip(info.project.name !== "desktop-wide", "two same-origin tabs share IndexedDB");
    const other = await context.newPage();
    await other.goto("https://javdb.com/");
    await injectUserscriptRuntime(other, { preserveStorage: true });
    await page.locator(".handleSvg .jhs-card-menu-trigger").first().click();
    await page.locator(".jhs-owned-popover .favoriteBtn").click();
    const undo = page.locator(".jhs-toast__content button").filter({ hasText: "撤销" });
    await expect(undo).toBeVisible();
    await other.evaluate(async () => {
        await window.stateService.patch("ABC-123", { favorite: false });
        await window.stateService.patch("ABC-123", { favorite: true });
    });
    await undo.click();
    await expect(page.getByText("保留 1 项后续更改", { exact: false }).first()).toBeVisible();
    for (const tab of [page, other]) {
        expect(await tab.evaluate(async () => (await window.stateService.getState("ABC-123"))?.stateFlags?.favorite)).toBe(true);
    }
});

test("card resource dialog has only external sources and preserves a local watch after reopening", async ({ page }) => {
    await page.evaluate(() => {
        const hub = window.unsafeWindow.pluginManager.getBean("MagnetHubPlugin");
        hub.resourceSettings.getBuiltInSources = async () => [{ id: "sukebei", enabled: true }];
        hub.resourceSettings.getMagnetSources = async () => [];
        hub.magnet.getBuiltInSources = () => [{ id: "sukebei", name: "Sukebei", enabled: true, baseUrl: "https://sukebei.nyaa.si" }];
        hub.magnet.searchSource = async (source, keyword) => [{
            title: keyword + ".1080p.中字", source, seeders: 15, magnet: "magnet:?xt=urn:btih:" + "a".repeat(40),
        }];
    });
    const handle = page.locator(".handleSvg .jhs-card-menu-trigger").first();
    const open = async () => {
        await handle.click();
        await page.locator(".jhs-owned-popover .jhs-card-magnets").click();
        const dialog = page.locator(".layui-layer .jhs-magnet-dialog");
        await expect(dialog.locator(".magnet-container")).toBeVisible();
        await expect(dialog.locator('.magnet-tab[data-engine^="native-"]')).toHaveCount(0);
        await dialog.locator(".jhs-version-overview summary").click();
        return dialog.getByRole("combobox", { name: "本机关注" });
    };
    const watch = await open();
    await watch.click();
    await page.getByRole("option", { name: "字幕", exact: true }).click();
    await expect(page.locator(".jhs-version-overview summary")).toContainText("符合关注条件");
    await expect(watch).toBeEnabled();
    await expect(page.locator(".magnet-result .jhs-version-note")).toHaveText("符合关注条件");
    await page.keyboard.press("Escape");
    await expect(handle).toBeFocused();
    await expect(await open()).toHaveText("字幕");
});

test("review keeps one frame, deduplicates, navigates, skips and releases focus", async ({ page }, info) => {
    const mobile = info.project.name === "mobile";
    const trigger = page.locator(mobile ? "#jhs-fab" : "#waitCheckBtn");
    await trigger.click();
    if (mobile) await page.locator('[data-action="check"]').tap();
    const title = page.locator(".layui-layer-iframe .layui-layer-title");
    const frame = page.locator(".layui-layer iframe");
    await expect(title).toHaveText(/1\s*\/\s*2\s+ABC-123/);
    await expect(frame).toHaveCount(1);
    if (!mobile) {
        const close = page.locator(".layui-layer-iframe .layui-layer-close");
        const finish = page.locator(".layui-layer-iframe .layui-layer-btn3");
        await finish.focus();
        await page.keyboard.press("Tab");
        await expect(close).toBeFocused();
        await page.keyboard.press("Shift+Tab");
        await expect(finish).toBeFocused();
        await trigger.focus();
        await expect(frame).toBeFocused();
    }
    await page.locator(".layui-layer-btn1").click();
    await expect(title).toHaveText(/2\s*\/\s*2\s+DEF-456/);
    await expect(frame).toHaveCount(1);
    await page.locator(".layui-layer-btn0").click();
    await expect(title).toHaveText(/1\s*\/\s*2\s+ABC-123/);
    await page.locator(".layui-layer-btn2").click();
    await expect(title).toHaveText(/1\s*\/\s*1\s+DEF-456/);
    await page.locator(".layui-layer-btn3").click();
    await expect(frame).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await page.evaluate(() => window.stateService.getState("ABC-123"))).toBeFalsy();
});

test("history opens the exact command result and restores a saved combination", async ({ page }) => {
    await page.evaluate(() => window.stateService.patch("ABC-123", { favorite: true }, { record: { carNum: "ABC-123" } }));
    await page.keyboard.press("Control+k");
    await page.locator(".jhs-command-palette__input").fill("ABC-123");
    await page.locator(".jhs-command-palette__item").filter({ hasText: "查看鉴定记录" }).click();
    const dialog = page.locator(".jhs-history-dialog");
    await expect(dialog.locator("#searchCarNum")).toHaveValue("ABC-123");
    await expect(dialog.locator(".history-detailBtn")).toBeVisible();
    await dialog.getByRole("combobox", { name: "按影片状态筛选记录" }).click();
    await page.getByRole("option", { name: /^收藏未下载（1）$/ }).click();
    const conditions = dialog.locator(".jhs-history-conditions");
    await conditions.locator("summary").click();
    await conditions.getByRole("combobox", { name: "屏蔽条件" }).click();
    await page.getByRole("option", { name: "未屏蔽", exact: true }).click();
    await conditions.locator("#historyPresetName").fill("我的待看");
    await conditions.locator("[data-history-save]").click();
    const preset = conditions.getByRole("combobox", { name: "常用筛选方案" });
    await expect(preset).toHaveText("我的待看");
    await dialog.locator("#clearSearchbtn").click();
    await expect(dialog.locator("#searchCarNum")).toHaveValue("");
    if (!(await preset.isVisible())) await conditions.locator("summary").click();
    await preset.click();
    await page.getByRole("option", { name: "我的待看" }).click();
    await expect(dialog.locator("#searchCarNum")).toHaveValue("ABC-123");
    await expect(dialog.locator("#dataType")).toHaveValue("favoriteMissing");
    await expect(conditions.getByRole("combobox", { name: "屏蔽条件" })).toHaveText("未屏蔽");
    await expect(conditions.locator("[data-history-forget]")).toBeEnabled();
    await expect.poll(() => dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
});

test("list presets are reachable and reusable from desktop and compact menus", async ({ page }, info) => {
    const mobile = info.project.name === "mobile";
    const open = async () => {
        if (mobile) {
            await page.locator("#jhs-fab").tap();
            await page.locator('[data-action="quickFilter"]').tap();
        } else await page.locator(".jhs-quick-filter__toggle").click();
    };
    await open();
    await page.locator('[data-jhs-preset="save"]:visible').click();
    await expect(page.locator(".jhs-toast").filter({ hasText: "已保存" })).toBeVisible();
    await open();
    const preset = page.locator('[data-jhs-preset="apply"]:visible');
    await expect(preset).toContainText("全部");
    await preset.click();
    await expect(preset).toHaveCount(0);
    await expect(page.locator(".movie-list .item:visible")).toHaveCount(3);
});

test("a committed detail advances the review and its parent can undo the original transaction", async ({ page, context }, info) => {
    const body = await readFile(new URL("../fixtures/javdb-detail-interactions.html", import.meta.url), "utf8");
    await context.route("https://javdb.com/v/abc-123*", route => route.fulfill({ contentType: "text/html", body }));
    const navigation = page.waitForEvent("framenavigated", { predicate: frame => frame.url().includes("/v/abc-123") });
    if (info.project.name === "mobile") {
        await page.locator("#jhs-fab").tap();
        await page.locator('[data-action="check"]').tap();
    } else await page.locator("#waitCheckBtn").click();
    const frame = await navigation;
    await frame.waitForLoadState("domcontentloaded");
    await injectUserscriptRuntime(frame, { preserveStorage: true, hostStyles: true, realFeedback: true, beforeUserscriptInjection: injectRealLayer });
    await frame.locator("#favoriteBtn").click();
    await expect(page.locator(".layui-layer-iframe .layui-layer-title")).toContainText("DEF-456");
    const undo = page.locator(".jhs-toast__content button").filter({ hasText: "撤销" });
    await expect(undo).toBeVisible();
    await undo.click();
    await expect.poll(() => page.evaluate(async () => !!(await window.stateService.getState("ABC-123"))?.stateFlags?.favorite)).toBe(false);
    await expect(page.locator(".layui-layer-iframe .layui-layer-title")).toContainText("DEF-456");
});

test("115 directory selection only changes the draft until the bottom save button is pressed", async ({ page }) => {
    await page.evaluate(async () => {
        const plugin = window.unsafeWindow.pluginManager.getBean("SettingPlugin");
        const offline = plugin.getRuntimeService("offline");
        offline.getAccountIdentity = async () => ({ accountId: "42" });
        offline.listDirectory = async (provider, id) => ({ directoryId: id, hasMore: false,
            items: id === "0" ? [{ isFolder: true, name: "选定目录", directoryId: "12345678901234567890" }] : [] });
        await plugin.getRuntimeService("settings").patch({ enable115Offline: true, oneOneFiveOfflineFolderId: "31" });
        plugin.openSettingDialog("cloud-panel");
    });
    const persisted = () => page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin")
        .getRuntimeService("settings").snapshot().oneOneFiveOfflineFolderId);
    const binding = () => page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin")
        .getRuntimeService("settings").snapshot().oneOneFiveOfflineFolderBinding);
    const dialog = page.locator(".layui-layer").filter({ has: page.locator("#saveBtn") });
    await expect(dialog.locator("#saveBtn")).toHaveAttribute("data-jhs-settings-ready", "true");
    await clickSettingsCategory(dialog.locator('[data-panel="cloud-panel"]'));
    await dialog.locator("#jhs-pick-offline-folder").click();
    const item = page.locator(".jhs-cloud-backup-dir-item").filter({ hasText: "选定目录" });
    await item.locator("button").last().click();
    await expect(dialog.locator("#oneOneFiveOfflineFolderId")).toHaveValue("12345678901234567890");
    await expect(dialog.locator("#one-one-five-folder-hint")).toContainText("选定目录");
    expect(await persisted()).toBe("31");
    expect(await binding()).toBeFalsy();
    await dialog.locator("#saveBtn").click();
    await expect.poll(persisted).toBe("12345678901234567890");
    await expect.poll(binding).toMatch(/^[a-f0-9]{64}$/);
});
