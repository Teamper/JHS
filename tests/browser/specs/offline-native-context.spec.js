import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";
import { injectRealLayer } from "../harness/real-layer.js";

test.beforeEach(({},info)=>test.skip(!["desktop-wide","mobile"].includes(info.project.name),"desktop and touch owners"));

for(const url of ["https://javdb.com/","https://www.javbus.com/"]) {
    test(`offline list context remains attached to the clicked card: ${url}`,async({page,context})=>{
        await fulfillHostFixtures(context);
        await page.goto(url);
        await injectUserscriptRuntime(page,{settingOverrides:{enableLoadReview:"no"}});
        await page.waitForFunction(()=>window.__jhsBrowserDiagnostics.bootstrapPhases["first-ready"]);
        const result=await page.evaluate(()=>{
            const card=document.querySelector(".movie-list .item, .masonry > .item, .masonry > .movie-box");
            const button=document.createElement("button"); card.append(button);
            const info=window.unsafeWindow.pluginManager.getBean("UnifiedOfflinePlugin").getVideoInfo(window.jQuery(button));
            return {carNum:info.carNum,surface:info.surface};
        });
        expect(result).toMatchObject({carNum:"ABC-123",surface:"list-item"});
    });
}

for (const providerId of ["123","115"]) for (const surface of ["javdb-detail","javdb-iframe","javbus-detail"]) {
    test(`${providerId} native magnet click resolves owning movie on ${surface}`,async({page,context})=>{
        await fulfillHostFixtures(context);
        const html=await readFile(new URL("../fixtures/javdb-detail-interactions.html",import.meta.url),"utf8");
        await context.route("https://javdb.com/v/**",route=>route.fulfill({contentType:"text/html",body:html}));
        const busHtml=await readFile(new URL("../fixtures/javbus-detail.html",import.meta.url),"utf8");
        const busTable=busHtml.replace('<div id="magnet-table"><div class="item"><a href="magnet:?xt=urn:btih:0123456789012345678901234567890123456789">fixture magnet</a></div></div>', '<table id="magnet-table"><tbody><tr><td><a href="magnet:?xt=urn:btih:0123456789012345678901234567890123456789">fixture magnet</a></td><td>1GB</td><td>2026-09-09</td></tr></tbody></table>');
        await context.route("https://www.javbus.com/ABC-123",route=>route.fulfill({contentType:"text/html",body:busTable}));
        const settings={enableLoadReview:"no",enableLoadPreviewVideo:"no",needClosePage:"no"};
        await page.goto(surface==="javbus-detail"?"https://www.javbus.com/ABC-123":surface==="javdb-iframe"?"https://javdb.com/":"https://javdb.com/v/test-id");
        await injectUserscriptRuntime(page,{settingOverrides:settings});
        await page.waitForFunction(()=>window.__jhsBrowserDiagnostics.bootstrapPhases["first-ready"]);
        let target=page;
        if(surface==="javdb-iframe") {
            const navigation=page.waitForEvent("framenavigated",{predicate:frame=>frame!==page.mainFrame()&&frame.url().includes("/v/")});
            await page.locator(".movie-list .video-title").click();
            target=await navigation;
            await injectUserscriptRuntime(target,{settingOverrides:settings});
            await target.waitForFunction(()=>window.__jhsBrowserDiagnostics.bootstrapPhases["first-ready"]);
        }
        await target.evaluate(id=>{
            const plugin=window.unsafeWindow.pluginManager.getBean("UnifiedOfflinePlugin");
            if (id === "123") plugin.getRuntimeService("pan123Credential").getStoredToken = async () => "fixture-account";
            window.offlineContextSubmits=[];
            window.offlineContextHistory=[];
            plugin.registry={getCandidates:async()=>[{provider:{id,name:id,isEnabled:async()=>true,submit:async(resource,info)=>window.offlineContextSubmits.push({resource,info})},availability:{authState:"ready"}}],updateAvailability(){}};
            plugin.getRuntimeService("state").appendOfflineHistory=async record=>window.offlineContextHistory.push(record);
        },providerId);
        const button=target.locator(".jhs-offline-native").first();
        await expect(button).toBeVisible();
        await button.click();
        await expect.poll(()=>target.evaluate(()=>window.offlineContextSubmits.length)).toBe(1);
        const result=await target.evaluate(()=>({submits:window.offlineContextSubmits,history:window.offlineContextHistory}));
        expect(result.submits[0].info.carNum).toBe("ABC-123");
        expect(result.submits[0].resource).toMatch(/^magnet:/);
        expect(result.history).toEqual([expect.objectContaining({providerId,carNum:"ABC-123",status:"submitted"})]);
    });
}

