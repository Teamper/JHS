import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";
import { injectRealLayer } from "../harness/real-layer.js";
import { boot as bootUiRoot } from "../harness/ui-root-scenes.js";
import { clickSettingsCategory } from "../harness/settings-navigation.js";

const fixture = name => readFile(new URL("../fixtures/" + name, import.meta.url), "utf8");

test("mobile FAB stays reachable and avoids overlapping panel toggles without jitter", async ({ context, page }, info) => {
  test.skip(!["mobile", "mobile-small"].includes(info.project.name), "mobile FAB collision viewports");
  await fulfillHostFixtures(context);
  const html = await fixture("javdb-detail-surfaces.html");
  const css = await fixture("javdb-app-11569924.css");
  await context.route("https://javdb.com/packs/css/app-11569924.css", r => r.fulfill({ contentType: "text/css", body: css }));
  await context.route("https://javdb.com/v/**", r => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("https://javdb.com/v/fab-overlap-test");
  await injectUserscriptRuntime(page, {
    realFeedback: true,
    beforeUserscriptInjection: injectRealLayer,
    settingOverrides: {
      themeMode: "dark", enableLoadScreenShot: "no", enableLoadPreviewVideo: "no",
      enableLoadReview: "yes", enableLoadRelatedList: "yes", enableLoadOtherSite: "no",
    },
  });
  const toggles = page.locator(".jhs-panel-toggle");
  await expect(toggles).toHaveCount(2);
  const fab = page.locator("#jhs-fab");
  await expect(fab).toBeVisible();

  const checkClear = async (label, targetIndex = 0) => {
    const state = await page.evaluate((idx) => {
      const fabEl = document.querySelector("#jhs-fab");
      const fabRect = fabEl.getBoundingClientRect();
      const target = document.querySelectorAll(".jhs-panel-toggle")[idx];
      const targetRect = target.getBoundingClientRect();
      const title = target.closest("header").querySelector("h2, h3").getBoundingClientRect();
      const coversTitle = title.left < fabRect.right && title.right > fabRect.left && title.top < fabRect.bottom && title.bottom > fabRect.top;
      const overlaps = !(targetRect.right <= fabRect.left || targetRect.left >= fabRect.right || targetRect.bottom <= fabRect.top || targetRect.top >= fabRect.bottom);
      const fabHit = document.elementFromPoint(fabRect.left + fabRect.width / 2, fabRect.top + fabRect.height / 2);
      const inView = targetRect.top >= 0 && targetRect.bottom <= innerHeight;
      const targetHit = inView ? document.elementFromPoint(targetRect.left + targetRect.width / 2, targetRect.top + targetRect.height / 2) : null;
      return {
        overlaps, coversTitle,
        fabDock: fabEl.getAttribute("data-jhs-fab-dock") || "right",
        fabBox: { x: Math.round(fabRect.x), y: Math.round(fabRect.y), w: Math.round(fabRect.width), h: Math.round(fabRect.height) },
        fabReachable: Boolean(fabHit?.closest("#jhs-fab")),
        targetInView: inView,
        targetReachable: !inView || Boolean(targetHit?.closest(".jhs-panel-toggle")),
      };
    }, targetIndex);
    expect(state.overlaps, `${label} overlap`).toBe(false);
    expect(state.coversTitle, `${label} panel title`).toBe(false);
    expect(state.fabReachable, `${label} fab reachable`).toBe(true);
    expect(state.targetReachable, `${label} toggle reachable`).toBe(true);
    return state;
  };

  // Initial load (390x844 naturally places first toggle inside the bottom-right FAB band).
  const initial = await checkClear("initial", 0);
  await page.screenshot({ path: info.outputPath("fab-detail-initial.png"), animations: "disabled" });

  // Force the second toggle right into the bottom-right resting FAB zone.
  const targetY = await page.evaluate(() => {
    const r = document.querySelectorAll(".jhs-panel-toggle")[1].getBoundingClientRect();
    return Math.max(0, Math.round(scrollY + r.bottom - (innerHeight - 36)));
  });
  await page.evaluate(y => window.scrollTo(0, y), targetY);
  await page.waitForTimeout(100);
  const firstCheck = await checkClear("overlap-zone", 1);
  // Stability check: repeated identical scroll keeps exact same dock and position (no jitter).
  await page.waitForTimeout(100);
  const secondCheck = await checkClear("overlap-zone-stable", 1);
  expect(secondCheck.fabDock).toBe(firstCheck.fabDock);
  expect(secondCheck.fabBox).toEqual(firstCheck.fabBox);
  await page.screenshot({ path: info.outputPath("fab-detail-overlap-zone.png"), animations: "disabled" });

  // Clicking both FAB and toggle works without interception.
  await toggles.nth(1).click();
  await expect(toggles.nth(1)).toHaveAttribute("aria-expanded", "true");
  await fab.click();
  await expect(page.locator("#jhs-fab-menu")).toHaveAttribute("aria-hidden", "false");
  await page.keyboard.press("Escape");
  await expect(page.locator("#jhs-fab-menu")).toHaveAttribute("aria-hidden", "true");

  // Scroll to bottom: safe area clears FAB and returns it to default right side.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(100);
  await checkClear("bottom-safe-area", 1);
  expect(initial).toBeTruthy();

  // Resizing to desktop cleans up FAB and dodge variables.
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator("#jhs-fab")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--jhs-fab-dodge-offset"))).toBe("");
});

test("mobile FAB respects env(safe-area-inset-bottom) on detail pages without jitter", async ({ context, page }, info) => {
  test.skip(info.project.name !== "mobile", "390x844 safe-area inset regression");
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 34, bottomMax: 34 } });
  await fulfillHostFixtures(context);
  const html = await fixture("javdb-detail-surfaces.html");
  const css = await fixture("javdb-app-11569924.css");
  await context.route("https://javdb.com/packs/css/app-11569924.css", r => r.fulfill({ contentType: "text/css", body: css }));
  await context.route("https://javdb.com/v/**", r => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto("https://javdb.com/v/fab-safe-area-test");
  await injectUserscriptRuntime(page, {
    realFeedback: true,
    beforeUserscriptInjection: injectRealLayer,
    settingOverrides: {
      themeMode: "dark", enableLoadScreenShot: "no", enableLoadPreviewVideo: "no",
      enableLoadReview: "no", enableLoadRelatedList: "no", enableLoadOtherSite: "no",
    },
  });
  const toggle = page.locator(".jhs-related-toggle");
  const fab = page.locator("#jhs-fab");
  await expect(toggle).toBeVisible();
  await expect(fab).toBeVisible();

  const waitFrames = async () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.evaluate(() => {
    window.scrollTo(0, window.scrollY + document.querySelector(".jhs-related-toggle").getBoundingClientRect().bottom - (window.innerHeight - 96));
  });
  await waitFrames();
  await page.waitForTimeout(100);
  await waitFrames();

  const checkHit = async () => page.evaluate(() => {
    const fabEl = document.querySelector("#jhs-fab");
    const fabRect = fabEl.getBoundingClientRect();
    const toggleEl = document.querySelector(".jhs-related-toggle");
    const toggleRect = toggleEl.getBoundingClientRect();
    const x = toggleRect.left + toggleRect.width / 2;
    const y = toggleRect.bottom - 8;
    const hitToggle = document.elementFromPoint(x, y);
    const hitFab = document.elementFromPoint(fabRect.left + fabRect.width / 2, fabRect.top + fabRect.height / 2);
    const overlaps = !(toggleRect.right <= fabRect.left || toggleRect.left >= fabRect.right || toggleRect.bottom <= fabRect.top || toggleRect.top >= fabRect.bottom);
    return {
      fabDock: fabEl.getAttribute("data-jhs-fab-dock") || "right",
      fabBox: { x: Math.round(fabRect.x), y: Math.round(fabRect.y), w: Math.round(fabRect.width), h: Math.round(fabRect.height) },
      toggleBottom: Math.round(toggleRect.bottom),
      fabTop: Math.round(fabRect.top),
      overlaps,
      toggleHitOk: Boolean(hitToggle?.closest(".jhs-related-toggle")),
      toggleHitTag: hitToggle ? `${hitToggle.tagName}#${hitToggle.id}.${hitToggle.className}` : "null",
      fabHitOk: Boolean(hitFab?.closest("#jhs-fab")),
    };
  });

  const first = await checkHit();
  expect(first.overlaps, `safe-area overlap: ${JSON.stringify(first)}`).toBe(false);
  expect(first.toggleHitOk, `expand hit intercepted by ${first.toggleHitTag}`).toBe(true);
  expect(first.fabHitOk, "fab hit reachable").toBe(true);

  await page.waitForTimeout(120);
  const second = await checkHit();
  expect(second.fabDock).toBe(first.fabDock);
  expect(second.fabBox).toEqual(first.fabBox);

  // Native click works and FAB menu keeps usable space.
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await fab.click();
  const menu = page.locator("#jhs-fab-menu");
  await expect(menu).toHaveAttribute("aria-hidden", "false");
  const menuRect = await menu.evaluate(el => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) };
  });
  expect(menuRect.height).toBeGreaterThanOrEqual(120);
  expect(menuRect.top).toBeGreaterThanOrEqual(0);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-hidden", "true");

  // Batch progress disables vertical dodge so FAB never jumps over the progress bar.
  await page.evaluate(() => {
    const bp = document.createElement("div");
    bp.id = "jhs-batch-progress";
    bp.className = "jhs-ui jhs-batch-progress";
    bp.textContent = "处理中";
    document.body.append(bp);
  });
  await waitFrames();
  expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--jhs-fab-dodge-offset"))).toBe("");
});

