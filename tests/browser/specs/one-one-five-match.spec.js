import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";

const fixture = JSON.parse(await readFile(new URL("../../fixtures/integrations/one115/mixed-matches.json", import.meta.url), "utf8"));
const candidates = fixture.data.filter(item => /\.(mp4|mkv)$/i.test(item.n)).map(item => ({ name: item.n, fileId: item.fid }));
const emptyNextPage = JSON.parse(await readFile(new URL("../../fixtures/integrations/one115/search-empty-next-page.json", import.meta.url), "utf8"));

async function boot(page, context, route, names = candidates, realLayer = false) {
    await fulfillHostFixtures(context);
    // Keep the real HostAdapter parsing paths, with the issue's movie identity in the fixture DOM.
    await page.goto(route === "detail" ? "https://javdb.com/v/test-id" : "https://javdb.com/");
    await page.evaluate(route => {
        const node = document.querySelector(route === "detail" ? ".movie-panel-info .first-block .value" : ".video-title strong");
        if (!node) throw new Error("Missing fixture movie identity");
        node.textContent = "START-657";
        if (route === "detail") {
            const copiedIdentity = document.querySelector('.column-video-info [data-clipboard-text]');
            copiedIdentity.setAttribute("data-clipboard-text", "START-657");
            copiedIdentity.textContent = "START-657";
            document.querySelector(".column-video-info h1").textContent = "START-657 Browser Fixture";
            const panel = document.createElement("div");
            panel.className = "panel-block";
            panel.innerHTML = '<strong>番号:</strong><span class="value">START-657</span>';
            document.querySelector(".column-video-info").append(panel);
        }
    }, route);
    await injectUserscriptRuntime(page, { beforeUserscriptInjection: realLayer ? host => host.addScriptTag({ path: fileURLToPath(new URL("../fixtures/layer-runtime/layer-1.0.9.min.js", import.meta.url)) }) : undefined, settingOverrides: { enable115Match: false, enableLoadReview: "no", enableLoadRelated: "no", enableLoadPreviewVideo: "no", defaultQuickFilterTab: "all" } });
    await page.waitForFunction(() => window.__jhsBrowserDiagnostics.bootstrapPhases["first-ready"]);
    await page.waitForFunction(() => Boolean(window.unsafeWindow.pluginManager.getBean("OneOneFiveMatchPlugin")));
    await page.evaluate(async names => {
        const controller = window.unsafeWindow.pluginManager.getBean("OneOneFiveMatchPlugin");
        window.matchCalls = 0;
        const offline = controller.getRuntimeService("offline");
        offline.getAccountIdentity = async () => ({ accountId: "fixture-account" });
        offline.confirmFileAccount = async () => ({ accountId: "fixture-account" });
        offline.searchFilePage = async () => { window.matchCalls++; return { items: names, hasMore: false, nextOffset: names.length }; };
        offline.getPlayUrl = (_provider, match) => `https://115.com/?fixture=${match.fileId}`;
        await controller.getRuntimeService("settings").set("enable115Match", true);
    }, names);
}

for (const theme of ["light", "dark"]) {
    test(`115 exact detail matching excludes neighbours (${theme})`, async ({ page, context }, info) => {
        await boot(page, context, "detail");
        await page.evaluate(theme => window.unsafeWindow.pluginManager.getBean("OneOneFiveMatchPlugin").getRuntimeService("settings").set("themeMode", theme), theme);
        const block = page.locator(".jhs-115-match");
        await expect(block.locator(".jhs-115-match-row")).toHaveCount(2);
        await expect(block.locator("a")).toHaveText(["start_657-C.mp4（0 B）", "START657-CD2.mkv（0 B）"]);
        await expect(block.locator(".jhs-115-rename")).toHaveCount(2);
        await expect(block).not.toContainText("START-651");
        expect(await block.locator("a").evaluateAll(nodes => nodes.map(node => node.href))).toEqual(["https://115.com/?fixture=correct-c", "https://115.com/?fixture=correct-cd2"]);
        await block.screenshot({ path: info.outputPath(`115-detail-${theme}.png`) });
    });
}

