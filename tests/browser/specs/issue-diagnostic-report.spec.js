import { expect, test } from "@playwright/test";
import { injectRealLayer } from "../harness/real-layer.js";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";

test("copies a safe Issue report from settings and the runtime log dialog", async ({ page, context }, info) => {
    await fulfillHostFixtures(context);
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://javdb.com" });
    await page.goto("https://javdb.com/?token=private-query");
    await injectUserscriptRuntime(page, {
        realFeedback: true, beforeUserscriptInjection: injectRealLayer,
        settingOverrides: { themeMode: "dark", enableClog: "no", autoPage: "no" },
    });
    await page.evaluate(async () => {
        const runtime = window.unsafeWindow, services = window.__jhsBrowserDiagnostics.detailServices;
        await services.storage.set("filter_keyword_title", ["private-keyword"]);
        runtime.clog.warn("Issue fixture warning", { arbitraryField: "private-structured" }, "Bearer private-token");
    });
    await page.evaluate(() => {
        window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog("advanced-panel");
    });
    const settings = page.locator(".layui-layer").filter({ has: page.locator("#saveBtn") });
    await expect(settings.locator("#saveBtn")).toHaveAttribute("data-jhs-settings-ready", "true");
    const diagnostics = settings.locator("#plugin-mgmt-panel .jhs-diagnostics");
    await diagnostics.locator("summary").click();
    await expect(diagnostics.locator("#pm-export-diagnostics")).toBeVisible();
    const copy = diagnostics.locator("#pm-copy-issue-report");
    await copy.click();
    const confirmation = page.getByText("Issue 诊断报告已复制", { exact: true });
    await expect(confirmation).toBeVisible();
    const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());
    const settingsReport = await readClipboard();
    expect(settingsReport).toContain("<summary>JHS 诊断报告 · 7.0.0-dev.");
    expect(settingsReport).toContain("javdb/list</summary>");
    expect(settingsReport).toContain('"filterTitleKeywordsCount": 1');
    expect(settingsReport).toContain('"autoPage": "no"');
    expect(settingsReport).toContain("Issue fixture warning");
    expect(settingsReport).not.toMatch(/private-(keyword|structured|token|query)/);
    await page.mouse.move(0, 0);
    await expect(confirmation).toBeHidden();
    await diagnostics.locator(".jhs-toolbar").screenshot({ path: info.outputPath("issue-report-settings.png") });

    await page.evaluate(async () => {
        const runtime = window.unsafeWindow;
        await navigator.clipboard.writeText("clipboard reset");
        const setting = runtime.pluginManager.getBean("SettingPlugin");
        setting.requestSettingsClose(setting._settingsDialog);
        runtime.clog.openDialog();
    });
    const logDialog = page.locator(".jhs-logger-dialog");
    await expect(logDialog.getByRole("button", { name: "复制全部日志" })).toBeVisible();
    const reportButton = logDialog.getByRole("button", { name: "复制诊断报告" });
    await logDialog.locator(".console-logger-header").screenshot({ path: info.outputPath("issue-report-log-panel.png") });
    await reportButton.click();
    await expect.poll(readClipboard).toContain("<summary>JHS 诊断报告");
    const logReport = await readClipboard();
    expect(logReport).toContain("Issue fixture warning");
    expect(logReport).not.toMatch(/private-(keyword|structured|token|query)/);
});
