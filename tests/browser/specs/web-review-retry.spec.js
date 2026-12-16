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
