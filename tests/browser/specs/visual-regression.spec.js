import { clickSettingsCategory } from "../harness/settings-navigation.js";
import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";
import { openFavoriteActressDetail } from "../harness/favorite-actresses.js";

/**
 * 视觉回归（第一阶段核心页面）。
 * 首次运行生成基线：JHS_VISUAL_REGRESSION=1 npx playwright test --update-snapshots
 * 普通 CI 默认跳过（由 JHS_VISUAL_REGRESSION=1 显式开启）。
 * 断言为真实 PNG diff（toHaveScreenshot），不再只验证“能截出一张图”。
 */
const ENABLED = process.env.JHS_VISUAL_REGRESSION === "1";
const VISUAL_PROJECTS = new Set(["desktop-wide", "mobile"]);

async function routeFc2Review(context, movieId, carNum) {
  const fixture = name => new URL("../../fixtures/integrations/javdb/" + name + ".html", import.meta.url);
  const [account, review] = await Promise.all([
    readFile(fixture("web-account"), "utf8"), readFile(fixture("fc2-web-review-unmarked"), "utf8"),
  ]);
  await context.route("https://javdb.com/users/edit", route => route.fulfill({ contentType: "text/html", body: account }));
  await context.route("https://javdb.com/v/" + movieId, route => route.fulfill({
    contentType: "text/html", body: review.replaceAll("fixture-id", movieId).replaceAll("FC2-4995326", carNum),
  }));
}

async function addWebAccountLink(host) {
  await host.evaluate(() => {
    const navbar = document.querySelector("#navbar-menu-user") || document.body.appendChild(document.createElement("nav"));
    navbar.id = "navbar-menu-user";
    const link = navbar.appendChild(document.createElement("a"));
    link.href = "/users/edit";
    link.hidden = true;
  });
}

for (const theme of ["light", "dark"]) {
  test(`favorite actress border ${theme} baseline`, async ({ context, page }, info) => {
    test.skip(!ENABLED || !VISUAL_PROJECTS.has(info.project.name), "visual desktop/mobile matrix");
    await openFavoriteActressDetail(context, page, theme);
    await expect(page.locator("#saved-actor")).toHaveCSS("border-top-width", "2px");
    await expect(page.locator("html")).toHaveAttribute("data-jhs-theme", theme);
    await expect(page.locator("#favorite-cast")).toHaveScreenshot(`favorite-actress-${theme}.png`);
  });
}

const pages = [
  ["JavDB List", "https://javdb.com/", ".movie-list"],
  ["JavDB Detail", "https://javdb.com/v/test-id", ".video-meta-panel"],
  ["JavBus List", "https://www.javbus.com/", ".masonry"],
  ["JavBus Detail", "https://www.javbus.com/ABC-123", ".row.movie"],
  ["FC2 Detail", "https://javdb.com/users/collection_codes?movieId=fixture-id&carNum=FC2-123&url=https%3A%2F%2Ffc2ppvdb.com%2Farticles%2F123&source=fc2", ".jhs-fc2-workspace"],
];

for (const [label, url, selector] of pages) {
  for (const theme of ["light", "dark"]) {
    test(`${label} ${theme} baseline`, async ({ context, page }, testInfo) => {
      test.skip(!ENABLED || !VISUAL_PROJECTS.has(testInfo.project.name), "visual regression is opt-in via JHS_VISUAL_REGRESSION=1 and pinned to desktop-wide/mobile");
      await fulfillHostFixtures(context);
      const fc2 = label === "FC2 Detail";
      if (fc2) await routeFc2Review(context, "fixture-id", "FC2-123");
      await page.goto(url, { waitUntil: "domcontentloaded" });
      // 固定历史页面视觉基线时关闭评论网络加载；默认开启与显式关闭行为由 Review 回归覆盖。
      await injectUserscriptRuntime(page, { settingOverrides: { enableLoadReview: "no" }, ...(fc2 ? { beforeUserscriptInjection: addWebAccountLink } : {}) });
      await page.waitForFunction(() => Boolean(window.__jhsBrowserDiagnostics.bootstrapPhases["first-ready"]));
      await page.evaluate((mode) => {
        const settings = window.unsafeWindow.pluginManager.getBean("SettingPlugin").getRuntimeService("settings");
        return settings.set("themeMode", mode);
      }, theme);
      await expect(page.locator("html")).toHaveAttribute("data-jhs-theme", theme);
      await page.waitForTimeout(300);
      await expect(page.locator(selector).first()).toBeVisible();
      if (fc2) await expect(page.locator('[data-jhs-action="javdb-watched"]')).toBeEnabled();
      if (label.endsWith("Detail")) {
        const badge = page.locator(".jhs-badge[data-jhs-privacy-kind=title]");
        await expect(badge).toHaveCount(1);
        await expect(badge).toBeHidden();
      }
      if (label.startsWith("JavBus")) {
        if (testInfo.project.name === "mobile") await expect(page.locator("#jhs-fab")).toBeVisible();
        else await expect(page.locator("#top-right-box #statsBtn, #top-right-box #historyBtn, #top-right-box #setting-btn")).toHaveText(["统计", "鉴定记录", "设置"]);
      }
      await expect(page).toHaveScreenshot(`${label.replace(/\s+/g, "-")}-${theme}.png`, { fullPage: false, maxDiffPixelRatio: 0.02 });
    });
  }
}

