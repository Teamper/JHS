import { clickSettingsCategory } from "../harness/settings-navigation.js";
import { expect, test } from "@playwright/test";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";
import { injectRealLayer } from "../harness/real-layer.js";

for (const defaultQuickFilterTab of ["blockedItems", "filter"]) test(`blocked default ${defaultQuickFilterTab} agrees with settings and remains selectable`, async ({ context, page }, info) => {
  test.skip(!["desktop-wide", "mobile"].includes(info.project.name), "desktop and mobile default-filter compatibility");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/");
  await injectUserscriptRuntime(page, { settingOverrides: { defaultQuickFilterTab, enableLoadReview: "no" } });
  await expect.poll(() => page.evaluate(() => window.unsafeWindow.pluginManager.getBean("ListPagePlugin").activeQuickFilter)).toBe("blockedItems");
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog("browse-panel"));
  const select = page.locator("#defaultQuickFilterTab");
  await expect(select).toHaveValue("blockedItems");
  await expect(select.locator("option")).toHaveCount(13);
  await expect(select.locator('option[value="favoriteActress"]')).toHaveText("收藏演员");
  await expect(select.locator('option[value="rated"]')).toHaveText("已评分");
  await expect(select.locator('option[value="blockedItems"]')).toHaveText("屏蔽项");
  await page.evaluate(async () => {
    window.jQuery("#defaultQuickFilterTab").val("undownloaded").trigger("change");
    await window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").waitForIdle();
  });
  await expect(select).toHaveValue("undownloaded");
  await page.locator("#saveBtn").click();
  await expect.poll(() => page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").snapshot().defaultQuickFilterTab)).toBe("undownloaded");
  await page.evaluate(async () => {
    window.jQuery("#defaultQuickFilterTab").val("blockedItems").trigger("change");
    await window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").waitForIdle();
  });
  await page.locator("#saveBtn").click();
  await expect.poll(() => page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").snapshot().defaultQuickFilterTab)).toBe("blockedItems");
});

test("feature disabled leaves no dead list button", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers capability rendering");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page, { disabledPlugins: ["NewVideoPlugin", "BlacklistPlugin"] });
  await expect.poll(() => page.evaluate(() => window.isListPage)).toBe(true);
  await expect(page.locator("#newVideoBtn")).toHaveCount(0);
  await expect(page.locator("#blacklistBtn")).toHaveCount(0);
  await expect(page.locator("#jhs-library-blacklist-feature")).toHaveCount(0);
  await expect(page.locator("#waitCheckBtn")).toHaveCount(1);
});

test("third-party and copy card actions follow their live settings", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers the list-card site/copy switches");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page, { settingOverrides: { enableSiteSvg: "yes", enableCopySvg: "yes" } });
  await expect(page.locator(".siteSvg").first()).toHaveCSS("display", "block");
  await expect(page.locator(".copySvg").first()).toHaveCSS("display", "block");

  await page.evaluate(async () => {
    const settings = window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings");
    await settings.set("enableSiteSvg", "no");
    await settings.set("enableCopySvg", "no");
  });
  await expect(page.locator(".siteSvg").first()).toHaveCSS("display", "none");
  await expect(page.locator(".copySvg").first()).toHaveCSS("display", "none");

  await page.evaluate(async () => {
    const settings = window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings");
    await settings.set("enableSiteSvg", "yes");
    await settings.set("enableCopySvg", "yes");
  });
  await expect(page.locator(".siteSvg").first()).toHaveCSS("display", "block");
  await expect(page.locator(".copySvg").first()).toHaveCSS("display", "block");
});

test("card video entry follows master switch and retains native fallback with DMM off", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers the list-card DMM button switches");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page, { settingOverrides: { enableVideoSvg: "yes", enablePreviewVideo: "yes", enableLoadPreviewVideo: "yes" } });
  const videoButton = page.locator(".videoSvg").first();
  await expect(videoButton).toHaveCSS("display", "flex");

  await page.evaluate(async () => {
    const settings = window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings");
    await settings.set("enableVideoSvg", "no");
  });
  await expect(videoButton).toHaveCSS("display", "none");
  await page.evaluate(async () => {
    const settings = window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings");
    await settings.set("enableVideoSvg", "yes");
  });
  await expect(videoButton).toHaveCSS("display", "flex");

  await page.evaluate(async () => {
    const settings = window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings");
    await settings.set("enablePreviewVideo", "no");
  });
  await expect(videoButton).toHaveCSS("display", "none");
  await page.evaluate(async () => {
    const settings = window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings");
    await settings.set("enablePreviewVideo", "yes");
    await settings.set("enableLoadPreviewVideo", "no");
  });
  await expect(videoButton).toHaveCSS("display", "flex");
  await page.evaluate(async () => {
    const settings = window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings");
    await settings.set("enableLoadPreviewVideo", "yes");
  });
  await expect(videoButton).toHaveCSS("display", "flex");
});

