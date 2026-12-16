import { expect, test } from "@playwright/test";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";
import { injectRealLayer } from "../harness/real-layer.js";

test("App login registers once, enables browsing and keeps public requests anonymous", async ({ page, context }, info) => {
    test.skip(!["desktop-wide", "mobile"].includes(info.project.name));
    await fulfillHostFixtures(context);
    await page.goto("https://javdb.com/v/test-id");
    await injectUserscriptRuntime(page, {
        hostStyles: true, realFeedback: true,
        settingOverrides: { enableJavDbApp: "no", enableLoadReview: "no", enableLoadRelated: "no" },
        beforeUserscriptInjection: async host => {
            await injectRealLayer(host);
            await host.evaluate(() => {
                const original = window.GM_xmlhttpRequest;
                let included = false;
                window.GM_xmlhttpRequest = options => {
                    const url = new URL(options.url);
                    if (url.hostname !== "jdforrepam.com") return original(options);
                    if (url.pathname === "/api/v2/devices") {
                        window.appDeviceRequests = (window.appDeviceRequests || 0) + 1;
                        queueMicrotask(() => options.onload({ status: 200, finalUrl: url.href, responseText: JSON.stringify({
                            success: 1, data: { device_id: "fixture", device_secret: "fixture-device" },
                        }) }));
                        return { abort() {} };
                    }
                    if (url.pathname === "/api/v1/lists/list1/movie_actions") included = new URLSearchParams(options.data).get("name") === "add";
                    const data = {
                        "/api/v1/lists/simple": { lists: [{ id: "list1", name: "示例清单", has_movie: included }] },
                        "/api/v4/movies/M1": { movie: { id: "M1", number: "ABC-123" } },
                        "/api/v1/lists/list1/movie_actions": {},
                        "/api/v1/auth/captcha": { captcha_type: "image", captcha_key: "fix", image: "iVBORw0KGgo=", expires_in: 300 },
                        "/api/v1/sessions": { token: "fixture-token" },
                        "/api/v1/startup": { settings: {} },
                        "/api/v1/users": { id: 42 },
                        "/api/v1/lists": { lists: [{ id: "list1", name: "示例清单", movies_count: 2 }] },
                        "/api/v1/lists/related": { lists: [{ id: "list1", name: "示例清单", movies_count: 2 }] },
                        "/api/v1/lists/list1": { list: { id: "list1", name: "示例清单" } },
                        "/api/v1/movies/tags": { movies: [{ id: "M1", number: "ABC-123", title: "<b>原文</b>" }] },
                    }[url.pathname];
                    const ok = data && options.headers["X-JD-Device"] === "fixture" &&
                        (["/api/v1/users", "/api/v1/lists", "/api/v1/lists/simple", "/api/v4/movies/M1", "/api/v1/lists/list1/movie_actions"].includes(url.pathname) ? options.headers.Authorization === "Bearer fixture-token" : !options.headers.Authorization);
                    queueMicrotask(() => options.onload({ status: 200, finalUrl: url.href, responseText: JSON.stringify({ success: ok ? 1 : 0, data }) }));
                    return { abort() {} };
                };
            });
        },
    });
    await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog("browse-panel"));
    const field = page.locator('[data-jhs-setting="enableJavDbApp"] input');
    await expect(field).not.toBeChecked();
    await expect(page.locator("style#jhs-app-library")).toHaveCount(0);
    await page.locator('[data-jhs-open="javdb-app"]').click({ timeout: 5000 });
    const app = page.locator(".jhs-app-library");
    await expect(page.locator("style#jhs-app-library")).toHaveCount(1);
    const click = name => app.getByRole("button", { name, exact: true }).click({timeout:5000});
    await expect(app.getByPlaceholder("密钥")).toHaveCount(0);
    await expect(app.getByPlaceholder("凭证 ID")).toHaveCount(0);
    await expect(app.getByPlaceholder("账号")).toBeVisible();
    expect(await page.evaluate(() => window.appDeviceRequests)).toBe(1);
    await click("获取验证码");
    await expect(app.locator("img")).toHaveAttribute("src", /^data:image/);
    await app.getByPlaceholder("账号").fill("fixture");
    await app.getByPlaceholder("密码").fill("fixture-password");
    await app.getByPlaceholder("验证码").fill("123");
    await click("登录");
    await expect(app).toContainText("登录成功");
    await click("检查登录");
    await expect(app).toContainText("登录有效");
    await page.keyboard.press("Escape");
    await expect(app).toHaveCount(0);
    await expect(field).toBeChecked();
    await expect.poll(() => page.evaluate(() => window.settingsService.snapshot().enableJavDbApp)).toBe("yes");
    await page.keyboard.press("Escape");
    await expect(field).not.toBeVisible();
    await page.locator(".jhs-related-panel button").first().click();
    await expect(page.locator(".jhs-related-title")).toContainText("示例清单");
    await expect(page.getByRole("button", { name: "浏览作品" })).toHaveCount(0);
    await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog("browse-panel"));
    await page.locator('[data-jhs-open="javdb-app"]').click({ timeout: 5000 });
    await expect(page.locator("style#jhs-app-library")).toHaveCount(1);
    await app.getByRole("combobox", { name: "浏览分类" }).click({ timeout: 5000 });
    await page.getByRole("option", { name: "我的清单" }).click({ timeout: 5000 });
    await click("查看");
    await click("示例清单");
    await expect(app.getByRole("link")).toContainText("ABC-123 · <b>原文</b>");
    await expect(app.locator("b")).toHaveCount(0);
    await click("管理");
    await expect(app).toContainText("用户 42");
    await click("加入清单");
    await expect(app).toContainText("移出清单");
    await click("账号与连接");
    await click("退出 App 账号");
    await expect(app).toContainText("已清除本地登录会话");
    expect(await page.evaluate(() => window.appDeviceRequests)).toBe(1);
});