test("Settings dialog visual baseline", async ({ context, page }, testInfo) => {
  test.skip(!ENABLED || !VISUAL_PROJECTS.has(testInfo.project.name), "visual regression is opt-in via JHS_VISUAL_REGRESSION=1 and pinned to desktop-wide/mobile");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog());
  await expect(page.locator(".layui-layer #saveBtn")).toHaveAttribute("data-jhs-settings-ready", "true");
  await expect(page.locator(".layui-layer #discardSettingsBtn")).toBeHidden();
  for (const id of ["containerColumns", "containerWidth"]) {
    const geometry = await page.locator(`.layui-layer #${id}`).evaluate(input => {
      const control = input.closest(".jhs-setting-row__control"), output = control.querySelector("output");
      const row = control.getBoundingClientRect(), track = input.getBoundingClientRect(), value = output.getBoundingClientRect();
      return { trackWidth: track.width, valueWidth: value.width, trackCenter: track.y + track.height / 2, valueCenter: value.y + value.height / 2, trackRight: track.right, valueLeft: value.left, valueRight: value.right, rowRight: row.right };
    });
    expect(geometry.trackWidth, `${id} remains usable`).toBeGreaterThan(44);
    expect(geometry.valueWidth).toBeGreaterThan(0);
    expect(Math.abs(geometry.trackCenter - geometry.valueCenter), `${id} value stays beside the track`).toBeLessThanOrEqual(1);
    expect(geometry.trackRight).toBeLessThanOrEqual(geometry.valueLeft);
    expect(geometry.valueRight).toBeLessThanOrEqual(geometry.rowRight + 1);
  }
  // 只锁定设置弹窗本身，避免页面背景（FAB/日志浮层/列表状态）造成非确定性 diff。
  await expect(page.locator(".layui-layer")).toHaveScreenshot("settings-dialog.png", { maxDiffPixelRatio: 0.02 });
});

test("Settings cloud panel visual baseline", async ({ context, page }, testInfo) => {
  test.skip(!ENABLED || testInfo.project.name !== "desktop-wide", "cloud settings visual baseline is pinned to desktop-wide and opt-in");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog());
  const dialog = page.locator(".layui-layer");
  await expect(dialog.locator("#saveBtn")).toHaveAttribute("data-jhs-settings-ready", "true");
  await clickSettingsCategory(dialog.locator('.side-menu-item[data-panel="cloud-panel"]'));
  const panel = dialog.locator("#cloud-services-panel");
  await expect(panel).toBeVisible();
  await expect(panel.locator("#cloud-settings-catalog .jhs-setting-row")).toHaveCount(15);
  await expect(panel.locator('[data-jhs-setting="enableSubtitle115Upload"]')).toHaveCount(1);
  for (const key of ["general", "123", "115"]) {
    const group = panel.locator(`[data-jhs-cloud-group="${key}"]`);
    if (key === "115") {
      const picker = group.locator("#jhs-pick-offline-folder");
      await picker.scrollIntoViewIfNeeded();
      await expect(picker).toBeInViewport({ratio:1});
      await expect(picker).toBeDisabled();
      await expect(group.locator("#one-one-five-folder-hint")).toContainText("绑定当前 115 账号");
      // This section is taller than the scroll port. Snapshot the visible controls,
      // then scroll to the remaining settings and check the fixed save action.
      await group.evaluate(node => node.scrollIntoView({ block: "start", behavior: "instant" }));
      await expect(group.locator("#oneOneFiveOfflineFolderId")).toBeInViewport({ratio:1});
      await expect.soft(dialog.locator(".jhs-setting-body")).toHaveScreenshot("settings-cloud-115.png", { maxDiffPixelRatio: 0.02 });
      continue;
    }
    await group.evaluate(node => node.scrollIntoView({block:"center"}));
    await group.screenshot({path:`../../output/ui-detail-regression/cloud-${key}-review.png`});
    await expect(group).toBeInViewport({ratio:1});
    await expect.soft(group).toHaveScreenshot(`settings-cloud-${key}.png`, { maxDiffPixelRatio: 0.02 });
  }
  await panel.locator("#oneOneFiveCacheMinutes").scrollIntoViewIfNeeded();
  await expect(panel.locator("#oneOneFiveCacheMinutes")).toBeInViewport({ratio:1});
  await expect(dialog.locator("#saveBtn")).toBeInViewport({ratio:1});
});

