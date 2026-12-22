import { test, expect } from "@playwright/test";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";
import { injectRealLayer } from "../harness/real-layer.js";

test("115 checks on startup before settings open and shares a recent result across pages", async ({ page, context }, info) => {
  test.skip(info.project.name !== "desktop-wide");
  await fulfillHostFixtures(context);
  const inject = async (target, preserveStorage) => {
    await target.goto("https://javdb.com/v/test-id");
    await injectUserscriptRuntime(target, {
      preserveStorage, settingOverrides: { enable115Offline: true, enableLoadReview: "no" },
      beforeUserscriptInjection: async host => {
        await injectRealLayer(host);
        await host.evaluate(() => {
          const send = window.GM_xmlhttpRequest;
          window.checks = 0;
          window.GM_xmlhttpRequest = options => {
            if (!options.url.includes("/offine/downpath")) return send(options);
            window.checks++;
            const response = { state: true, data: [{ user_id: "123" }] };
            queueMicrotask(() => options.onload({ status: 200, response, responseText: JSON.stringify(response), finalUrl: options.url }));
            return { abort() {} };
          };
        });
      },
    });
  };
  const status = target => target.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("offline").login115.state);
  await inject(page, false);
  await expect.poll(() => status(page)).toBe("ready");
  expect(await page.evaluate(() => window.checks)).toBe(1);
  const second = await context.newPage();
  await inject(second, true);
  await expect.poll(() => status(second)).toBe("ready");
  expect(await second.evaluate(() => window.checks)).toBe(0);
  await second.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog("cloud-panel"));
  await expect(second.locator("#one-one-five-state")).toHaveText("已登录");
  await second.locator("#check-one-one-five-login").click();
  await expect.poll(() => second.evaluate(() => window.checks)).toBe(1);
});