test("mobile FAB clears list card tool buttons and keeps both reachable", async ({ context, page }, info) => {
  test.skip(!["mobile", "mobile-small"].includes(info.project.name), "mobile list FAB collision viewports");
  await bootUiRoot(page, context, "dark");
  const fab = page.locator("#jhs-fab");
  await expect(fab).toBeVisible();
  await page.evaluate(() => {
    const item = document.querySelector('[data-jhs-primary-list] > .item');
    const tags = item.querySelector(".tags");
    tags.style.display = "flex";
    const list = item.parentElement;
    // Pad the list vertically so the card tool row can sit right inside the bottom FAB zone.
    const spacerTop = document.createElement("div");
    spacerTop.style.height = `${Math.max(480, window.innerHeight - 180)}px`;
    const spacerBottom = document.createElement("div");
    spacerBottom.style.height = `${window.innerHeight}px`;
    list.before(spacerTop);
    list.after(spacerBottom);
  });
  const cardBtn = page.locator('[data-jhs-primary-list] > .item .tags .jhs-btn').first();
  await expect(cardBtn).toBeVisible();
  const scrollY = await cardBtn.evaluate(el => {
    const r = el.getBoundingClientRect();
    return Math.max(0, Math.round(window.scrollY + r.bottom - (window.innerHeight - 36)));
  });
  await page.evaluate(y => window.scrollTo(0, y), scrollY);
  await page.waitForTimeout(100);
  const check = await page.evaluate(() => {
    const fabRect = document.querySelector("#jhs-fab").getBoundingClientRect();
    const btn = document.querySelector('[data-jhs-primary-list] > .item .tags .jhs-btn');
    const r = btn.getBoundingClientRect();
    const overlaps = !(r.right <= fabRect.left || r.left >= fabRect.right || r.bottom <= fabRect.top || r.top >= fabRect.bottom);
    const hitBtn = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const hitFab = document.elementFromPoint(fabRect.left + fabRect.width / 2, fabRect.top + fabRect.height / 2);
    return { overlaps, btnOk: Boolean(hitBtn?.closest(".jhs-btn")), fabOk: Boolean(hitFab?.closest("#jhs-fab")) };
  });
  expect(check.overlaps).toBe(false);
  expect(check.btnOk).toBe(true);
  expect(check.fabOk).toBe(true);
  await page.screenshot({ path: info.outputPath("fab-list-card-tools.png"), animations: "disabled" });
});