test("the offline menu submits to 115 despite an unbound 123 receipt and preserves both destinations", async ({ page, context }, testInfo) => {
    await fulfillHostFixtures(context);
    const html = await readFile(new URL("../fixtures/javdb-detail-interactions.html", import.meta.url), "utf8");
    const resource = "magnet:?xt=urn:btih:" + "a".repeat(40) + "&dn=fixture";
    await context.route("https://javdb.com/v/**", route => route.fulfill({
        contentType: "text/html", body: html.replaceAll("magnet:?xt=urn:btih:fixture", resource),
    }));
    await page.goto("https://javdb.com/v/test-id");
    await injectUserscriptRuntime(page, { beforeUserscriptInjection: injectRealLayer, settingOverrides: {
        enableLoadReview: "no", enableLoadPreviewVideo: "no", enable115Offline: true,
        enable123Offline: true, offlineProviderMode: "ask", enable115OfflineVerify: false,
    } });
    const button = page.locator(".jhs-offline-native").first();
    await expect(button).toBeVisible();
    await page.evaluate(async resource => {
        const controller = window.unsafeWindow.pluginManager.getBean("UnifiedOfflinePlugin");
        controller.pan123Credential.getStoredToken = async () => "fixture-account";
        controller.offline.login115.record("ready");
        controller.BUTTON_COOLDOWN_MS = 10;
        window.cloudCalls = [];
        controller.offline.submitWithIntegration = async (provider, url, options) => {
            options.onMutationDispatch(provider === "one115" ? "42" : undefined);
            window.cloudCalls.push({ provider, url });
            return { taskId: "fixture" };
        };
        const key = await controller.getSubmissionReceiptKey(resource);
        const original = JSON.stringify({ attemptId: "old-123", providerId: "123", state: "pending", at: Date.now() });
        localStorage.setItem(key, original);
        window.readOldReceipt = () => localStorage.getItem(key) === original;
    }, resource);
    const menu = page.getByRole("menu", { name: "选择离线服务" });
    await button.click();
    await expect(menu).toBeVisible();
    await expect(button).toHaveText("离线");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const rect = await menu.boundingBox(), anchor = await button.boundingBox();
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(page.viewportSize().width);
    expect(Math.min(Math.abs(rect.y - anchor.y - anchor.height), Math.abs(rect.y + rect.height - anchor.y))).toBeLessThanOrEqual(10);
    await page.screenshot({ path: testInfo.outputPath("offline-menu.png") });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(button).toBeFocused();
    expect(await page.evaluate(() => window.cloudCalls)).toEqual([]);
    await button.click();
    await menu.getByRole("menuitem", { name: /115/ }).click();
    await expect.poll(() => page.evaluate(() => window.cloudCalls)).toEqual([{ provider: "one115", url: resource }]);
    await expect(menu).toHaveCount(0);
    const mark = page.getByRole("dialog").filter({ hasText: "将此影片标记为已下载" });
    await mark.getByRole("button", { name: "取消", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(button).toHaveText("离线");
    expect(await page.evaluate(() => window.readOldReceipt())).toBe(true);
    await button.click();
    await menu.getByRole("menuitem", { name: /123/ }).click();
    const retry = page.getByRole("dialog", { name: "确认重新提交" });
    await expect(retry).toContainText("123 云盘");
    await expect(retry).toContainText("当前账号新建任务");
    await retry.getByRole("button", { name: "已核实，新建任务" }).click();
    await expect.poll(() => page.evaluate(() => window.cloudCalls.map(call => call.provider))).toEqual(["one115", "pan123"]);
    await mark.getByRole("button", { name: "取消", exact: true }).click();
    await expect(button).toHaveText("离线");
    expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("jhs_offline_receipt_v1:"))
        .map(key => JSON.parse(localStorage.getItem(key)).providerId).sort())).toEqual(["115", "123"]);
});

test("115 authentication failure offers a safe login link only while enabled", async ({ page, context }) => {
    await fulfillHostFixtures(context);
    const html = await readFile(new URL("../fixtures/javdb-detail-interactions.html", import.meta.url), "utf8");
    await context.route("https://javdb.com/v/**", route => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto("https://javdb.com/v/test-id");
    await injectUserscriptRuntime(page, { settingOverrides: {
        enableLoadReview: "no", enableLoadPreviewVideo: "no", enable115Offline: true,
        enable123Offline: false, enable115LoginRedirect: true, offlineProviderMode: "115",
    } });
    await page.waitForFunction(() => window.__jhsBrowserDiagnostics.bootstrapPhases["first-ready"]);
    await page.evaluate(() => {
        const plugin = window.unsafeWindow.pluginManager.getBean("UnifiedOfflinePlugin");
        plugin.offline.submitWithIntegration = async () => { throw Object.assign(new Error("115 未登录"), { code: "AUTH_REQUIRED" }); };
    });
    const button = page.locator(".jhs-offline-native").first();
    await expect(button).toBeVisible();
    await button.click();
    const login = page.locator(".jhs-115-login-link");
    await expect(login).toBeVisible();
    await expect(login).toHaveAttribute("href", "https://115.com");
    await expect(login).toHaveAttribute("rel", "noopener noreferrer");
    await expect(login).toHaveText("登录 115");
    await login.focus();
    await expect(login).toHaveAttribute("data-tip", "https://115.com");
    await expect(login).not.toHaveAttribute("title");
    await expect(page.getByRole("tooltip")).toHaveText("https://115.com");
    await page.evaluate(() => window.settingsService.set("enable115LoginRedirect", false));
    await expect(login).toHaveCount(0);
});