test("Library Feature owns blacklist behavior without registering the legacy plugin", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers blacklist runtime ownership");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);
  const ownership = await page.evaluate(() => {
    return {
      style: document.getElementById("jhs-library-blacklist-feature")?.textContent.includes(".jhs-blacklist-layout") ?? false,
      contribution: window.__jhsBrowserDiagnostics.diagnostics.exportSnapshot().activeContributions.includes("library.blacklist"),
    };
  });
  expect(ownership).toEqual({ style: true, contribution: true });
});

test("Library Feature owns the blacklist workspace filter and actor deletion flow", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers the blacklist workspace");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page, { settingOverrides: { enableCheckBlacklist: "no", enableCheckFavoriteActress: "no", enableCheckNewVideo: "no" } });
  const starId = "feature-blacklist-workspace-actor";
  await page.evaluate(async ({ starId }) => {
    await window.stateService.addBlacklistItem({
      starId, name: "Synthetic Workspace Actor", allName: ["Workspace Alias"], role: "actor", movieType: "censored",
      url: "https://javdb.com/actors/workspace-actor?t=censored", createTime: "2026-09-27", lastPublishTime: "2026-09-20",
    });
  }, { starId });

  await page.locator(".jhs-commandbar__more .jhs-commandbar__menu-toggle").click();
  await page.locator("#blacklistBtn").click();
  await expect(page.locator(".jhs-blacklist-layout")).toBeVisible();
  await expect(page.locator("#checkBlacklistBtn")).toBeVisible();
  await expect(page.locator(".tabulator-row", { hasText: "Synthetic Workspace Actor" })).toHaveCount(1);
  await page.locator("#searchValue").fill("Workspace Alias");
  await expect(page.locator(".tabulator-row", { hasText: "Synthetic Workspace Actor" })).toHaveCount(1);
  await page.locator("#searchValue").fill("no-such-blacklist-actor");
  await expect(page.locator(".tabulator-row")).toHaveCount(0);
  await expect(page.locator("#table-container")).toContainText("暂无符合筛选的黑名单记录");
  await page.locator("#searchValue").fill("");
  const row = page.locator(".tabulator-row", { hasText: "Synthetic Workspace Actor" });
  await row.locator(".delete-btn").click();
  await page.locator(".layui-layer-btn").getByText("解除屏蔽", { exact: true }).last().click();
  await expect.poll(() => page.evaluate(async ({ starId }) => (await window.stateService.getBlacklist()).some(item => item.starId === starId), { starId })).toBe(false);
  await expect(page.locator(".tabulator-row", { hasText: "Synthetic Workspace Actor" })).toHaveCount(0);
});