test("115 list count and dialog contain only the exact movie", async ({ page, context }) => {
    await boot(page, context, "list");
    const badge = page.locator(".jhs-115-list-match");
    await expect(badge).toHaveText("115 匹配2个");
    await badge.click();
    const links = page.locator('.layui-layer a[href^="https://115.com/?fixture="]');
    await expect(links).toHaveText(["start_657-C.mp4", "START657-CD2.mkv"]);
    expect(page.url()).toBe("https://javdb.com/");
});

test("115 detail matching offers login only when authentication is required", async ({ page, context }, info) => {
    await boot(page, context, "detail");
    await page.evaluate(async () => {
        const owner = window.unsafeWindow.pluginManager.getBean("OneOneFiveMatchPlugin");
        owner.offline.searchFilePage = async () => {
            throw Object.assign(new Error("Fixture network error"), { code: "NETWORK_ERROR" });
        };
        owner.match.clear();
        await owner.configureMatching();
    });
    const block = page.locator(".jhs-115-match");
    await expect(block).toHaveText("115 匹配：匹配失败 重试");
    await block.screenshot({ path: info.outputPath("115-match-search-failed.png") });

    await page.evaluate(() => {
        const owner = window.unsafeWindow.pluginManager.getBean("OneOneFiveMatchPlugin");
        owner.offline.searchFilePage = async () => {
            throw Object.assign(new Error("Fixture expired login"), { code: "AUTH_REQUIRED" });
        };
    });
    await block.getByRole("button", { name: "重试" }).click();
    await expect(block.getByRole("link", { name: "去登录" })).toHaveAttribute("href", /^https:\/\/115\.com\/?$/);
    await expect(block.getByRole("button", { name: "重试" })).toBeVisible();
});

test("115 empty filtered list retries without navigating", async ({ page, context }) => {
    await boot(page, context, "list", candidates.slice(0, 5));
    const badge = page.locator(".jhs-115-list-match");
    await expect(badge).toHaveText("115 未匹配");
    await badge.click();
    await expect.poll(() => page.evaluate(() => window.matchCalls)).toBe(4);
    await expect(badge).toHaveText("115 未匹配");
    expect(page.url()).toBe("https://javdb.com/");
});

for (const theme of ["light", "dark"]) test(`115 batch rename preselects eligible files and retains disc and quality suffixes ${theme}`, async ({ page, context }, info) => {
    await boot(page, context, "detail", [{ name: "start00657-3-4K-C.mp4", fileId: "rename-one" }, { name: "START657-CD2.mkv", fileId: "rename-two" }], true);
    await page.evaluate(theme => window.unsafeWindow.pluginManager.getBean("OneOneFiveMatchPlugin").getRuntimeService("settings").set("themeMode", theme), theme);
    await expect(page.locator(".jhs-115-match-row")).toHaveCount(2);
    await page.evaluate(() => {
        window.renameCalls = [];
        const owner = window.unsafeWindow.pluginManager.getBean("OneOneFiveMatchPlugin");
        owner.offline.renameFile = async (provider, fileId, name, options) => {
            window.renameCalls.push({ provider, fileId, name, expectedName: options.expectedName });
            return { success: true, accountId: "fixture-account" };
        };
    });
    const trigger = page.getByRole("button", { name: "预览与批量重命名" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "START-657 115 重命名预览" });
    await expect(dialog).toContainText("→ START-657-3-4K-C.mp4");
    await expect(dialog).toContainText("→ START-657-CD2.mkv");
    const checkboxes = dialog.getByRole("checkbox");
    await expect(checkboxes.first()).toBeChecked();
    await expect(checkboxes.last()).toBeChecked();
    await checkboxes.last().uncheck();
    await checkboxes.first().uncheck();
    await expect(dialog.getByRole("button", { name: "确认重命名所选" })).toBeDisabled();
    expect(await page.evaluate(() => window.renameCalls)).toEqual([]);
    await checkboxes.first().check();
    await dialog.getByRole("button", { name: "确认重命名所选（1）" }).click();
    await expect(dialog).toContainText("成功 1 · 失败 0 · 未开始 0");
    expect(await page.evaluate(() => window.renameCalls)).toEqual([{ provider: "one115", fileId: "rename-one", name: "START-657-3-4K-C.mp4", expectedName: "start00657-3-4K-C.mp4" }]);
    await dialog.screenshot({ path: info.outputPath("rename-preview.png") });
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
});