test("mobile FAB stays bounded on 120-card list scroll and handles dynamic card insertion", async ({ context, page }, info) => {
  test.skip(info.project.name !== "mobile", "long-list FAB scroll performance regression");
  await bootUiRoot(page, context, "dark");
  const fab = page.locator("#jhs-fab");
  await expect(fab).toBeVisible();

  await page.evaluate(() => {
    const list = document.querySelector("[data-jhs-primary-list]");
    const template = list.querySelector(":scope > .item");
    template.querySelector(".tags").style.display = "flex";
    const frag = document.createDocumentFragment();
    for (let i = list.children.length; i < 120; i++) {
      const clone = template.cloneNode(true);
      clone.dataset.perfIdx = String(i);
      frag.append(clone);
    }
    list.append(frag);
  });
  await page.waitForTimeout(100);

  const metrics = await page.evaluate(async () => {
    const wait2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    await wait2();
    const origRect = Element.prototype.getBoundingClientRect;
    const origQsa = Document.prototype.querySelectorAll;
    let coverToolsRects = 0;
    let hiddenMenuRects = 0;
    const docQsaSelectors = [];
    Element.prototype.getBoundingClientRect = function () {
      if (this.closest(".jhs-card-menu")) hiddenMenuRects++;
      if (this.closest(".jhs-cover-tools")) coverToolsRects++;
      return origRect.call(this);
    };
    Document.prototype.querySelectorAll = function (selector) {
      docQsaSelectors.push(String(selector));
      return origQsa.call(this, selector);
    };
    try {
      const maxY = Math.max(1000, document.documentElement.scrollHeight - window.innerHeight);
      for (let i = 1; i <= 5; i++) {
        window.scrollTo(0, Math.round((maxY * i) / 5));
        await wait2();
      }
      const fabObstacleQsaCalls = docQsaSelectors.filter(s => s.includes("jhs-cover-tools") || s.includes("jhs-panel-toggle")).length;
      return { coverToolsRects, hiddenMenuRects, fabObstacleQsaCalls, docQsaSelectors };
    } finally {
      Element.prototype.getBoundingClientRect = origRect;
      Document.prototype.querySelectorAll = origQsa;
    }
  });

  // Previously 9600 cover-tools rects across 5 scrolls (1920/scroll). Now bounded to viewport controls only.
  expect(metrics.fabObstacleQsaCalls, `no FAB full-document querySelectorAll on scroll: ${JSON.stringify(metrics.docQsaSelectors)}`).toBe(0);
  expect(metrics.hiddenMenuRects, "never measures closed card menu buttons").toBe(0);
  expect(metrics.coverToolsRects, `bounded cover-tools measurements across 5 scrolls (got ${metrics.coverToolsRects})`).toBeLessThan(150);

  // Dynamically insert a new card and verify its toolbar is cleared and clickable.
  const dynamicCheck = await page.evaluate(async () => {
    const wait2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const list = document.querySelector("[data-jhs-primary-list]");
    const dynamicItem = list.querySelector(":scope > .item").cloneNode(true);
    dynamicItem.id = "jhs-dynamic-perf-card";
    list.append(dynamicItem);
    const btn = dynamicItem.querySelector(".jhs-cover-tools .jhs-btn");
    const r = btn.getBoundingClientRect();
    window.scrollTo(0, Math.max(0, Math.round(window.scrollY + r.bottom - (window.innerHeight - 36))));
    await wait2();
    await new Promise(resolve => setTimeout(resolve, 60));
    await wait2();
    const fabRect = document.querySelector("#jhs-fab").getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    const overlaps = !(br.right <= fabRect.left || br.left >= fabRect.right || br.bottom <= fabRect.top || br.top >= fabRect.bottom);
    const hitBtn = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
    const hitFab = document.elementFromPoint(fabRect.left + fabRect.width / 2, fabRect.top + fabRect.height / 2);
    return { overlaps, btnOk: Boolean(hitBtn?.closest("#jhs-dynamic-perf-card .jhs-btn")), fabOk: Boolean(hitFab?.closest("#jhs-fab")) };
  });
  expect(dynamicCheck.overlaps, "dynamic card toolbar does not overlap FAB").toBe(false);
  expect(dynamicCheck.btnOk, "dynamic card toolbar button is hit-testable").toBe(true);
  expect(dynamicCheck.fabOk, "FAB remains hit-testable near dynamic card").toBe(true);
});