test("Fresh installs register with the bundled application key without extra setup", async ({ page, context }) => {
    await fulfillHostFixtures(context);
    await page.goto("https://javdb.com/");
    await injectUserscriptRuntime(page, {
        hostStyles: true,
        beforeUserscriptInjection: async host => {
            await injectRealLayer(host);
            await host.evaluate(() => {
                const original = window.GM_xmlhttpRequest;
                window.GM_xmlhttpRequest = options => {
                    const url = new URL(options.url);
                    if (url.hostname !== "jdforrepam.com") return original(options);
                    if (url.pathname === "/api/v2/devices") {
                        window.appRegistration = { count: (window.appRegistration?.count || 0) + 1, key: options.headers["X-JD-Key"] };
                    }
                    const data = url.pathname === "/api/v2/devices"
                        ? { device_id: "fixture", device_secret: "fixture-device" } : { settings: {} };
                    queueMicrotask(() => options.onload({ status: 200, finalUrl: url.href, responseText: JSON.stringify({
                        success: 1, data,
                    }) }));
                    return { abort() {} };
                };
            });
        },
    });
    await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog("browse-panel"));
    await expect(page.locator("style#jhs-app-library")).toHaveCount(0);
    await page.locator('[data-jhs-open="javdb-app"]').click({ timeout: 5000 });
    await expect(page.locator("style#jhs-app-library")).toHaveCount(1);
    const app = page.locator(".jhs-app-library");
    await app.getByRole("button", { name: "账号与连接" }).click();
    await expect(app.getByPlaceholder("账号")).toBeVisible();
    await expect(app.getByPlaceholder("密钥")).toHaveCount(0);
    await expect(app.getByPlaceholder("凭证 ID")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.appRegistration)).toEqual({ count: 1, key: "zgderkluz0" });
    await expect(page.locator('[data-jhs-setting="enableJavDbApp"] input')).toBeChecked();
});

test("App opt-out is saved through the full settings draft", async ({ page, context }) => {
    await fulfillHostFixtures(context);
    await page.goto("https://javdb.com/");
    await injectUserscriptRuntime(page, { hostStyles: true, beforeUserscriptInjection: injectRealLayer });
    await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog("browse-panel"));
    const field = page.locator('[data-jhs-setting="enableJavDbApp"] input');
    const snapshot = () => page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").snapshot().enableJavDbApp);
    await expect(field).toBeChecked();
    await field.uncheck({ timeout: 5000 });
    expect(await snapshot()).toBe("yes");
    await page.locator("#saveBtn").click();
    await expect.poll(snapshot).toBe("no");
    await page.locator('[data-jhs-open="javdb-app"]').click({ timeout: 5000 });
    await expect(page.locator(".jhs-app-library")).toBeVisible();
});

test("FC2 credits open by choice, paginate and collapse", async ({ page, context }) => {
    await fulfillHostFixtures(context);
    await page.goto("https://javdb.com/users/collection_codes?movieId=fixture-id&carNum=FC2-4995326&url=https%3A%2F%2Fjavdb.com%2Fv%2Ffixture-id&source=fc2");
    await injectUserscriptRuntime(page, {
        hostStyles: true, realFeedback: true,
        settingOverrides: { enableLoadReview: "no", enableLoadRelated: "no", enableLoadScreenShot: "no", translateTitle: "no" },
        beforeUserscriptInjection: async host => {
            await injectRealLayer(host);
            await host.evaluate(() => {
                const original = window.GM_xmlhttpRequest;
                window.GM_xmlhttpRequest = options => {
                    const url = new URL(options.url);
                    if (url.hostname !== "fc2cmadb.com") return original(options);
                    const n = Number(url.searchParams.get("page"));
                    const props = n ? { actress: { id: 42 }, articles: { current_page: n, last_page: 2, data: [{ video_id: 12340 + n, title: "作品" }] } }
                        : { article: { video_id: 4995326, title: "示例影片" }, actresses: [{ id: 42, name: "演员甲" }] };
                    const data = '<script data-page="app">' + JSON.stringify({ props }) + '</script>';
                    queueMicrotask(() => options.onload({ status: 200, response: data, responseText: data, responseHeaders: "content-type: text/html", finalUrl: url.href }));
                    return { abort() {} };
                };
            });
        },
    });
    const toggle = page.getByRole("button", { name: "FC2CMADB 演员与作品" });
    await toggle.click({timeout:5000});
    await page.getByRole("button", { name: "查看 演员甲 的作品" }).click({timeout:5000});
    const works = page.locator(".jhs-fc2-works");
    await expect(works).toContainText("FC2-12341");
    await works.getByText("下一页").click();
    await expect(works).toContainText("FC2-12342");
    await toggle.click();
    await expect(works).toBeEmpty();
});


test("Existing App login enables the initial default but respects a later manual opt-out", async ({ page, context }) => {
    await fulfillHostFixtures(context);
    await page.goto("https://javdb.com/");
    await injectUserscriptRuntime(page, {
        beforeUserscriptInjection: host => host.evaluate(() => window.GM_setValue("jhs_appAuthorization", "existing-fixture")),
    });
    const setting = () => page.evaluate(() => window.settingsService.snapshot().enableJavDbApp);
    await expect.poll(setting).toBe("yes");
    await page.evaluate(() => window.settingsService.set("enableJavDbApp", "no"));
    await page.reload();
    await injectUserscriptRuntime(page, { preserveStorage: true });
    await expect.poll(setting).toBe("no");
});
