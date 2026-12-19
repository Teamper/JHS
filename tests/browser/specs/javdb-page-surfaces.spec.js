import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";
import { injectRealLayer } from "../harness/real-layer.js";

const fixture = name => readFile(new URL("../fixtures/" + name, import.meta.url), "utf8");
const options = {
  realFeedback: true,
  beforeUserscriptInjection: injectRealLayer,
  settingOverrides: {
    themeMode: "dark", enableLoadScreenShot: "no", enableLoadPreviewVideo: "no",
    enableLoadReview: "no", enableLoadRelatedList: "no", enableLoadOtherSite: "no",
  },
};

for (const path of ["direct", "iframe"]) test(`JavDB themed page and nested detail surfaces ${path}`, async ({ context, page }, info) => {
  test.skip(!["desktop-wide", "mobile"].includes(info.project.name), "desktop and touch layouts");
  await fulfillHostFixtures(context);
  const html = await fixture("javdb-detail-surfaces.html");
  const css = await fixture("javdb-app-11569924.css");
  await context.route("https://javdb.com/packs/css/app-11569924.css", route => route.fulfill({ contentType: "text/css", body: css }));
  await context.route("https://javdb.com/v/**", route => route.fulfill({ contentType: "text/html", body: html }));
  const url = "https://javdb.com/v/theme-test";
  let frame = page;
  if (path === "iframe") {
    await page.goto("https://javdb.com/");
    await injectUserscriptRuntime(page, options);
    await page.waitForFunction(() => window.__jhsBrowserDiagnostics.bootstrapPhases["first-ready"]);
    const navigation = page.waitForEvent("framenavigated", { predicate: f => f.url().includes("/v/theme-test") });
    await page.evaluate(url => window.utils.openPage(url, "ABC-123"), url);
    frame = await navigation;
    await frame.waitForLoadState("domcontentloaded");
  } else await page.goto(url);

  const otherPanel = frame.locator("aside.panel");
  const original = await otherPanel.evaluate(node => getComputedStyle(node).backgroundColor);
  await injectUserscriptRuntime(frame, options);
  await expect(frame.locator(".preview-images")).toHaveAttribute("data-jhs-native-gallery", "true");
  for (const theme of ["dark", "light"]) {
    // Leave JavDB dark while switching JHS in place.
    await frame.evaluate(mode => window.settingsService.set("themeMode", mode), theme);
    await expect(frame.locator("html")).toHaveAttribute("data-jhs-theme", theme);
    const report = await frame.evaluate(() => {
      const token = name => {
        const value = getComputedStyle(document.documentElement).getPropertyValue("--jhs-" + name).trim();
        return "rgb(" + value.slice(1).match(/../g).map(pair => parseInt(pair, 16)).join(", ") + ")";
      };
      const problems = [];
      const check = (selector, key, expected) => {
        let node = document.querySelector(selector);
        let actual = getComputedStyle(node)[key];
        while (key === "backgroundColor" && actual === "rgba(0, 0, 0, 0)" && node.parentElement) {
          node = node.parentElement;
          actual = getComputedStyle(node)[key];
        }
        if (actual !== expected) problems.push({ selector, key, actual, expected });
      };
      for (const selector of ["html", "body", ".section", ".video-detail", ".message.video-panel", ".message-body"])
        check(selector, "backgroundColor", token("bg"));
      for (const selector of [".video-meta-panel", ".movie-panel-info", ".panel-block", ".copy-to-clipboard", ".preview-images"])
        check(selector, "backgroundColor", token("surface"));
      for (const selector of [".current-title", ".panel-block strong", ".panel-block .value"]) check(selector, "color", token("text"));
      check(".panel-block", "borderBottomColor", token("border"));
      check(".panel-block .has-text-grey", "color", token("text-muted"));
      check(".actor-female", "color", "rgb(255, 0, 153)");
      return problems;
    });
    expect(report).toEqual([]);
    if (info.project.name === "desktop-wide") {
      await expect(frame.locator(".panel-block .value").first()).toHaveCSS("font-size", "16px");
      await expect(frame.locator(".panel-block .has-text-grey")).toHaveCSS("font-size", "14px");
    }
    const gallery = await frame.locator(".preview-images").boundingBox();
    const summary = await frame.locator(".video-meta-panel").boundingBox();
    expect(Math.abs(gallery.x - summary.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(gallery.width - summary.width)).toBeLessThanOrEqual(1);
    await expect(otherPanel).toHaveCSS("background-color", original);
    await expect(frame.locator("html")).toHaveAttribute("data-theme", "dark");
    if (path === "direct") await page.screenshot({ path: info.outputPath(`page-${theme}.png`), animations: "disabled" });
  }
  if (path === "iframe") {
    await page.keyboard.press("Escape");
    await expect(page.locator(".layui-layer")).toHaveCount(0);
  }
});

test("JavDB account pages keep the original canvas and panel colors", async ({ context, page }, info) => {
  test.skip(!["desktop-wide", "mobile"].includes(info.project.name), "desktop and touch layouts");
  await fulfillHostFixtures(context);
  const url = "https://javdb.com/users/edit";
  const css = await fixture("javdb-app-11569924.css");
  await context.route(url, route => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html data-theme="dark"><head><style>${css}</style></head>
      <body><main class="section"><div class="panel">Account</div></main></body></html>`,
  }));
  await page.goto(url);
  const backgrounds = () => page.locator("html, body, main.section, main .panel")
    .evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
  const original = await backgrounds();
  await injectUserscriptRuntime(page, { settingOverrides: { themeMode: "light" } });
  await expect(page.locator("html")).toHaveAttribute("data-jhs-theme", "light");
  expect(await backgrounds()).toEqual(original);
});