test("actor blacklist confirmation renders escaped names and stores the current page result", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers blacklist actor entry and real HTML rendering");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/actors/feature-blacklist-add?sort_type=1&page=2&t=d", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    const list = document.querySelector(".movie-list");
    if (!list) throw new Error("JavDB actor movie-list fixture is missing");
    const toolbar = document.createElement("div");
    toolbar.className = "toolbar";
    const actorName = document.createElement("h2");
    actorName.className = "actor-section-name";
    actorName.textContent = 'Actor <img id="blacklist-injection" src=x onerror="window.__blacklistInjected=true">';
    toolbar.append(actorName);
    const role = document.createElement("div");
    role.className = "section-meta";
    role.textContent = "男優";
    toolbar.append(role);
    const type = document.createElement("div");
    type.className = "section-meta";
    type.textContent = "無碼";
    toolbar.append(type);
    list.before(toolbar);
    list.replaceChildren();
    const card = document.createElement("div");
    card.className = "item";
    const link = document.createElement("a");
    link.href = "/v/blacklist-entry-synthetic";
    const title = document.createElement("div");
    title.className = "video-title";
    const code = document.createElement("strong");
    code.textContent = "BLACKLIST-ENTRY-001";
    title.append(code, document.createTextNode(" Synthetic blacklist entry"));
    const date = document.createElement("div");
    date.className = "meta";
    date.textContent = "2026-09-27";
    link.append(title, date);
    card.append(link);
    list.append(card);
    document.querySelector(".pagination-next")?.remove();
  });
  await injectUserscriptRuntime(page, { settingOverrides: { enableCheckBlacklist: "no", enableCheckFavoriteActress: "no", enableCheckNewVideo: "no" }, beforeUserscriptInjection: injectRealLayer });

  await expect(page.locator("#addBlacklistBtn")).toBeVisible();
  await page.locator("#addBlacklistBtn").click();
  const dialog = page.locator(".layui-layer-dialog");
  await expect(dialog).toBeVisible();
  const renderedPrompt = await dialog.evaluate((element) => ({
    injectedNode: Boolean(element.querySelector("#blacklist-injection")),
    message: element.textContent,
  }));
  expect(renderedPrompt.injectedNode).toBe(false);
  expect(renderedPrompt.message).toContain('<img id="blacklist-injection"');
  expect(renderedPrompt.message).toContain("当前不是第一页");
  await dialog.locator(".layui-layer-btn").getByText("屏蔽", { exact: true }).click();
  await expect.poll(() => page.evaluate(async () => {
    const actors = await window.stateService.getBlacklist();
    const cars = await window.stateService.getBlacklistCarList();
    return {
      actor: actors.find((item) => item.starId === "feature-blacklist-add"),
      car: cars.find((item) => item.carNum === "BLACKLIST-ENTRY-001"),
    };
  })).toMatchObject({
    actor: { name: 'Actor <img id="blacklist-injection" src=x onerror="window.__blacklistInjected=true">', role: "actor", movieType: "uncensored", url: "https://javdb.com/actors/feature-blacklist-add?t=d" },
    car: { names: 'Actor <img id="blacklist-injection" src=x onerror="window.__blacklistInjected=true">', status: "filter", starId: "feature-blacklist-add" },
  });
  expect(await page.evaluate(() => window.__blacklistInjected === true)).toBe(false);
});

test("tag blacklist confirmation renders external category text with real Layer", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers the category confirmation sink");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/tags?tag=14", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    const tag = document.createElement("span");
    tag.id = "jhs-check-tag";
    tag.textContent = '<img id="category-injection" src=x onerror="window.__categoryInjected=true">';
    document.querySelector("main")?.prepend(tag);
  });
  await injectUserscriptRuntime(page, { settingOverrides: { enableCheckBlacklist: "no", enableCheckFavoriteActress: "no", enableCheckNewVideo: "no" }, beforeUserscriptInjection: injectRealLayer });

  await expect(page.locator("#addBlacklistBtn")).toBeVisible();
  await page.locator("#addBlacklistBtn").click();
  const dialog = page.locator(".layui-layer-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("#category-injection")).toHaveCount(0);
  await expect(dialog).toContainText('<img id="category-injection" src=x onerror="window.__categoryInjected=true">');
  expect(await page.evaluate(() => window.__categoryInjected === true)).toBe(false);
  await dialog.locator(".layui-layer-btn").getByText("取消", { exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("screenshot master switch OFF removes detail screenshot UI", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers screenshot gating");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/v/test-id", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    const preview = document.createElement("div");
    preview.className = "preview-images";
    const anchor = document.createElement("a");
    anchor.className = "tile-item";
    anchor.href = "#fixture";
    anchor.textContent = "原生图片";
    preview.append(anchor);
    document.querySelector("main")?.append(preview);
  });
  await injectUserscriptRuntime(page);
  await expect(page.locator(".screen-container")).toHaveCount(1);
  expect(await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("ScreenShotPlugin"))).toBeUndefined();
  expect(await page.evaluate(() => window.__jhsBrowserDiagnostics.getContributionDescriptors().some(item => item.name === "ScreenShotPlugin"))).toBe(true);
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").set("enableLoadScreenShot", "no"));
  await page.waitForTimeout(300);
  await expect(page.locator(".screen-container")).toHaveCount(0);
  await expect(page.locator(".jhs-screenshot-providers")).toHaveCount(0);
});

test("legacy screenshot disable ID suppresses detail and card screenshot entry points", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers screenshot compatibility gating");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/v/test-id", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    const preview = document.createElement("div");
    preview.className = "preview-images";
    const anchor = document.createElement("a");
    anchor.className = "tile-item";
    preview.append(anchor);
    document.querySelector("main")?.append(preview);
  });
  await injectUserscriptRuntime(page, { disabledPlugins: ["ScreenShotPlugin"] });
  await expect(page.locator(".screen-container")).toHaveCount(0);
  await page.close();

  const listPage = await context.newPage();
  await listPage.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(listPage, { disabledPlugins: ["ScreenShotPlugin"] });
  const screenshotAction = listPage.locator(".screenSvg").first();
  await expect(screenshotAction).toHaveCount(1);
  await expect(screenshotAction).toBeHidden();
});