for (const theme of ["light", "dark"]) {
  test(`JavDB List → FC2 Dialog ${theme}`, async ({ context, page }, testInfo) => {
    test.skip(!ENABLED || !VISUAL_PROJECTS.has(testInfo.project.name), "visual regression is opt-in via JHS_VISUAL_REGRESSION=1 and pinned to desktop-wide/mobile");
    await fulfillHostFixtures(context);
    await routeFc2Review(context, "fixture-movie-id", "FC2-4959150");
    await page.goto("https://javdb.com/search_advanced?type=3", { waitUntil: "domcontentloaded" });
    await injectUserscriptRuntime(page, {
      beforeUserscriptInjection: addWebAccountLink,
      settingOverrides: {
        enableLoadReview: "yes",
        enableLoadRelated: "yes",
        enableLoadScreenShot: "no",
        enableLoadOtherSite: "no",
      },
    });
    await page.waitForFunction(() => Boolean(window.__jhsBrowserDiagnostics.bootstrapPhases["first-ready"]));
    await page.evaluate((mode) => {
      const manager = window.unsafeWindow.pluginManager;
      const fc2 = manager.getBean("Fc2Plugin");
      const originalGetRuntimeService = fc2.getRuntimeService.bind(fc2);
      fc2.resolveMovieIdForRecord = async () => "fixture-movie-id";
      fc2.resolveFc2Source = async () => "fc2";
      fc2.fetchAndRenderNativeDetail = async (context) => fc2.renderSummary(context, {
        title: "FC2 Fixture Movie",
        originalTitle: "FC2 Fixture Movie Original",
        carNum: "FC2-PPV-4959150",
        releaseDate: "2026-08-25",
        score: 4.8,
        duration: 118,
        coverUrl: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='300' height='450'%3E%3Crect width='300' height='450' fill='%23344a5f'/%3E%3Ccircle cx='150' cy='190' r='88' fill='%238ca7bf'/%3E%3C/svg%3E",
        actors: [{ id: "fixture-actor", name: "Fixture Actor", gender: 0 }, { id: "fixture-actor-2", name: "Second Actor", gender: 1 }],
      });
      fc2.fetchAndRenderNativeMagnets = async (context) => {
        const host = context.root.find('[data-jhs-role="native-magnets"]');
        host.empty().append(window.jQuery("<div></div>").addClass("jhs-fc2-state").text("暂无站内磁力"));
      };
      fc2.loadFc2Screenshot = () => {};
      fc2.getRuntimeService = (name) => {
        if (name === "review") return { list: async () => [
          { author: "Alice", score: 5, createdAt: "2026-08-20", likes: 12, content: "清晰、稳定，值得收藏。" },
          { author: "Bob", score: 4, createdAt: "2026-08-18", likes: 7, content: "画面和字幕都很完整。" },
        ] };
        if (name === "related") return { list: async () => [
          { id: "list-1", name: "Related One", movieCount: 10, collectionCount: 4, viewCount: 20, createdAt: "2026-08-18" },
          { id: "list-2", name: "Related Two", movieCount: 6, collectionCount: 3, viewCount: 11, createdAt: "2026-08-17" },
        ] };
        return originalGetRuntimeService(name);
      };
      const settings = manager.getBean("SettingPlugin").getRuntimeService("settings");
      return settings.set("themeMode", mode);
    }, theme);
    await expect(page.locator("html")).toHaveAttribute("data-jhs-theme", theme);
    const primary = page.locator('.movie-list .item a[data-jhs-fc2-primary="true"]');
    await expect(primary).toBeVisible();
    await expect(primary).toHaveAttribute("data-jhs-fc2-primary", "true");
    await page.evaluate(() => document.querySelector('.movie-list .item a[data-jhs-fc2-primary="true"]')?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })));
    const dialog = page.locator('.layui-layer').filter({ has: page.locator('.jhs-fc2-dialog-host') }).first();
    await expect(dialog.locator(".jhs-fc2-workspace")).toBeVisible();
    await expect(dialog.locator('[data-jhs-action="javdb-watched"]')).toBeEnabled();
    const badge = dialog.locator(".jhs-badge[data-jhs-privacy-kind=title]");
    await expect(badge).toHaveCount(1);
    await expect(badge).toBeHidden();
    await expect(dialog.locator(".jhs-review-item")).toHaveCount(2);
    await expect(dialog.locator(".jhs-related-item")).toHaveCount(2);
    const geometry = await page.evaluate(() => {
      const item = document.querySelector('.movie-list .item');
      const anchor = item?.querySelector('a[data-jhs-fc2-primary="true"]');
      const cover = item?.querySelector('.cover');
      const image = item?.querySelector('.cover img');
      const workspace = document.querySelector('.jhs-fc2-workspace');
      return {
        anchor: anchor?.getBoundingClientRect().width || 0,
        cover: cover?.getBoundingClientRect().width || 0,
        image: image?.getBoundingClientRect().width || 0,
        workspaceClient: workspace?.clientWidth || 0,
        workspaceScroll: workspace?.scrollWidth || 0,
      };
    });
    expect(Math.abs(geometry.anchor - geometry.cover)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry.cover - geometry.image)).toBeLessThanOrEqual(1);
    expect(geometry.workspaceScroll).toBeLessThanOrEqual(geometry.workspaceClient + 1);
    await expect(dialog).toHaveScreenshot(`JavDB-List-FC2-Dialog-${theme}.png`, { maxDiffPixelRatio: 0.02 });
  });
}
