import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";

const fixture = await readFile(new URL("../../fixtures/integrations/javdb/web-short-reviews.html", import.meta.url), "utf8");

test("JavDB keeps page one visible and retries only the failed review page", async ({ page, context }, info) => {
  test.skip(!["desktop-wide", "mobile"].includes(info.project.name), "desktop and mobile review coverage");
  await fulfillHostFixtures(context);
  const requests = [];
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await context.route("**/v/test-id/reviews/lastest?*", async route => {
    const number = Number(new URL(route.request().url()).searchParams.get("page"));
    requests.push(number);
    if (requests.length === 2) {
      await pending;
      return route.fulfill({ status: 503, body: "Service unavailable" });
    }
    const body = number === 1
      ? fixture.replace("</nav>", '<a rel="next" href="?page=2">下一页</a></nav>')
      : fixture.replace("item-17", "item-18").replace("</dl>", '<dt class="review-item"></dt></dl>');
    return route.fulfill({ contentType: "text/html; charset=utf-8", body });
  });
  await page.goto("https://javdb.com/v/test-id");
  await injectUserscriptRuntime(page, { settingOverrides: { enableLoadReview: "yes", reviewCount: 20, enableLoadRelated: "no" } });
  const panel = page.locator(".jhs-review-panel");
  try {
    await expect(panel.locator(".jhs-review-item")).toHaveCount(1);
    await expect.poll(() => requests.slice()).toEqual([1, 2]);
  } finally { release(); }
  await expect(panel.locator(".jhs-review-footer")).toContainText("HTTP 503");
  await expect(panel.locator(".jhs-review-item")).toHaveCount(1);
  await panel.getByRole("button", { name: "重试", exact: true }).click();
  await expect(panel.locator(".jhs-review-floor")).toHaveText(["#1楼", "#2楼"]);
  await expect(panel.locator(".jhs-review-end")).toBeVisible();
  await expect(panel.locator(".jhs-review-content img")).toHaveCount(0);
  expect(requests).toEqual([1, 2, 2]);
});

test("related lists distinguish login and VIP, then keep page one during retry", async ({ page, context }) => {
  await fulfillHostFixtures(context);
  const fixtureHtml = await readFile(new URL("../../fixtures/integrations/javdb/web-related-lists.html", import.meta.url), "utf8");
  const requests = [];
  await context.route("**/v/test-id/lists/related*", async route => {
    requests.push(new URL(route.request().url()).searchParams.get("page") ?? "1");
    const body = [
      "window.openAuthModal ? window.openAuthModal('signin') : window.location.href='/login';",
      "need_vip", fixtureHtml, "", '<a href="/lists/xyz">另一份清单</a>',
    ][requests.length - 1];
    return route.fulfill({ status: requests.length === 4 ? 503 : 200, contentType: "text/html; charset=utf-8", body });
  });
  await page.goto("https://javdb.com/v/test-id");
  await injectUserscriptRuntime(page, { settingOverrides: { enableLoadReview: "no", enableLoadRelated: "yes" } });
  const panel = page.locator(".jhs-related-panel");
  await expect(panel).toContainText("请先登录 JavDB 网页");
  const retry = panel.getByRole("button", { name: "重试", exact: true });
  await retry.click();
  await expect(panel).toContainText("要求会员权限");
  await retry.click();
  const titles = panel.locator(".jhs-related-title");
  await expect(titles).toHaveText(["清单 <示例>"]);
  await expect(titles).toHaveAttribute("href", "/lists/abc7");
  const more = panel.locator(".jhs-related-load-more");
  await more.click();
  await expect(more).toHaveText("加载失败，请重试");
  await expect(titles).toHaveCount(1);
  await more.click();
  await expect(titles).toHaveText(["清单 <示例>", "另一份清单"]);
  await expect(more).toHaveCount(0);
  expect(requests).toEqual(["1", "1", "1", "2", "2"]);
});
