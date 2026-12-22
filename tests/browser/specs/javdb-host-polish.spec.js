import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";

const hostCssPromise = readFile(new URL("../fixtures/javdb-app-11569924.css", import.meta.url), "utf8");

function hexToRgb(hex) {
  const clean = hex.trim().replace("#", "");
  const parts = clean.match(/../g).map((value) => parseInt(value, 16));
  return `rgb(${parts.join(", ")})`;
}

for (const theme of ["light", "dark"]) {
  test(`JavDB list host polish unifies navbar setting button, category tabs and filter toolbar (${theme})`, async ({ context, page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-wide", "desktop-wide covers host polish layout");
    const hostCss = await hostCssPromise;
    await fulfillHostFixtures(context);
    await context.route("https://javdb.com/", (route) => route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html>
<html lang="zh-CN"${theme === "dark" ? ' data-theme="dark"' : ""}>
<head><meta charset="utf-8"><title>JavDB Host Polish List</title><style>${hostCss}</style></head>
<body>
  <nav class="navbar is-black">
    <div class="navbar-brand">
      <div class="navbar-search" style="display:none"></div>
    </div>
    <div id="navbar-menu-user" class="navbar-menu">
      <div class="navbar-end">
        <a class="navbar-item">跟随系统</a>
        <a class="navbar-item">简体中文</a>
        <a class="navbar-item">账号</a>
      </div>
    </div>
  </nav>
  <section class="section">
    <div class="container">
      <div class="main-tabs-wrap">
        <nav class="main-tabs tabs">
          <ul>
            <li class="is-active"><a href="/?t=censored">有码</a></li>
            <li><a href="/?t=uncensored">无码</a></li>
            <li><a href="/?t=fc2">FC2</a></li>
          </ul>
        </nav>
      </div>
      <nav class="sub-tabs tabs">
        <ul>
          <li class="is-active"><a href="/?c=1">全部</a></li>
          <li><a href="/?c=2">单体作品</a></li>
        </ul>
      </nav>
      <div class="toolbar">
        <div class="button-group">
          <div class="buttons are-small has-addons">
            <a class="button is-small is-info" href="?v=1">大封面</a>
            <a class="button is-small" href="?v=2">小封面</a>
          </div>
        </div>
        <div class="button-group">
          <div class="buttons are-small has-addons">
            <a class="button is-small" href="?f=play">可播放</a>
            <a class="button is-small is-info" href="?f=magnet">含磁链</a>
            <a class="button is-small" href="?f=all">全部</a>
          </div>
        </div>
      </div>
      <div class="movie-list">
        <div class="item">
          <a href="/v/abc-123" title="JavDB Fixture Movie">
            <div class="cover"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt=""></div>
            <div class="video-title"><strong>ABC-123</strong> JavDB Fixture Movie</div>
            <div class="meta">2026-08-25</div>
            <div class="score"><span class="value">4.2</span><span class="count">100人評價</span></div>
          </a>
          <div class="tags"></div>
        </div>
      </div>
    </div>
  </section>
</body>
</html>`,
    }));

    await page.goto("https://javdb.com/", { waitUntil: "domcontentloaded" });
    await injectUserscriptRuntime(page, { settingOverrides: { themeMode: theme, autoPage: "no", enableLoadReview: "no" } });
    await page.waitForFunction(() => Boolean(window.__jhsBrowserDiagnostics.bootstrapPhases["first-ready"]));
    const expectedBackground = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--jhs-bg"));
    for (const selector of ["html", "body"]) await expect(page.locator(selector)).toHaveCSS("background-color", hexToRgb(expectedBackground));
    await expect(page.locator("#setting-btn")).toBeVisible();
    await expect(page.locator("#setting-btn")).toHaveCSS("border-radius", "6px");
    await expect(page.locator(".main-tabs li.is-active a")).toHaveCSS("border-radius", "6px");
    await expect(page.locator(".toolbar .buttons.has-addons .button").first()).toHaveCSS("border-top-left-radius", "6px");

    const metrics = await page.evaluate(() => {
      const rootStyle = getComputedStyle(document.documentElement);
      const settingBtn = document.querySelector("#setting-btn");
      const settingStyle = getComputedStyle(settingBtn);
      const simpleSetting = document.querySelector(".simple-setting");
      const activeMainTab = document.querySelector(".main-tabs li.is-active a");
      const activeSubTab = document.querySelector(".sub-tabs li.is-active a");
      const addons = [...document.querySelectorAll(".toolbar .buttons.has-addons")][1].querySelectorAll(".button");
      const addonStyles = [...addons].map((button) => {
        const s = getComputedStyle(button);
        return {
          height: button.getBoundingClientRect().height,
          fontSize: s.fontSize,
          bg: s.backgroundColor,
          color: s.color,
          tl: s.borderTopLeftRadius,
          tr: s.borderTopRightRadius,
          bl: s.borderBottomLeftRadius,
          br: s.borderBottomRightRadius,
        };
      });
      return {
        tokens: {
          surface: rootStyle.getPropertyValue("--jhs-surface").trim(),
          accent: rootStyle.getPropertyValue("--jhs-accent").trim(),
          accentTint: rootStyle.getPropertyValue("--jhs-accent-tint").trim(),
          accentTextOn: rootStyle.getPropertyValue("--jhs-accent-text-on").trim(),
        },
        setting: {
          bg: settingStyle.backgroundColor,
          color: settingStyle.color,
          radius: settingStyle.borderRadius,
          height: settingBtn.getBoundingClientRect().height,
          popoverBg: getComputedStyle(simpleSetting).backgroundColor,
        },
        mainTab: {
          bg: getComputedStyle(activeMainTab).backgroundColor,
          color: getComputedStyle(activeMainTab).color,
          radius: getComputedStyle(activeMainTab).borderRadius,
        },
        subTab: {
          bg: getComputedStyle(activeSubTab).backgroundColor,
          color: getComputedStyle(activeSubTab).color,
          radius: getComputedStyle(activeSubTab).borderRadius,
        },
        addonStyles,
      };
    });

    expect(metrics.setting.bg).not.toBe("rgb(255, 255, 255)");
    expect(metrics.setting.bg).not.toBe(hexToRgb(metrics.tokens.surface));
    expect(metrics.setting.radius).toBe("6px");
    expect(metrics.setting.height).toBe(32);
    expect(metrics.setting.popoverBg).toBe(hexToRgb(metrics.tokens.surface));

    for (const tab of [metrics.mainTab, metrics.subTab]) {
      expect(tab.bg).toBe(hexToRgb(metrics.tokens.accentTint));
      expect(tab.bg).not.toBe("rgb(50, 115, 220)");
      expect(tab.color).toBe(hexToRgb(metrics.tokens.accent));
      expect(tab.radius).toBe("6px");
    }

    const [first, middle, last] = metrics.addonStyles;
    expect(first.height).toBe(32);
    expect(middle.height).toBe(32);
    expect(last.height).toBe(32);
    expect(first.fontSize).toBe("15px");
    expect(first.tl).toBe("6px");
    expect(first.bl).toBe("6px");
    expect(first.tr).toBe("0px");
    expect(first.br).toBe("0px");
    expect(middle.tl).toBe("0px");
    expect(middle.tr).toBe("0px");
    expect(middle.bg).toBe(hexToRgb(metrics.tokens.accent));
    expect(middle.color).toBe(hexToRgb(metrics.tokens.accentTextOn));
    expect(last.tr).toBe("6px");
    expect(last.br).toBe("6px");
    expect(last.tl).toBe("0px");
    expect(last.bl).toBe("0px");

    const listPolish = await page.evaluate(() => {
      const rootStyle = getComputedStyle(document.documentElement);
      const hex = rootStyle.getPropertyValue("--jhs-surface-2").trim().replace("#", "");
      const surface2 = `rgb(${hex.match(/../g).map(v => parseInt(v, 16)).join(", ")})`;
      const cover = document.querySelector(".movie-list .item .cover");
      const img = cover?.querySelector("img");
      const score = document.querySelector(".movie-list .item .score");
      const valueBox = score?.querySelector(".value")?.getBoundingClientRect();
      const countBox = score?.querySelector(".count")?.getBoundingClientRect();
      return {
        coverBg: cover ? getComputedStyle(cover).backgroundColor : null,
        surface2,
        imgFilter: img ? getComputedStyle(img).filter : null,
        imgOpacity: img ? getComputedStyle(img).opacity : null,
        scoreGap: valueBox && countBox ? Math.round((countBox.left - valueBox.right) * 10) / 10 : null,
      };
    });
    expect(listPolish.coverBg).toBe(listPolish.surface2);
    expect(listPolish.coverBg).not.toBe("rgb(170, 144, 132)");
    expect(listPolish.imgFilter).toBe("none");
    expect(listPolish.imgOpacity).toBe("1");
    expect(listPolish.scoreGap).toBeGreaterThanOrEqual(6);
  });

  test(`JavDB detail host polish unifies submit-magnet button and magnet-sort select (${theme})`, async ({ context, page }, testInfo) => {
    test.skip(!["desktop-wide", "mobile"].includes(testInfo.project.name), "desktop/mobile magnet controls");
    const hostCss = await hostCssPromise;
    await fulfillHostFixtures(context);
    await context.route("https://javdb.com/v/**", (route) => route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html>
<html lang="zh-CN"${theme === "dark" ? ' data-theme="dark"' : ""}>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>JavDB Host Polish Detail</title><style>${hostCss}</style></head>
<body>
  <nav class="navbar is-black">
    <div class="navbar-brand">
      <div class="navbar-search" style="display:none"></div>
    </div>
    <div id="navbar-menu-user" class="navbar-menu">
      <div class="navbar-end">
        <a class="navbar-item">账号</a>
      </div>
    </div>
  </nav>
  <main class="container">
    <div class="video-detail">
      <div class="video-meta-panel">
        <div class="columns">
          <div class="column column-video-cover"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt=""></div>
          <div class="column column-video-info">
            <a title="複製番號" data-clipboard-text="ABC-123">ABC-123</a>
            <h1>ABC-123 Browser Fixture</h1>
          </div>
        </div>
      </div>
      <div class="columns">
        <div class="column">
          <div id="magnets" data-controller="magnet-sort">
            <article class="message video-panel">
              <div class="message-body">
                <div class="magnet-sort">
                  <div class="buttons are-small">
                    <a id="host-submit-magnet" class="button is-small is-info is-outlined" href="/v/abc-123/magnets/new">提交磁链</a>
                  </div>
                  <span class="select is-small">
                    <select data-action="change->magnet-sort#sort">
                      <option value="0">全部 · 默认排序</option>
                      <option value="1">日期排序</option>
                    </select>
                  </span>
                </div>
                <div class="dropdown" hidden>
                  <div class="dropdown-trigger"><button class="button">全部 · 默认排序</button></div>
                  <div class="dropdown-menu">
                    <div class="dropdown-content">
                      <div class="dropdown-item">类型</div>
                      <a class="dropdown-item is-active">全部 <span>21</span></a>
                      <a class="dropdown-item">磁链 <span>19</span></a>
                      <a class="dropdown-item">ED2K <span>2</span></a>
                      <hr class="dropdown-divider">
                      <div class="dropdown-item">排序</div>
                      <button class="dropdown-item is-active">默认排序</button>
                      <button class="dropdown-item">日期（新→旧）</button>
                      <button class="dropdown-item">文件大小（大→小）</button>
                      <button class="dropdown-item">文件大小（小→大）</button>
                      <button class="dropdown-item">文件数（少→多）</button>
                    </div>
                  </div>
                </div>
                <div id="magnets-content" class="magnet-links">
                  <div class="item odd">
                    <div class="magnet-name"><a href="ed2k://|file|fixture.mkv|12345678|0123456789ABCDEF0123456789ABCDEF|/"><span class="name">ABC-123</span>
                      <div class="tags">
                        <span class="tag is-small is-light is-danger">ED2K</span>
                        <span class="tag is-small is-light is-primary">高清</span>
                        <span class="tag is-small is-light is-warning">字幕</span>
                      </div><span class="meta">1.30GB, 2个文件</span></a></div>
                    <div class="date">2026-09-01</div>
                    <div class="buttons"><button class="button is-small copy-to-clipboard" data-clipboard-text="ed2k://|file|fixture.mkv|12345678|0123456789ABCDEF0123456789ABCDEF|/">复制</button></div>
                  </div>
                </div>
              </div>
            </article>
          </div>
        </div>
      </div>
    </div>
  </main>
</body>
</html>`,
    }));

    await page.goto("https://javdb.com/v/polish-fixture", { waitUntil: "domcontentloaded" });
    await injectUserscriptRuntime(page, {
      settingOverrides: { themeMode: theme, enable115Offline: true, offlineProviderMode: "ask", enableLoadReview: "no", enableLoadRelated: "no", enableLoadScreenShot: "no", enableLoadPreviewVideo: "no", enableLoadOtherSite: "no" },
    });
    await page.waitForFunction(() => Boolean(window.__jhsBrowserDiagnostics.bootstrapPhases["first-ready"]));
    const offline = page.locator("#magnets-content .jhs-offline-btn");
    await expect(offline).toBeVisible();
    await expect(offline).toHaveAttribute("data-resource", "ed2k://|file|fixture.mkv|12345678|0123456789ABCDEF0123456789ABCDEF|/");
    await expect(page.locator("#magnets .jhs-select-trigger")).toBeVisible();
    const expectedSurface = await page.evaluate(() => {
      const hex = getComputedStyle(document.documentElement).getPropertyValue("--jhs-surface").trim().replace("#", "");
      return `rgb(${hex.match(/../g).map((value) => parseInt(value, 16)).join(", ")})`;
    });
    await expect(page.locator("#host-submit-magnet")).toHaveCSS("background-color", expectedSurface);
    await expect(page.locator("#magnets .jhs-select-trigger")).toHaveCSS("background-color", expectedSurface);

    const result = await page.evaluate(() => {
      const rootStyle = getComputedStyle(document.documentElement);
      const submitBtn = document.querySelector("#host-submit-magnet");
      const sortTrigger = document.querySelector("#magnets .jhs-select-trigger");
      const historyBtn = document.querySelector("#historyBtn");
      const sSubmit = getComputedStyle(submitBtn);
      const sSort = getComputedStyle(sortTrigger);
      return {
        tokens: {
          surface: rootStyle.getPropertyValue("--jhs-surface").trim(),
          border: rootStyle.getPropertyValue("--jhs-border").trim(),
          text: rootStyle.getPropertyValue("--jhs-text").trim(),
        },
        historyBg: historyBtn?.getClientRects().length ? getComputedStyle(historyBtn).backgroundColor : null,
        submit: {
          height: submitBtn.getBoundingClientRect().height,
          radius: sSubmit.borderRadius,
          bg: sSubmit.backgroundColor,
          borderColor: sSubmit.borderTopColor,
          color: sSubmit.color,
          fontSize: sSubmit.fontSize,
        },
        sort: {
          height: sortTrigger.getBoundingClientRect().height,
          radius: sSort.borderRadius,
          bg: sSort.backgroundColor,
          borderColor: sSort.borderTopColor,
          color: sSort.color,
          fontSize: sSort.fontSize,
        },
      };
    });

    if (result.historyBg) expect(result.historyBg).not.toBe("rgb(255, 255, 255)");
    const controlHeight = testInfo.project.name === "mobile" ? 44 : 32;
    expect(result.submit.height).toBe(controlHeight);
    expect(result.sort.height).toBe(controlHeight);
    expect(result.submit.radius).toBe("6px");
    expect(result.sort.radius).toBe("6px");
    const controlFont = testInfo.project.name === "mobile" ? "14px" : "15px";
    expect(result.submit.fontSize).toBe(controlFont);
    expect(result.sort.fontSize).toBe(controlFont);
    const mobile = testInfo.project.name === "mobile";
    await expect(page.locator("#magnets-content .name")).toHaveCSS("font-size", mobile ? "14px" : "16px");
    await expect(page.locator("#magnets-content .meta")).toHaveCSS("font-size", mobile ? "13px" : "14px");
    await expect(page.locator("#magnets-content .tags .tag").first()).toHaveCSS("font-size", mobile ? "12px" : "14px");
    expect(result.submit.bg).toBe(hexToRgb(result.tokens.surface));
    expect(result.sort.bg).toBe(hexToRgb(result.tokens.surface));
    expect(result.submit.borderColor).toBe(hexToRgb(result.tokens.border));
    expect(result.sort.borderColor).toBe(hexToRgb(result.tokens.border));
    expect(result.submit.color).toBe(hexToRgb(result.tokens.text));
    expect(result.sort.color).toBe(hexToRgb(result.tokens.text));

    const token = async name => hexToRgb(await page.evaluate(key => getComputedStyle(document.documentElement).getPropertyValue("--jhs-" + key), name));
    for (const [label, tone] of [["高清", "success"], ["字幕", "warning"], ["ED2K", "danger"]]) {
      const tag = page.locator("#magnets-content .tag").filter({ hasText: label });
      await expect(tag).toHaveCSS("color", await token(tone));
      await expect(tag).toHaveCSS("background-color", await token(tone + "-tint"));
      await expect(tag).toHaveCSS("border-radius", "999px");
      await expect(tag).toHaveCSS("height", "24px");
    }
    await page.locator("#magnets-content").screenshot({ path: testInfo.outputPath("magnet-tags.png") });
    await expect(page.locator("#magnets .dropdown")).toBeHidden();
    // Exercise the combined host dropdown in the same toolbar position as the older select.
    await page.locator("#magnets .dropdown").evaluate(dropdown => {
      document.querySelector("#magnets .magnet-sort .select").replaceWith(dropdown);
      dropdown.hidden = false;
      dropdown.querySelector(".dropdown-trigger").addEventListener("click", () => dropdown.classList.toggle("is-active"));
    });
    const trigger = page.locator("#magnets .dropdown-trigger button");
    const menu = page.locator("#magnets .dropdown-content");
    await expect(menu).toBeHidden();
    await trigger.click();
    await expect(menu).toBeVisible();
    await expect(menu).toHaveCSS("background-color", expectedSurface);
    await expect(menu).toHaveCSS("border-radius", "10px");
    const option = menu.locator("button:not(.is-active)").first();
    await expect(option).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(option).toHaveCSS("color", await token("text"));
    await expect(option).toHaveCSS("min-height", testInfo.project.name === "mobile" ? "44px" : "36px");
    await expect(menu.locator(".is-active")).toHaveCount(2);
    const bounds = await menu.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(page.viewportSize().width);
    for (const selected of await menu.locator(".is-active").all()) {
      await expect(selected).toHaveCSS("background-color", await token("accent-tint"));
      await expect(selected).toHaveCSS("color", await token("accent"));
    }
    await menu.screenshot({ path: testInfo.outputPath("magnet-menu.png") });
    await trigger.click();
    await expect(menu).toBeHidden();
  });
}