test("mobile history pagination stays compact with 44px touch targets for 75 and 500 items", async ({ context, page }, info) => {
  test.skip(!["mobile", "mobile-small"].includes(info.project.name), "mobile history pagination viewports");
  await bootUiRoot(page, context, "dark");
  const inspectPagination = async (label) => {
    const metrics = await page.evaluate(() => {
      const footer = document.querySelector(".jhs-history-dialog .tabulator-footer");
      const paginator = footer.querySelector(".tabulator-paginator");
      const pages = paginator.querySelector(".tabulator-pages");
      const buttons = [...paginator.querySelectorAll("button.tabulator-page")];
      const navButtons = [...paginator.querySelectorAll(":scope > button.tabulator-page")];
      const navRows = new Set(navButtons.map(b => Math.round(b.getBoundingClientRect().top / 8)));
      const heights = buttons.map(b => Math.round(b.getBoundingClientRect().height));
      const overflow = footer.scrollWidth > footer.clientWidth + 1;
      const pagesClipped = pages ? pages.scrollWidth > pages.clientWidth + 1 : false;
      return {
        footerHeight: Math.round(footer.getBoundingClientRect().height),
        navRowCount: navRows.size,
        minHeight: Math.min(...heights),
        overflow,
        pagesClipped,
        buttonCount: buttons.length,
      };
    });
    expect(metrics.minHeight, `${label} touch target`).toBeGreaterThanOrEqual(44);
    expect(metrics.navRowCount, `${label} nav buttons on one compact row`).toBe(1);
    expect(metrics.overflow, `${label} footer horizontal overflow`).toBe(false);
    if (label === "75-items") expect(metrics.pagesClipped, `${label} page numbers fit unclipped`).toBe(false);
    await page.locator(".jhs-history-dialog .tabulator-footer").screenshot({ path: info.outputPath(`history-pagination-${label}.png`), animations: "disabled" });
  };

  await page.evaluate(() => window.__jhsBrowserDiagnostics.executeCommand("library.history.open"));
  await expect(page.locator(".tabulator-row").first()).toBeVisible();
  await inspectPagination("75-items");

  // Seed 500 records to confirm multi-page layout remains single-row without orphan buttons.
  await page.keyboard.press("Escape");
  await page.evaluate(async () => {
    const forage = window.localforage.createInstance({ driver: window.localforage.INDEXEDDB, name: "JAV-JHS", version: 1, storeName: "appData" });
    await forage.setItem("car_list", Array.from({ length: 500 }, (_, i) => ({
      carNum: `PG-${1000 + i}`, url: `https://javdb.com/v/pg-${i}`, names: "分页测试演员",
      remark: "", createDate: "2026-10-03 12:30:00", updateDate: "2026-10-04 12:30:00", publishTime: "2026-10-01",
      stateFlags: { downloaded: true, favorite: false, watched: false, blocked: false },
    })));
  });
  await page.evaluate(() => window.__jhsBrowserDiagnostics.executeCommand("library.history.open"));
  await expect(page.locator(".tabulator-row").first()).toBeVisible();
  await inspectPagination("500-items");

  // Verify clicking Next / Last / First keeps the active page fully visible without scrolling the outer page.
  const outerBefore = await page.evaluate(() => {
    const layout = document.querySelector(".jhs-history-layout");
    return { wx: window.scrollX, wy: window.scrollY, lt: layout.scrollTop, ll: layout.scrollLeft };
  });
  const assertActiveVisible = async (expectedPage) => {
    await expect(page.locator(".jhs-history-dialog .tabulator-page.active")).toHaveText(String(expectedPage));
    const state = await page.evaluate(() => {
      const footer = document.querySelector(".jhs-history-dialog .tabulator-footer");
      const pages = footer.querySelector(".tabulator-pages");
      const active = pages.querySelector(".tabulator-page.active");
      const pr = pages.getBoundingClientRect();
      const ar = active.getBoundingClientRect();
      const layout = document.querySelector(".jhs-history-layout");
      return {
        pagesLeft: pr.left,
        pagesRight: pr.right,
        activeLeft: ar.left,
        activeRight: ar.right,
        activeText: active.textContent.trim(),
        activeHeight: Math.round(ar.height),
        footerOverflow: footer.scrollWidth > footer.clientWidth + 1,
        wx: window.scrollX,
        wy: window.scrollY,
        ll: layout.scrollLeft,
      };
    });
    expect(state.activeLeft, `page ${expectedPage} left visible`).toBeGreaterThanOrEqual(state.pagesLeft - 0.5);
    expect(state.activeRight, `page ${expectedPage} right visible`).toBeLessThanOrEqual(state.pagesRight + 0.5);
    expect(state.activeHeight, `page ${expectedPage} touch target`).toBeGreaterThanOrEqual(44);
    expect(state.footerOverflow, `page ${expectedPage} no footer overflow`).toBe(false);
    expect(state.wx).toBe(outerBefore.wx);
    expect(state.wy).toBe(outerBefore.wy);
    expect(state.ll).toBe(outerBefore.ll);
  };

  await assertActiveVisible(1);
  const nextBtn = page.locator('.jhs-history-dialog button.tabulator-page[data-page="next"]');
  const lastBtn = page.locator('.jhs-history-dialog button.tabulator-page[data-page="last"]');
  const firstBtn = page.locator('.jhs-history-dialog button.tabulator-page[data-page="first"]');

  await nextBtn.click();
  await assertActiveVisible(2);
  await nextBtn.click();
  await assertActiveVisible(3);
  await lastBtn.click();
  await assertActiveVisible(10);
  await firstBtn.click();
  await assertActiveVisible(1);

  // Keyboard activation preserves focus on nav control and reveals active page.
  await nextBtn.focus();
  await page.keyboard.press("Enter");
  await assertActiveVisible(2);
  await expect(nextBtn).toBeFocused();
});