test("review defaults ON and explicit OFF closes the panel", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers review default and explicit opt-out");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/v/test-id", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);
  const reviewToggle = page.locator(".jhs-review-toggle").first();
  await expect(reviewToggle).toHaveAttribute("aria-expanded", "true");
  await page.close();
  const closedPage = await context.newPage();
  await closedPage.goto("https://javdb.com/v/test-id", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(closedPage, { settingOverrides: { enableLoadReview: "no" } });
  await expect(closedPage.locator(".jhs-review-toggle").first()).toHaveAttribute("aria-expanded", "false");
  await closedPage.close();
});

test("preview master switch OFF removes card preview buttons", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers preview gating");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").set("enablePreviewVideo", "no"));
  await page.waitForTimeout(300);
  await expect(page.locator(".videoSvg")).toBeHidden(); // 实现为 toggle(false) 隐藏，语义：列表工具按钮隐藏而非 unmount
});

test("all quick filter is the true full set including blocked items", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers frozen filter semantics");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);
  if (process.env.JHS_TEST_BUNDLE_PATH) {
    await expect.poll(() => page.evaluate(() => {
      const listPage = window.unsafeWindow.pluginManager.getBean("ListPagePlugin");
      return typeof listPage?.setQuickFilter === "function" && typeof listPage?.findCarNumAndHref === "function";
    })).toBe(true);
  } else {
    await expect.poll(() => page.evaluate(() => window.unsafeWindow.pluginManager.getBean("ListPagePlugin")?.managedByFeature === true)).toBe(true);
  }
  await page.evaluate(async () => {
    const listPage = window.unsafeWindow.pluginManager.getBean("ListPagePlugin");
    const item = document.querySelector(".movie-list .item");
    const { carNum, url } = listPage.findCarNumAndHref(window.$ ? window.$(item) : null);
    await window.stateService.patch(carNum, { blocked: true }, { type: "browser-setting-effect", record: { carNum, url, names: "", publishTime: "" } });
  });
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("ListPagePlugin").setQuickFilter("all"));
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector(".movie-list .item")).display)).not.toBe("none");
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("ListPagePlugin").setQuickFilter("favorite"));
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector(".movie-list .item")).display)).toBe("none");
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("ListPagePlugin").setQuickFilter("blockedItems"));
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector(".movie-list .item")).display)).not.toBe("none");
});

test("quick-filter and DOM generations reject stale filter commits", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project owns the list generation stress check");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);
  await page.evaluate(async () => {
    const listPage = window.unsafeWindow.pluginManager.getBean("ListPagePlugin");
    const provider = listPage.controllers.items.filterContextProvider;
    const originalGet = provider.get;
    try {
      for (let index = 0; index < 50; index += 1) {
        const context = await originalGet.call(provider);
        let release;
        provider.get = () => new Promise(resolve => { release = resolve; });
        const pending = listPage.doFilter(listPage.captureListRevision());
        if (index % 2) listPage.advanceListGeneration();
        const filter = listPage.setQuickFilter(index % 2 ? "favorite" : "blockedItems");
        release(context);
        if (await pending !== false) throw new Error("A stale list pass committed");
        await filter;
      }
    } finally { provider.get = originalGet; }
    await listPage.setQuickFilter("all");
    await listPage.requestListRefresh({ reason: "stress-final", full: true });
    return window.__jhsBrowserDiagnostics.listPhases || [];
  });
  const phases = await page.evaluate(() => window.__jhsBrowserDiagnostics.listPhases || []);
  expect(phases.some(({ phase }) => phase === "doFilter-start")).toBe(true);
  expect(phases.some(({ phase }) => phase === "doFilter-end")).toBe(true);
  expect(phases.some(({ phase }) => phase === "setQuickFilter")).toBe(true);
  expect(phases.every(({ generation, filterRevision, activeQuickFilter, itemCount }) => Number.isInteger(generation) && Number.isInteger(filterRevision) && typeof activeQuickFilter === "string" && Number.isInteger(itemCount))).toBe(true);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector(".movie-list .item")).display)).not.toBe("none");
});


