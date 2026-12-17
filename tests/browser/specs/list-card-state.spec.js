import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";

test("List Feature owns JavDB card-state badges and preserves the legacy page summary", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers list card-state presentation");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);
  await expect.poll(() => page.evaluate(() => Boolean(window.unsafeWindow.pluginManager.getBean("ListPagePlugin")?.cardStatePresenter))).toBe(true);
  await expect(page.locator("#jhs-list-card-state-feature")).toHaveCount(1);
  await page.evaluate(async () => {
    const item = document.querySelector(".movie-list .item");
    await window.stateService.patch("ABC-123", { favorite: true }, {
      record: { carNum: "ABC-123", url: "https://javdb.com/v/abc-123", names: "Fixture Actor", publishTime: "2026-08-25" },
    });
    return item;
  });

  await expect(page.locator(".movie-list .item .jhs-status-tags .status-tag")).toHaveText(["已收藏"]);
  await expect.poll(() => page.evaluate(() => {
    const listPage = window.unsafeWindow.pluginManager.getBean("ListPagePlugin");
    const summary = listPage.getCurrentPageSummary();
    return { nativePresenter: Boolean(listPage.cardStatePresenter), favorite: summary.favorite, total: summary.total };
  })).toEqual({ nativePresenter: true, favorite: 1, total: 1 });
});

test("quick-filter buttons change card visibility without a full state refresh", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers the list quick-filter interaction");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);

  const card = page.locator(".movie-list .item").first();
  await expect(card).toHaveAttribute("data-jhs-flags", /favorite/);
  await expect(card).toBeVisible();

  await page.locator('#jhs-quick-filter [data-jhs-filter="favorite"]').click();
  await expect(page.locator('#jhs-quick-filter [data-jhs-filter="favorite"]')).toHaveAttribute("aria-selected", "true");
  await expect(card).toBeHidden();

  await page.locator('#jhs-quick-filter [data-jhs-filter="all"]').click();
  await expect(card).toBeVisible();

  await page.locator('#jhs-quick-filter [data-jhs-filter="hasDown"]').click();
  await expect(card).toBeHidden();

  await page.locator("#jhs-quick-filter .jhs-quick-filter__toggle").click();
  await page.locator('.jhs-owned-popover .jhs-filter-option[data-jhs-filter="blockedItems"]').click();
  await expect(page.locator('#jhs-quick-filter [data-jhs-filter="blockedItems"]')).toHaveAttribute("aria-checked", "true");
  await expect(card).toBeHidden();
});

test("narrow cards keep all enabled cover actions inside the tag area", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers narrow card layout");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);
  await page.addStyleTag({ content: ".movie-list .item { width: 154px; } .movie-list .item .tags { display: flex !important; width: 154px; flex-wrap: wrap; }" });

  const tools = page.locator(".movie-list .item .jhs-cover-tools").first();
  await expect(tools.locator(".screenSvg")).toBeVisible();
  await expect(tools.locator(".videoSvg")).toBeVisible();
  await expect(tools.locator(".handleSvg .jhs-card-menu-trigger")).toBeVisible();
  await expect(tools.locator(".siteSvg .jhs-card-menu-trigger")).toBeVisible();
  await expect(tools.locator(".copySvg .jhs-card-menu-trigger")).toBeVisible();
  const geometry = await tools.evaluate((element) => {
    const tagRight = element.parentElement.getBoundingClientRect().right;
    return [...element.children].filter((child) => getComputedStyle(child).display !== "none")
      .map((child) => ({ right: child.getBoundingClientRect().right, tagRight }));
  });
  expect(geometry).toHaveLength(5);
  expect(geometry.every(({ right, tagRight }) => right <= tagRight + 1)).toBe(true);
});

test("card status menu preserves 4-state order and active aria-pressed indicator", async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-wide", "one deterministic project covers card status menu ordering");
  await fulfillHostFixtures(context);
  await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
  await injectUserscriptRuntime(page);
  await page.evaluate(() => window.stateService.patch("ABC-123", { favorite: true }, {
    record: { carNum: "ABC-123", url: "https://javdb.com/v/abc-123", names: "Fixture Actor", publishTime: "2026-08-25" },
  }));
  await expect(page.locator(".movie-list .item").first()).toHaveAttribute("data-jhs-flags", /"favorite":true/);
  await page.locator('#jhs-quick-filter [data-jhs-filter="all"]').click();
  await page.addStyleTag({ content: ".movie-list .item .tags { display: flex !important; }" });

  await page.locator(".movie-list .item .jhs-cover-tools .handleSvg .jhs-card-menu-trigger").first().click();
  const items = page.locator(".jhs-owned-popover .jhs-card-status-item");
  await expect(items).toHaveCount(4);
  await expect(items).toHaveText(["屏蔽", "收藏", "已下载", "已观看"]);
  const pressed = await items.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-pressed")));
  expect(pressed).toEqual(["false", "true", "false", "false"]);
});