for (const theme of ["light", "dark"]) {
  test(`JavDB mobile homepage filters use the available row width (#34, ${theme})`, async ({ context, page }, info) => {
    test.skip(info.project.name !== "mobile", "one touch session covers the width matrix");
    await fulfillHostFixtures(context);
    const home = await readFile(new URL("../fixtures/javdb-home-multiple-lists.html", import.meta.url), "utf8");
    const toolbar = await readFile(new URL("../fixtures/javdb-video-toolbar.html", import.meta.url), "utf8");
    const body = home.replace("</head>", `<style>${await hostCssPromise}</style></head>`)
      .replace('<div class="toolbar">站点影片筛选</div>', toolbar);
    await context.route("https://javdb.com/", route => route.fulfill({ contentType: "text/html", body }));
    await page.goto("https://javdb.com/");
    await injectUserscriptRuntime(page, { settingOverrides: { themeMode: theme, autoPage: "no", enableTitleSelectFilter: "yes" } });
    const filters = page.locator(".video-toolbar .toolbar-filters");
    for (const width of [375, 360, 390, 430, 320, 844, 390, 411, 1280]) {
      if (width === 411) {
        await filters.evaluate(group => {
          group.parentElement.style.maxWidth = "376px";
          group.style.maxWidth = "145px";
          group.querySelector(".buttons").style.width = "145px";
        });
      }
      await page.setViewportSize({ width, height: width === 844 ? 390 : 844 });
      const geometry = await filters.evaluate(group => {
        const buttons = [...group.querySelectorAll("a")];
        const rects = buttons.map(button => button.getBoundingClientRect());
        return {
          fraction: group.offsetWidth / group.parentElement.clientWidth,
          lines: new Set(rects.map(r => r.top)).size,
          fits: buttons.every((b, i) => b.scrollHeight <= b.clientHeight + 1 && b.scrollWidth <= b.clientWidth + 1
            && rects[i].right <= innerWidth + 1 && rects[i].left >= -1),
        };
      });
      if (width !== 844) {
        expect(geometry.fraction).toBeGreaterThan(0.95);
        expect(geometry.lines).toBeLessThanOrEqual(4);
      }
      expect(geometry.lines).toBeLessThan(8);
      expect(geometry.fits).toBe(true);
      await expect(filters.locator("a.is-info")).toHaveAttribute("href", "javascript:;");
      await expect(filters.locator("a").last()).toBeVisible();
      const covers = await page.locator('.toolbar a[href^="?v="]').evaluateAll(nodes => nodes.map(n => n.offsetTop));
      expect(covers[0]).toBe(covers[1]);
      const sort = page.locator('.toolbar a[href^="?sort="]');
      await expect(sort.first().locator("..")).not.toHaveCSS("display", "grid");
    }
  });
}
