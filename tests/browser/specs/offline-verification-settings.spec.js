import { expect, test } from "@playwright/test";
import { boot } from "../harness/ui-root-scenes.js";
import { clickSettingsCategory } from "../harness/settings-navigation.js";

test.beforeEach(({}, info) => test.skip(!["desktop-wide", "mobile"].includes(info.project.name), "桌面及移动端云盘校验设置覆盖"));

test("115 verification settings disable/indent dependents until both toggles are enabled and defer persistence until bottom-bar save", async ({ page, context }) => {
    await boot(page, context, "light", {
        settingOverrides: {
            enable115Offline: false,
            enable115OfflineVerify: false,
            oneOneFiveVerifyMinSizeMB: 150,
            enable115CleanupFailedTasks: false,
            enable115CleanupJunkFiles: false,
        },
    });

    await page.evaluate(() => {
        const plugin = window.unsafeWindow.pluginManager.getBean("SettingPlugin");
        const registry = plugin.getRuntimeService("settingsRegistry");
        const ensure = (descriptor) => { if (!registry.get(descriptor.key)) registry.register(descriptor); };
        ensure({ key: "enable115OfflineVerify", owner: "OfflineFeature", label: "115 离线后校验", section: "cloud", type: "boolean", defaultValue: false, effect: "live", surfaces: ["full"] });
        ensure({ key: "oneOneFiveVerifyMinSizeMB", owner: "OfflineFeature", label: "最小视频体积 (MB)", section: "cloud", type: "number", defaultValue: 150, min: 1, max: 102400, step: 1, effect: "live", surfaces: ["full"] });
        ensure({ key: "enable115CleanupFailedTasks", owner: "OfflineFeature", label: "自动清理失败任务", section: "cloud", type: "boolean", defaultValue: false, effect: "live", surfaces: ["full"] });
        ensure({ key: "enable115CleanupJunkFiles", owner: "OfflineFeature", label: "自动清理无关文件", section: "cloud", type: "boolean", defaultValue: false, effect: "live", surfaces: ["full"] });
        plugin.openSettingDialog("cloud-panel");
    });

    const dialog = page.locator(".layui-layer").filter({ has: page.locator("#saveBtn") });
    await expect(dialog.locator("#saveBtn")).toHaveAttribute("data-jhs-settings-ready", "true");
    await clickSettingsCategory(dialog.locator('[data-panel="cloud-panel"]'));

    const disclosure = dialog.locator("details.jhs-setting-disclosure:has(#enable115OfflineVerify)");
    await expect(disclosure).toHaveCount(1);
    await expect(disclosure).not.toHaveAttribute("open", "");
    await disclosure.locator("summary").click();
    await expect(dialog.locator("#enable115OfflineVerify")).toBeVisible();
    await expect(disclosure).toContainText("离线后核验并自动重命名");

    const selection = dialog.locator("#enable115OfflineFileSelection");
    await expect(selection).toBeDisabled();
    await expect(dialog.locator("#oneOneFiveOfflineFolderId")).toBeDisabled();
    await expect(dialog.locator("#enable115LoginRedirect")).toBeDisabled();
    await expect(dialog.locator("#enable115OfflineVerify")).toBeDisabled();
    await expect(dialog.locator("#oneOneFiveRenameTemplate")).toBeDisabled();

    const dependentKeys = ["oneOneFiveVerifyMinSizeMB", "enable115CleanupFailedTasks", "enable115CleanupJunkFiles"];
    for (const key of dependentKeys) {
        const row = dialog.locator(`[data-jhs-setting="${key}"]`);
        await expect(row).toHaveClass(/jhs-setting-row--indent/);
        await expect(dialog.locator(`#${key}`)).toBeDisabled();
    }

    await dialog.locator("#enable115Offline").check();
    await expect(selection).toBeEnabled();
    await expect(dialog.locator("#oneOneFiveOfflineFolderId")).toBeEnabled();
    await expect(dialog.locator("#enable115OfflineVerify")).toBeEnabled();
    await expect(selection).not.toBeChecked();
    await selection.check();
    for (const key of dependentKeys) {
        await expect(dialog.locator(`#${key}`)).toBeDisabled();
    }

    await dialog.locator("#enable115OfflineVerify").check();
    await expect(dialog.locator("#oneOneFiveRenameTemplate")).toBeEnabled();
    for (const key of dependentKeys) {
        await expect(dialog.locator(`#${key}`)).toBeEnabled();
    }

    await dialog.locator("#oneOneFiveVerifyMinSizeMB").fill("300");
    await dialog.locator("#oneOneFiveVerifyMinSizeMB").dispatchEvent("change");
    await dialog.locator("#enable115CleanupFailedTasks").check();

    // Uncommitted until Save button is clicked.
    const beforeSave = await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").snapshot());
    expect(Boolean(beforeSave.enable115Offline)).toBe(false);
    expect(Boolean(beforeSave.enable115OfflineFileSelection)).toBe(false);
    expect(Boolean(beforeSave.enable115OfflineVerify)).toBe(false);

    await dialog.locator("#saveBtn").click();
    await expect(dialog.locator("#saveBtn")).toHaveAttribute("data-jhs-dirty-count", "0");

    const afterSave = await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").snapshot());
    expect(afterSave.enable115Offline).toBe(true);
    expect(afterSave.enable115OfflineFileSelection).toBe(true);
    expect(afterSave.enable115OfflineVerify).toBe(true);
    expect(afterSave.oneOneFiveVerifyMinSizeMB).toBe(300);
    expect(afterSave.enable115CleanupFailedTasks).toBe(true);

    await dialog.locator("#enable115OfflineVerify").uncheck();
    for (const key of dependentKeys) {
        await expect(dialog.locator(`#${key}`)).toBeDisabled();
    }
});