test("mobileMode force on/off swaps FAB and the desktop commandbar/setting surfaces", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers mobileMode live layout");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);
  await expect(page.locator("#jhs-fab")).toHaveCount(0);
  await expect(page.locator("#jhs-page-commandbar")).toHaveCount(1);
  await expect(page.locator("#setting-btn")).toHaveCount(1);
  const toolbarSelectors = ["#waitCheckBtn", "#newVideoBtn", "#jhs-quick-filter", ".jhs-sort-control", "#favoriteAllVideo", "#hasDownAllVideo"];
  for (const selector of toolbarSelectors) await expect(page.locator(selector)).toHaveCount(1);
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").set("mobileMode", "on"));
  await expect(page.locator("#jhs-fab")).toBeVisible();
  await expect(page.locator("#jhs-fab-safe-area")).toHaveCount(1);
  await expect(page.locator("html")).toHaveClass(/jhs-fab-mounted/);
  await expect(page.locator("#jhs-page-commandbar")).toHaveCount(0);
  await expect(page.locator("#setting-btn")).toHaveCount(0);
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").set("mobileMode", "off"));
  await expect(page.locator("#jhs-fab")).toHaveCount(0);
  await expect(page.locator("#jhs-fab-safe-area")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveClass(/jhs-fab-mounted/);
  await expect(page.locator("#jhs-page-commandbar")).toHaveCount(1);
  await expect(page.locator("#setting-btn")).toHaveCount(1);
  for (const selector of toolbarSelectors) await expect(page.locator(selector)).toHaveCount(1);
  // 真实 click 验证 handler 在切换后仍然有效。
  await page.evaluate(() => {
    window.__waitCheckClicks = 0;
    const plugin = window.unsafeWindow.pluginManager.getBean("ListPageButtonPlugin");
    plugin.openWaitCheck = async () => { window.__waitCheckClicks++; };
  });
  await page.locator("#waitCheckBtn").click();
  await expect.poll(() => page.evaluate(() => window.__waitCheckClicks)).toBe(1);
});

test("JavBus desktop toolbar keeps stats, history and settings in order across compact mode", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers JavBus desktop toolbar ownership");
  await fulfillHostFixtures(context);
  await page.goto("https://www.javbus.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page, { settingOverrides: { enableLoadReview: "no", autoPage: "yes", themeMode: "dark" } });
  await page.waitForFunction(() => Boolean(window.__jhsBrowserDiagnostics.bootstrapPhases["first-ready"]));

  const assertDesktopToolbar = async () => {
    await expect(page.locator(".jhs-commandbar__primary #waitCheckBtn")).toHaveCount(1);
    await expect(page.locator(".jhs-commandbar__primary #top-right-box")).toHaveCount(1);
    await expect(page.locator("#top-right-box #statsBtn, #top-right-box #historyBtn, #top-right-box #setting-btn")).toHaveText(["统计", "鉴定记录", "设置"]);
    const positions = await page.evaluate(() => ["#waitCheckBtn", "#statsBtn", "#historyBtn", "#setting-btn"].map((selector) => Math.round(document.querySelector(selector).getBoundingClientRect().y)));
    expect(new Set(positions).size).toBe(1);
  };

  await assertDesktopToolbar();
  const sort = page.locator("#sort-toggle-btn");
  const sortHint = "重排已加载的影片";
  await expect(sort).toBeEnabled();
  await expect(sort).toHaveText("默认");
  await expect(sort).toHaveAttribute("data-tip", sortHint);
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").set("mobileMode", "on"));
  await expect(page.locator("#jhs-fab")).toBeVisible();
  await expect(page.locator("#statsBtn, #historyBtn, #top-right-box")).toHaveCount(0);
  await page.locator("#jhs-fab").click();
  await expect(page.locator('#jhs-fab-menu [data-action="sort"]')).toHaveAttribute("data-tip", sortHint);
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").set("mobileMode", "off"));
  await expect(page.locator("#jhs-page-commandbar")).toHaveCount(1);
  await expect(page.locator("#historyBtn")).toHaveCount(1, { timeout: 5000 });
  await assertDesktopToolbar();
  await page.locator("#statsBtn").click();
  await expect(page.locator(".jhs-stats")).toBeVisible();
});