test("115 incomplete matching exposes continuation and retains earlier matches", async ({ page, context }) => {
    await boot(page, context, "detail");
    await page.evaluate(async () => {
        const owner = window.unsafeWindow.pluginManager.getBean("OneOneFiveMatchPlugin");
        const first = { name: "START-657-C.mp4", fileId: "one", videoId: "pick-one", size: 1024, accountId: "1" };
        const second = { ...first, name: "START-657-CD2.mkv", fileId: "two", videoId: "pick-two" };
        owner.match.matchMovie = async (_movie, options) => ({ matches: options.continuation ? [first, second] : [first], complete: Boolean(options.continuation), continuation: options.continuation ? null : { offset: 1000 } });
        await owner.configureMatching();
    });
    await expect(page.locator(".jhs-115-match-row")).toHaveCount(1);
    await page.getByRole("button", { name: "结果未完整 · 继续加载" }).click();
    await expect(page.locator(".jhs-115-match-row")).toHaveCount(2);
    await expect(page.getByRole("button", { name: "结果未完整 · 继续加载" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "预览与批量重命名" })).toBeFocused();
});

for (const route of ["detail", "list"]) test(`115 ${route} keeps usable matches when the next page is empty`, async ({ page, context }, info) => {
    await boot(page, context, route);
    await page.evaluate(async pages => {
        const owner = window.unsafeWindow.pluginManager.getBean("OneOneFiveMatchPlugin");
        owner.offline.searchFilePage = async (_provider, _keyword, { offset }) => {
            const { data, count } = pages[offset === 0 ? 0 : 1];
            const items = data.map(file => ({ name: file.n, fileId: file.fid, videoId: file.pc }));
            return { items, total: count, scanned: data.length, nextOffset: offset + data.length, hasMore: offset === 0 };
        };
        owner.match.clear();
        await owner.configureMatching();
    }, emptyNextPage);
    if (route === "detail") {
        const block = page.locator(".jhs-115-match");
        await expect(block).toContainText("结果未完整");
        await expect(block.locator("a")).toHaveText(["START-657-C.mp4（0 B）", "START-657-CD2.mkv（0 B）"]);
        await expect(block.getByRole("button", { name: "重试" })).toBeVisible();
        await expect(block.getByRole("button", { name: "预览与批量重命名" })).toBeVisible();
        await block.screenshot({ path: info.outputPath("partial-matches-detail.png") });
    } else {
        const badge = page.locator(".jhs-115-list-match");
        await expect(badge).toHaveText("115 匹配2个 · 结果未完整");
        await badge.screenshot({ path: info.outputPath("partial-matches-card.png") });
        await badge.click();
        await expect(page.locator('.layui-layer a[href^="https://115.com/?fixture="]')).toHaveText(["START-657-C.mp4", "START-657-CD2.mkv"]);
    }
});

test("115 saves cloud settings as a draft and previews the custom filename", async ({ page, context }, info) => {
    test.skip(info.project.name !== "desktop-wide", "one project covers the 115 settings and preview flow");
    await boot(page, context, "detail", [{ name: "start00657-3-4K-C.mp4", fileId: "rename-one" }, { name: "START657-CD2.mkv", fileId: "rename-two" }], true);
    const template = "${code}/${title}${suffix}";
    await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog("cloud-panel"));
    await page.locator("#enable115Offline").check();
    const folder = page.locator("#oneOneFiveOfflineFolderId"), rename = page.locator("#oneOneFiveRenameTemplate");
    await folder.fill("12/34");
    await rename.fill(template);
    await page.locator("#saveBtn").click();
    await expect(folder).toBeFocused();
    expect(await folder.evaluate(input => input.validity.patternMismatch)).toBe(true);
    await folder.fill("001234");
    await page.locator("#saveBtn").click();
    await expect.poll(() => page.evaluate(() => {
        const settings = window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").snapshot();
        return [settings.oneOneFiveOfflineFolderId, settings.oneOneFiveRenameTemplate];
    })).toEqual(["001234", template]);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "预览与批量重命名" }).click();
    const preview = page.getByRole("dialog", { name: "START-657 115 重命名预览" });
    await expect(preview).toContainText("→ START-657START-657 Browser Fixture-3-4K-C.mp4");
    await preview.screenshot({ path: info.outputPath("rename-template.png") });
});