test("resource settings align built-in source controls cleanly on desktop and mobile", async ({ context, page }, info) => {
  test.skip(!["desktop-wide", "mobile", "mobile-small"].includes(info.project.name), "desktop and mobile settings alignment");
  await bootUiRoot(page, context, "dark");
  await page.evaluate(() => window.unsafeWindow.pluginManager.getBean("SettingPlugin").openSettingDialog("resources-panel"));
  const dialog = page.locator(".layui-layer").last();
  await expect(dialog.locator("#saveBtn")).toHaveAttribute("data-jhs-settings-ready", "true");
  await clickSettingsCategory(dialog.locator('[data-panel="resources-panel"]'));
  const cards = dialog.locator("#builtin-magnet-source-list .jhs-resource-card--builtin");
  await expect(cards.first()).toBeVisible();

  const metrics = await cards.evaluateAll(nodes => nodes.slice(0, 4).map(card => {
    const row = card.querySelector(".jhs-setting-row");
    const copy = row.children[0].getBoundingClientRect();
    const toggle = row.querySelector(".jhs-source-toggle")?.getBoundingClientRect();
    const priority = row.querySelector(".jhs-source-priority-label")?.getBoundingClientRect();
    const testBtn = row.querySelector(".jhs-source-test")?.getBoundingClientRect();
    return {
      title: card.querySelector("strong")?.textContent,
      copyWidth: Math.round(copy.width),
      cardWidth: Math.round(card.getBoundingClientRect().width),
      toggleLeft: toggle ? Math.round(toggle.left) : null,
      priorityLeft: priority ? Math.round(priority.left) : null,
      hasTest: Boolean(testBtn),
      overflow: card.scrollWidth > card.clientWidth + 1,
      testHeight: testBtn ? Math.round(testBtn.height) : null,
    };
  }));

  for (const item of metrics) {
    expect(item.overflow, `${item.title} overflow`).toBe(false);
  }
  if (info.project.name === "desktop-wide") {
    const toggleXs = new Set(metrics.map(m => m.toggleLeft));
    const priorityXs = new Set(metrics.map(m => m.priorityLeft));
    expect(toggleXs.size, "desktop toggle column aligned").toBe(1);
    expect(priorityXs.size, "desktop priority column aligned").toBe(1);
  } else {
    for (const item of metrics) {
      expect(item.copyWidth, `${item.title} copy not squished`).toBeGreaterThanOrEqual(item.cardWidth - 16);
      if (item.testHeight !== null) expect(item.testHeight).toBeGreaterThanOrEqual(44);
    }
  }
  await cards.first().scrollIntoViewIfNeeded();
  await dialog.locator("#builtin-magnet-source-list").screenshot({ path: info.outputPath("resource-sources-alignment.png"), animations: "disabled" });
});