test("JavBus homepage follows the viewport and live layout settings", async ({ context, page }, info) => {
  test.skip(info.project.name !== "desktop-wide", "one project covers viewport resizing and mode changes");
  await fulfillHostFixtures(context);
  await page.goto("https://www.javbus.com/", { waitUntil: "domcontentloaded" });
  await page.addStyleTag({ content: `
    body { margin: 0; }
    .container-fluid { padding-inline: 15px; }
    .row { margin-inline: -15px; }
    #waterfall > .item { width: 180px; }
  ` });
  const grid = page.locator(".masonry");
  await grid.evaluate(element => {
    element.id = "waterfall";
    const movieBox = element.querySelector(".movie-box");
    movieBox.classList.remove("item");
    const item = document.createElement("div");
    item.className = "item";
    element.append(item);
    item.append(movieBox);
  });
  await injectUserscriptRuntime(page, { settingOverrides: { containerWidth: 100, containerColumns: 5, mobileMode: "off" } });
  await page.waitForFunction(() => Boolean(window.__jhsBrowserDiagnostics.bootstrapPhases["first-ready"]));

  const set = (key, value) => page.evaluate(([name, next]) =>
    window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").set(name, next), [key, value]);
  const expectLayout = (width, columns) => expect.poll(() => grid.evaluate((element, percent) => {
    const tracks = getComputedStyle(element).gridTemplateColumns.split(" ").map(parseFloat);
    const available = parseFloat(getComputedStyle(element.parentElement.parentElement).width);
    const cardWidth = element.querySelector(".item").getBoundingClientRect().width;
    return {
      followsWidth: Math.abs(element.getBoundingClientRect().width - available * percent / 100) <= 1,
      columns: tracks.length,
      fillsTrack: Math.abs(cardWidth - tracks[0]) <= 1,
      hasOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth || element.scrollWidth > element.clientWidth,
    };
  }, width)).toEqual({ followsWidth: true, columns, fillsTrack: true, hasOverflow: false });

  await expectLayout(100, 5);
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog("appearance-panel"));
  const dialog = page.locator(".layui-layer").filter({ has: page.locator("#saveBtn") });
  const save = dialog.locator("#saveBtn");
  await expect(save).toHaveAttribute("data-jhs-settings-ready", "true");
  await dialog.locator("#containerWidth").fill("10");
  await expect(dialog.locator("#showContainerWidth")).toHaveText("80%");
  await expectLayout(100, 5);
  await save.click();
  await expectLayout(80, 5);
  await expect(save).toHaveAttribute("data-jhs-dirty-count", "0");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expectLayout(80, 5);
  await set("mobileMode", "on");
  await expectLayout(100, 1);
  await set("mobileMode", "off");
  await expectLayout(80, 5);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expectLayout(80, 5);
});

test("auto-pagination preserves startup order and lets the menu reorder loaded cards", async ({ context, page }, info) => {
  test.skip(!["desktop-wide", "mobile"].includes(info.project.name), "desktop and mobile sort menus");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/");
  await page.locator(".movie-list > .item").first().evaluate(card => {
    const newer = card.cloneNode(true);
    newer.querySelector(".meta").textContent = "2026-10-01";
    newer.querySelector(".video-title strong").textContent = "ABC-456";
    newer.querySelector("a").href = "/v/newer-fixture";
    card.after(newer);
  });
  await injectUserscriptRuntime(page, { settingOverrides: { autoPage: "yes", sortMethod: "date", defaultQuickFilterTab: "all" } });
  const dates = page.locator(".movie-list > .item .meta");
  await expect(dates).toHaveText(["2026-08-25", "2026-10-01"]);
  if (info.project.name === "mobile") {
    await page.locator("#jhs-fab").click();
    await page.locator('#jhs-fab-menu [data-action="sort"]').click();
  } else await page.locator("#sort-toggle-btn").click();
  const menu = page.getByRole("menu", { name: "重排已加载的影片" });
  await expect(menu.getByRole("menuitemradio", { name: "默认" })).toHaveAttribute("aria-checked", "true");
  await menu.screenshot({ path: info.outputPath("waterfall-sort.png") });
  await menu.getByRole("menuitemradio", { name: "时间" }).click();
  await expect(dates).toHaveText(["2026-10-01", "2026-08-25"]);
});

test("JavDB detail ratio saves as a draft and only changes desktop columns", async ({ context, page }, info) => {
  test.skip(!["desktop-wide", "mobile"].includes(info.project.name), "desktop and mobile detail layouts");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/v/test-id");
  await injectUserscriptRuntime(page, { settingOverrides: { enableLoadReview: "no", enablePreviewVideo: "no", enableLoadPreviewVideo: "no" } });
  const columns = page.locator(".columns:has(> .column-video-cover)");
  const nativeDisplay = await columns.evaluate(node => getComputedStyle(node).display);
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog("browse-panel"));
  const ratio = page.locator('[data-jhs-setting="detailCoverRatio"]');
  await ratio.getByRole("combobox").click();
  await page.getByRole("option", { name: "封面更宽" }).click();
  await expect(columns).toHaveCSS("display", nativeDisplay);
  await page.locator("#saveBtn").click();
  const desktop = info.project.name === "desktop-wide";
  await expect(page.locator("[data-jhs-detail-cover-ratio]")).toHaveCount(1);
  await expect(columns).toHaveCSS("display", desktop ? "grid" : nativeDisplay);
  if (desktop) {
    const widths = await columns.locator(":scope > .column").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
    expect(widths[0] / widths[1]).toBeCloseTo(1.5, 1);
  }
  await page.keyboard.press("Escape");
  await columns.screenshot({ path: info.outputPath("detail-cover-ratio.png") });
});

