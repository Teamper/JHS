import { expect, test } from "@playwright/test";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";
import { injectRealLayer } from "../harness/real-layer.js";

test.beforeEach(({}, info) => test.skip(!["desktop-wide", "mobile"].includes(info.project.name), "桌面及移动端磁力验车覆盖"));

const sampleSvg = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='90'%3E%3Crect width='160' height='90' fill='%233b6ea5'/%3E%3C/svg%3E";

async function bootFc2Magnets(page, context, theme = "light") {
    await fulfillHostFixtures(context);
    await page.goto("https://javdb.com/users/collection_codes?movieId=fixture-id&carNum=FC2-1234567&url=https%3A%2F%2Fjavdb.com%2Fv%2Ffixture-id&source=fc2");
    await injectUserscriptRuntime(page, {
        hostStyles: true,
        realFeedback: true,
        beforeUserscriptInjection: injectRealLayer,
        settingOverrides: {
            themeMode: theme,
            enableLoadReview: "no",
            enableLoadRelated: "no",
            enableLoadScreenShot: "no",
            enableLoadOtherSite: "no",
        },
    });
    await expect(page.locator('.jhs-fc2-workspace[data-jhs-fc2-mode="page"]')).toBeVisible();
    await page.evaluate(async () => {
        const fc2 = window.unsafeWindow.pluginManager.getBean("Fc2Plugin");
        const hub = fc2.featureMagnetHubAdapter;
        window.__inspectCalls = [];
        fc2.getRuntimeService("magnet").listNative = async () => [];
        hub.resourceSettings.getBuiltInSources = async () => [{ id: "sukebei", enabled: true }];
        hub.resourceSettings.getMagnetSources = async () => [];
        hub.magnet.getBuiltInSources = () => [{ id: "sukebei", name: "Sukebei", enabled: true, baseUrl: "https://sukebei.nyaa.si" }];
        hub.magnet.searchSource = async (_id, keyword) => [
            { title: `FC2-${keyword} sample`, magnet: `magnet:?xt=urn:btih:${"1".repeat(40)}`, source: "sukebei", seeders: 12, size: "2.0 GiB" },
        ];
        hub.magnet.inspect = async (magnet, { scope }) => {
            window.__inspectCalls.push({ magnet, disposedAtStart: scope.disposed });
            return window.__inspectHandler(magnet, scope);
        };
        const workspace = window.jQuery(".jhs-fc2-workspace");
        const owned = workspace.data("jhsFc2Context");
        await fc2.fetchAndRenderNativeMagnets(owned, "fixture-id");
    });
    await page.getByRole("button", { name: "搜索第三方磁力", exact: true }).click();
    await expect(page.locator(".magnet-result")).toHaveCount(1);
}

for (const theme of ["light", "dark"]) {
    test(`Magnet inspection renders metadata, opens screenshot viewer, and closes cleanly (${theme})`, async ({ page, context }) => {
        await bootFc2Magnets(page, context, theme);
        await page.evaluate((imgUrl) => {
            window.__inspectHandler = async () => ({
                name: "FC2-1234567.mp4",
                type: "video",
                fileType: "mp4",
                sizeBytes: 2 * 1024 ** 3,
                count: 3,
                screenshots: [imgUrl, imgUrl],
            });
        }, sampleSvg);

        const inspectBtn = page.locator("[data-jhs-magnet-inspect]").first();
        await expect(inspectBtn).toHaveText("验车");
        await inspectBtn.click();

        const dialog = page.getByRole("dialog", { name: "磁力验车", exact: true });
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText("FC2-1234567.mp4");
        await expect(dialog).toContainText("video");
        await expect(dialog).toContainText("mp4");
        await expect(dialog).toContainText("2 GB");
        await expect(dialog).toContainText("3 个文件");

        const thumbs = dialog.locator(".jhs-magnet-inspection__thumb");
        await expect(thumbs).toHaveCount(2);
        const overflow = await dialog.evaluate(node => node.scrollWidth > node.clientWidth + 1);
        expect(overflow).toBe(false);

        await thumbs.first().click();
        const viewer = page.locator(".jhs-image-viewer.viewer-in");
        await expect(viewer).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.locator(".jhs-image-viewer")).toHaveCount(0);
        await expect(dialog).toBeVisible();

        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
    });
}

test("Magnet inspection supports retry on timeout, non-retryable errors, and empty screenshots", async ({ page, context }) => {
    await bootFc2Magnets(page, context);
    await page.evaluate(() => {
        let count = 0;
        window.__inspectHandler = async () => {
            count++;
            if (count === 1) throw Object.assign(new Error("timeout"), { code: "TIMEOUT" });
            if (count === 2) return { name: "Recovered", type: "video", fileType: "mkv", sizeBytes: 1024, count: 1, screenshots: [] };
            throw Object.assign(new Error("not found"), { code: "NOT_FOUND" });
        };
    });

    await page.locator("[data-jhs-magnet-inspect]").first().click();
    const dialog = page.getByRole("dialog", { name: "磁力验车", exact: true });
    await expect(dialog).toContainText("超时");
    await dialog.getByRole("button", { name: "重试", exact: true }).click();
    await expect(dialog).toContainText("Recovered");
    await expect(dialog).toContainText("暂无截图");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    await page.locator("[data-jhs-magnet-inspect]").first().click();
    await expect(dialog).toContainText("未找到");
    await expect(dialog.getByRole("button", { name: "重试", exact: true })).toHaveCount(0);
});
