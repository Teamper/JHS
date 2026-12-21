import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";
import { injectRealLayer } from "../harness/real-layer.js";

const fixture = fileURLToPath(new URL("../../fixtures/integrations/one115/files.torrent", import.meta.url));

test("115 selects original torrent indices before submitting and cancels without a receipt", async ({ page, context }, info) => {
    test.skip(!["desktop-wide", "mobile-small", "mobile-landscape"].includes(info.project.name));
    await fulfillHostFixtures(context);
    await page.goto("https://javdb.com/v/test-id", { waitUntil: "domcontentloaded" });
    await injectUserscriptRuntime(page, {
        beforeUserscriptInjection: injectRealLayer,
        settingOverrides: { enable123Offline: false, enable115Offline: true, enable115OfflineFileSelection: true },
    });
    await page.evaluate(() => {
        const controller = window.unsafeWindow.pluginManager.getBean("UnifiedOfflinePlugin");
        const button = window.jQuery('<button type="button">离线</button>').appendTo(document.body);
        const resource = "magnet:?xt=urn:btih:8DF7EFD861943BAC351A2D740D3671672288C0EA";
        window.submissions = [];
        controller.offline.getAccountIdentity = async () => ({ accountId: "1234" });
        controller.offline.submitWithIntegration = async (provider, _url, options) => {
            options.onMutationDispatch();
            window.submissions.push([provider, options.selection.indices]);
            return { success: true };
        };
        window.startSelection = () => {
            window.pendingSelection = controller.submitResource({}, resource, button, { carNum: "MNGS-095" });
        };
        window.startSelection();
    });
    const dialog = page.locator(".jhs-115-offline-files");
    await expect(dialog).toBeVisible();
    expect(await page.evaluate(async () => (await navigator.locks.query()).held.filter(l => l.name.startsWith("jhs_offline_submit_v1:")))).toEqual([]);
    await dialog.getByRole("button", { name: "取消" }).click();
    await page.evaluate(() => window.pendingSelection);
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => window.submissions)).toEqual([]);
    await page.evaluate(() => window.startSelection());
    await dialog.locator('input[type="file"]').setInputFiles(fixture);
    const selected = dialog.locator('input[type="checkbox"]:checked');
    await expect(selected).toHaveCount(3);
    await dialog.locator('input[value="4"]').uncheck();
    const submit = dialog.getByRole("button", { name: "提交所选（2）" });
    await submit.scrollIntoViewIfNeeded();
    await expect(submit).toBeInViewport({ ratio: 0.95 });
    await submit.click();
    await page.evaluate(() => window.pendingSelection);
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => window.submissions)).toEqual([["one115", [1, 3]]]);
});