test("search list pages get batch favorite/download buttons without an actress name", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers search batch entries");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/search?q=test", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);
  await expect.poll(() => page.evaluate(() => window.isListPage)).toBe(true);
  await expect(page.locator("#favoriteAllVideo")).toHaveCount(1);
  await expect(page.locator("#hasDownAllVideo")).toHaveCount(1);
  // 搜索页不渲染演员专用的批量屏蔽入口。
  await expect(page.locator("#addBlacklistBtn")).toHaveCount(0);
});

test("Preview master ON + DMM OFF retains the detail fallback entry", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers preview capability gating");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await page.locator(".tags").evaluateAll(nodes=>nodes.forEach(node=>node.style.removeProperty("display")));
  await injectUserscriptRuntime(page,{settingOverrides:{defaultQuickFilterTab:"all"}});
  const setSetting = (key, value) => page.evaluate(({ key, value }) => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").set(key, value), { key, value });
  // 使用可见宿主动作区，验证实际入口而非被祖先隐藏的按钮。
  await expect(page.locator(".videoSvg")).toHaveCount(1);
  await setSetting("enableLoadPreviewVideo", "no");
  await page.waitForTimeout(300);
  await expect(page.locator(".videoSvg")).toBeVisible();
  await setSetting("enableLoadPreviewVideo", "yes");
  await page.waitForTimeout(300);
  await expect(page.locator(".videoSvg")).toHaveCount(1);
  const display = await page.locator(".videoSvg").first().evaluate((element) => getComputedStyle(element).display);
  expect(display).not.toBe("none");
});

test("JavBus preview is native Feature-owned and disappears when the DMM sub switch is OFF", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers JavBus preview capability");
  await fulfillHostFixtures(context);
  await page.goto("https://www.javbus.com/ABC-123", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);
  await page.waitForFunction(() => Boolean(window.__jhsBrowserDiagnostics.bootstrapPhases["first-ready"]));
  const previewOwnership = await page.evaluate(() => {
    const manager = window.unsafeWindow.pluginManager;
    return {
      managedByFeature: manager.getBean("BusPreviewVideoPlugin")?.managedByFeature === true,
      route: window.__jhsBrowserDiagnostics.bootstrapPhases["first-ready"] != null ? window.isDetailPage : null,
    };
  });
  expect(previewOwnership).toEqual({ managedByFeature: false, route: true });
  await expect(page.locator(".preview-video-container")).toHaveCount(1);
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").set("enableLoadPreviewVideo", "no"));
  await page.waitForTimeout(300);
  await expect(page.locator(".preview-video-container")).toHaveCount(0);
});

test("FC2 OtherSite slot survives OFF→ON toggles", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers FC2 stable slots");
  await fulfillHostFixtures(context);
  const url = "https://javdb.com/users/collection_codes?movieId=fixture-id&carNum=FC2-123&url=https%3A%2F%2Ffc2ppvdb.com%2Farticles%2F123&source=fc2";
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);
  const slot = page.locator('[data-jhs-role="other-sites"]');
  const group = page.locator('.jhs-fc2-resource-group:has([data-jhs-role="other-sites"])');
  const ownership = await page.evaluate(() => {
    const manager = window.unsafeWindow.pluginManager;
    const controller = manager.getBean("OtherSitePlugin");
    const fc2 = manager.getBean("Fc2Plugin");
    return {
      controller: typeof controller?.loadOtherSite === "function" && typeof controller.handle === "undefined",
      fc2Injected: fc2?.featureExternalSitesAdapter === controller,
    };
  });
  expect(ownership).toEqual({ controller: true, fc2Injected: true });
  const setOtherSite = (value) => page.evaluate((v) => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").set("enableLoadOtherSite", v), value);
  await expect(slot).toHaveCount(1);
  await expect(group).toBeVisible();
  await setOtherSite("no");
  await expect(slot).toHaveCount(1);
  await expect(group).toBeHidden();
  await setOtherSite("yes");
  await expect(slot).toHaveCount(1);
  await expect(group).toBeVisible();
  await setOtherSite("no");
  await expect(slot).toHaveCount(1);
  await setOtherSite("yes");
  await expect(slot).toHaveCount(1);
  await expect(group).toBeVisible();
});