for (const theme of ["light", "dark"]) {
  test(`JavDB list cards align row heights, bottom baselines, and rounded tags (${theme})`, async ({ context, page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-wide", "desktop wide layout check");
    const hostCss = await readFile(new URL("../fixtures/javdb-app-11569924.css", import.meta.url), "utf8");
    const coverSvg = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='300' height='200'%3E%3Crect width='300' height='200' fill='%2363768c'/%3E%3C/svg%3E";
    const cardsHtml = [
      `<div class="item" data-jhs-favorite-actress="yes"><a class="box" href="/v/a1"><div class="cover"><img src="${coverSvg}" alt=""></div><div class="video-title"><strong>ABC-101</strong> 短标题</div><div class="meta">2026-08-25</div><div class="tags has-addons"><span class="tag is-warning">含中字磁链</span><span class="tag is-success">今日新种</span></div></a></div>`,
      `<div class="item"><a class="box" href="/v/a2"><div class="cover"><img src="${coverSvg}" alt=""></div><div class="video-title"><strong>ABC-102</strong> 这是一个非常非常非常长的三行测试标题用于验证同排卡片等高与底部对齐效果不会错落</div><div class="score"><span class="value">4.6</span><span class="count">88人評價</span></div><div class="meta">2026-08-24</div><div class="tags has-addons"><span class="tag is-warning">含中字磁链</span></div></a></div>`,
      `<div class="item"><a class="box" href="/v/a3"><div class="cover"><img src="${coverSvg}" alt=""></div><div class="video-title"><strong>ABC-103</strong> 两行左右长度的影片标题示例测试</div><div class="meta">2026-08-23</div><div class="tags has-addons"></div></a></div>`,
    ].join("");
    await fulfillHostFixtures(context);
    await context.route("https://javdb.com/", (route) => route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><html lang="zh-CN"${theme === "dark" ? ' data-theme="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${hostCss}</style></head><body><section><div class="container"><div class="movie-list h cols-4">${cardsHtml}</div></div></section></body></html>`,
    }));
    await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
    await injectUserscriptRuntime(page, {
      hostStyles: false,
      settingOverrides: {
        themeMode: theme,
        containerColumns: 3,
        defaultQuickFilterTab: "all",
        autoPage: "no",
        enableFavoriteActresses: "yes",
        highlightedTagNumber: 2,
        highlightedTagColor: "#ce2222",
      },
    });
    await expect(page.locator(".movie-list .item .jhs-cover-tools")).toHaveCount(3);

    const metrics = await page.evaluate(() => {
      const cards = [...document.querySelectorAll("[data-jhs-primary-list] > .item")];
      const expectedSurface = getComputedStyle(document.documentElement).getPropertyValue("--jhs-surface").trim();
      return {
        expectedSurface,
        cards: cards.map((card) => {
          const rect = card.getBoundingClientRect();
          const box = card.querySelector("a.box").getBoundingClientRect();
          const tags = card.querySelector(".tags");
          const tagsRect = tags.getBoundingClientRect();
          const tools = card.querySelector(".jhs-cover-tools").getBoundingClientRect();
          const tagNodes = [...tags.querySelectorAll(".tag")];
          const cardStyle = getComputedStyle(card);
          return {
            height: rect.height,
            bottom: rect.bottom,
            boxHeight: box.height,
            boxBottom: box.bottom,
            tagsBottom: tagsRect.bottom,
            toolsBottom: tools.bottom,
            toolsRight: tools.right,
            tagsRight: tagsRect.right,
            radius: cardStyle.borderRadius,
            borderTopWidth: cardStyle.borderTopWidth,
            backgroundColor: cardStyle.backgroundColor,
            tagRadii: tagNodes.map((node) => {
              const s = getComputedStyle(node);
              return [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius];
            }),
            tagCenters: tagNodes.map((node) => {
              const r = node.getBoundingClientRect();
              return { top: r.top, bottom: r.bottom, right: r.right, center: (r.top + r.bottom) / 2 };
            }),
            toolsCenter: (tools.top + tools.bottom) / 2,
            toolsLeft: tools.left,
          };
        }),
      };
    });

    const hexToRgb = (hex) => `rgb(${hex.slice(1).match(/../g).map((v) => parseInt(v, 16)).join(", ")})`;
    const baseHeight = metrics.cards[0].height;
    const baseBottom = metrics.cards[0].bottom;
    const baseToolsBottom = metrics.cards[0].toolsBottom;
    for (const card of metrics.cards) {
      expect(Math.abs(card.height - baseHeight)).toBeLessThanOrEqual(1);
      expect(Math.abs(card.bottom - baseBottom)).toBeLessThanOrEqual(1);
      expect(Math.abs(card.boxBottom - card.bottom)).toBeLessThanOrEqual(10);
      expect(Math.abs(card.toolsBottom - baseToolsBottom)).toBeLessThanOrEqual(1.5);
      expect(card.toolsRight).toBeLessThanOrEqual(card.tagsRight + 1);
      expect(card.radius).toBe("10px");
      expect(card.borderTopWidth).toBe("1px");
      expect(card.backgroundColor).toBe(hexToRgb(metrics.expectedSurface));
      for (const radii of card.tagRadii) expect(radii).toEqual(["6px", "6px", "6px", "6px"]);
      for (const tag of card.tagCenters) {
        if (Math.abs(tag.center - card.toolsCenter) <= 2) {
          expect(tag.right).toBeLessThanOrEqual(card.toolsLeft + 1);
        }
      }
    }
    expect(Math.abs(metrics.cards[0].tagCenters[0].center - metrics.cards[0].toolsCenter)).toBeLessThanOrEqual(1.5);
  });

  test(`JavBus list cards align row heights and bottom action bars (${theme})`, async ({ context, page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-wide", "desktop wide layout check");
    const coverSvg = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='300' height='200'%3E%3Crect width='300' height='200' fill='%2363768c'/%3E%3C/svg%3E";
    const cardsHtml = [
      `<div class="item"><a class="movie-box" href="/BUS-101"><div class="photo-frame"><img src="${coverSvg}" title="短标题"></div><div class="photo-info"><span>短标题<br><date>BUS-101</date> / <date>2026-08-25</date></span></div></a></div>`,
      `<div class="item"><a class="movie-box" href="/BUS-102"><div class="photo-frame"><img src="${coverSvg}" title="这是一个用于验证 JavBus 列表卡片在三行标题和标签存在时依然保持同排等高与底部操作栏对齐的测试标题"></div><div class="photo-info"><span>这是一个用于验证 JavBus 列表卡片在三行标题和标签存在时依然保持同排等高与底部操作栏对齐的测试标题<br><div class="item-tag"><button class="btn btn-xs btn-primary">高清</button></div><date>BUS-102</date> / <date>2026-08-24</date></span></div></a></div>`,
    ].join("");
    await fulfillHostFixtures(context);
    await context.route("https://www.javbus.com/", (route) => route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main class="container-fluid"><div class="row"><div class="masonry">${cardsHtml}</div></div></main></body></html>`,
    }));
    await page.goto("https://www.javbus.com/", { waitUntil: "domcontentloaded" });
    await injectUserscriptRuntime(page, {
      settingOverrides: { themeMode: theme, containerColumns: 2, defaultQuickFilterTab: "all", autoPage: "no" },
    });
    await expect(page.locator(".masonry .item .jhs-cover-tools")).toHaveCount(2);

    const metrics = await page.evaluate(() => {
      const cards = [...document.querySelectorAll(".masonry > .item")];
      return cards.map((card) => {
        const rect = card.getBoundingClientRect();
        const box = card.querySelector("a.movie-box").getBoundingClientRect();
        const tools = card.querySelector(".jhs-cover-tools").getBoundingClientRect();
        const style = getComputedStyle(card);
        return {
          height: rect.height,
          bottom: rect.bottom,
          boxBottom: box.bottom,
          toolsBottom: tools.bottom,
          radius: style.borderRadius,
          borderTopWidth: style.borderTopWidth,
        };
      });
    });

    expect(Math.abs(metrics[0].height - metrics[1].height)).toBeLessThanOrEqual(1);
    expect(Math.abs(metrics[0].bottom - metrics[1].bottom)).toBeLessThanOrEqual(1);
    expect(Math.abs(metrics[0].boxBottom - metrics[0].bottom)).toBeLessThanOrEqual(2);
    expect(Math.abs(metrics[1].boxBottom - metrics[1].bottom)).toBeLessThanOrEqual(2);
    expect(Math.abs(metrics[0].toolsBottom - metrics[1].toolsBottom)).toBeLessThanOrEqual(1.5);
    for (const card of metrics) {
      expect(card.radius).toBe("10px");
      expect(card.borderTopWidth).toBe("1px");
    }
  });
}