test("batch actions are single-flight while a batch is running", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers batch single flight");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page, { disabledPlugins: ["AutoPagePlugin"], beforeUserscriptInjection: (targetPage) => targetPage.evaluate(() => {
    const originalRequest = window.GM_xmlhttpRequest;
    window.__httpCalls = 0;
    window.__releaseBatch = null;
    window.__captureBatchHttp = false;
    window.GM_xmlhttpRequest = (options) => {
      if (window.__captureBatchHttp && new URL(String(options.url), window.location.href).pathname === "/page/2") {
        window.__httpCalls++;
        window.__releaseBatch = (response) => options.onload?.({ status: 200, response: response?.data ?? "", responseText: response?.data ?? "", finalUrl: options.url });
        return { abort: () => options.onabort?.() };
      }
      return originalRequest(options);
    };
  }) });
  await page.evaluate(() => { window.__captureBatchHttp = true; });
  const batchToggle = ".jhs-commandbar__batch .jhs-commandbar__menu-toggle";
  await page.locator(batchToggle).click();
  await page.locator("#favoriteAllVideo").click();
  await page.locator(".layui-layer-btn").getByText("收藏", { exact: true }).click();
  await expect(page.locator("#jhs-batch-progress")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__httpCalls)).toBe(1);
  // 批量任务期间 loading 遮罩会拦截指针事件：用原生 click 验证 Single Flight 拒绝第二个任务。
  await page.evaluate(() => document.querySelector(".jhs-commandbar__batch .jhs-commandbar__menu-toggle").click());
  await page.evaluate(() => document.querySelector("#hasDownAllVideo").click());
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.__httpCalls)).toBe(1);
  // 释放第一个任务，进度浮层消失、按钮恢复。
  await page.evaluate(() => window.__releaseBatch?.({ data: '<div class="movie-list"></div>' }));
  await expect(page.locator("#jhs-batch-progress")).toHaveCount(0, { timeout: 5000 });
  await expect(page.locator("#favoriteAllVideo")).not.toHaveAttribute("aria-disabled", "true");
});

test("FC2 detail screenshot slot follows the master switch live", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers FC2 screenshot lifecycle");
  await fulfillHostFixtures(context);
  const url = "https://javdb.com/users/collection_codes?movieId=fixture-id&carNum=FC2-123&url=https%3A%2F%2Ffc2ppvdb.com%2Farticles%2F123&source=fc2";
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);
  await expect(page.locator(".jhs-fc2-workspace")).toBeVisible();
  await expect(page.locator('[data-jhs-role="screenshot"]')).toHaveCount(1);
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").set("enableLoadScreenShot", "no"));
  await expect(page.locator('[data-jhs-role="screenshot"]')).toBeEmpty();
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").set("enableLoadScreenShot", "yes"));
  await expect(page.locator('[data-jhs-role="screenshot"]')).not.toBeEmpty();
});

test("cloud settings use the canonical catalog and persist normalized numeric values", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers the cloud settings catalog");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page, { settingOverrides: { enable115Match: true } });
  const openCloud = async () => {
    await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog());
    await expect(page.locator(".layui-layer #saveBtn")).toHaveAttribute("data-jhs-settings-ready", "true");
    await clickSettingsCategory(page.locator('.layui-layer .side-menu-item[data-panel="cloud-panel"]'));
    await expect(page.locator(".layui-layer #cloud-settings-catalog")).toBeVisible();
  };
  await openCloud();
  await expect(page.locator(".layui-layer #cloud-settings-catalog .jhs-setting-row")).toHaveCount(15);
  await page.locator(".layui-layer #oneOneFiveConcurrency").fill("99");
  await page.locator(".layui-layer #oneOneFiveConcurrency").press("Tab");
  await expect(page.locator(".layui-layer #oneOneFiveConcurrency")).toHaveValue("10");
  expect(await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").snapshot().oneOneFiveConcurrency)).not.toBe(10);
  await page.locator(".layui-layer #oneOneFiveCacheMinutes").fill("4.8");
  await page.locator(".layui-layer #oneOneFiveCacheMinutes").press("Tab");
  await expect(page.locator(".layui-layer #oneOneFiveCacheMinutes")).toHaveValue("5");
  await page.locator(".layui-layer #saveBtn").click();
  await expect.poll(() => page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").snapshot().oneOneFiveConcurrency)).toBe(10);
  await expect.poll(() => page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings").snapshot().oneOneFiveCacheMinutes)).toBe(5);
  await page.evaluate(() => window.layer.closeAll());
  await expect(page.locator(".layui-layer")).toHaveCount(0);
  await openCloud();
  await expect(page.locator(".layui-layer #oneOneFiveConcurrency")).toHaveValue("10");
  await expect(page.locator(".layui-layer #oneOneFiveCacheMinutes")).toHaveValue("5");
});
