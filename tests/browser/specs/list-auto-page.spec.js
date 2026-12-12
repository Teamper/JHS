import { expect, test } from "@playwright/test";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";

const tagUrl = "https://javdb.com/tags?t=d&c10=1";

function tagPage(carNums, nextPage) {
    const cards = carNums.map(carNum => `
        <div class="item">
            <a class="box" href="/v/${carNum.toLowerCase()}">
                <div class="cover" aria-hidden="true"></div>
                <div class="video-title"><strong>${carNum}</strong> 测试作品</div>
                <div class="meta">2026-08-25</div>
            </a>
            <div class="tags"></div>
        </div>`).join("");
    const next = nextPage ? `<a class="pagination-next" href="?t=d&amp;c10=1&amp;page=${nextPage}">下一页</a>` : "";
    return `<!doctype html>
        <html lang="zh-CN"><head><meta charset="utf-8"><title>JavDB 标签筛选</title>
        <style>
            #tag-results { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
            #tag-results .cover { height: 150px; background: #e9eef3; }
        </style></head><body>
        <nav id="navbar-menu-user" style="display:none"><div class="navbar-end"></div></nav>
        <section class="section"><div class="container">
            <h1 class="title is-4">JavDB 标签筛选</h1>
            <nav class="main-tabs"></nav>
            <div id="tag-results" class="movie-list">${cards}</div>
            <nav class="pagination">${next}</nav>
        </div></section></body></html>`;
}

test("JavDB tag results keep auto-paging across pages hidden by the watched filter", async ({ context, page }, info) => {
    test.skip(info.project.name !== "desktop-wide", "one viewport covers the filtered waterfall");
    const watched = ["ABC-103", "ABC-104", "ABC-105"];
    const pages = [tagPage(["ABC-101"], 2), tagPage(["ABC-102"], 3), tagPage(watched)];
    const requests = [];
    await fulfillHostFixtures(context);
    await context.route(url => url.origin === "https://javdb.com" && url.pathname === "/tags", async route => {
        if (!route.request().isNavigationRequest()) requests.push(route.request().url());
        const number = Number(new URL(route.request().url()).searchParams.get("page") ?? 1);
        const html = pages[number - 1];
        await route.fulfill({ status: html ? 200 : 404, contentType: "text/html; charset=utf-8", body: html ?? "" });
    });
    await page.goto(tagUrl);
    const cards = page.locator("#tag-results > .item");
    await cards.first().evaluate(card => { card.style.minHeight = "1600px"; });
    await injectUserscriptRuntime(page, {
        hostStyles: true,
        settingOverrides: { autoPage: "yes", defaultQuickFilterTab: "all", themeMode: "light" },
        beforeUserscriptInjection: host => host.evaluate(async carNums => {
            const store = window.localforage.createInstance({ name: "JAV-JHS", storeName: "appData" });
            await store.setItem("car_list", carNums.map(carNum => ({ carNum, stateFlags: { watched: true } })));
        }, watched),
    });
    const loader = page.locator(".jhs-scroll");
    expect(await loader.evaluate(element => element.getBoundingClientRect().top - window.innerHeight)).toBeGreaterThan(500);
    expect(requests).toEqual([]);

    const watchedFilter = page.locator('#jhs-quick-filter [data-jhs-filter="hasWatch"]');
    await watchedFilter.click();
    await expect(watchedFilter).toHaveAttribute("aria-selected", "true");
    await expect(cards.first()).toBeHidden();
    await expect(cards.locator("strong:visible")).toHaveText(watched);
    await expect(cards.filter({ hasText: "ABC-102" })).toBeAttached();
    await expect(cards.filter({ hasText: "ABC-102" })).toBeHidden();
    await expect(loader).toHaveText("已经到底了");
    expect(requests).toEqual([`${tagUrl}&page=2`, `${tagUrl}&page=3`]);

    const screenshot = info.outputPath("javdb-tag-watched.png");
    await page.screenshot({ path: screenshot });
    await info.attach("JavDB 标签与已观看筛选", { path: screenshot, contentType: "image/png" });
});

test("JavDB follows the supplied tag link beyond page 60 and keeps new works after overlaps", async ({ context, page }, info) => {
    test.skip(info.project.name !== "desktop-wide");
    const query = "?c7=390&c9=gt-120&c11=2005,2006&page=";
    const url = "https://javdb.com/tags" + query;
    const requested = [];
    await fulfillHostFixtures(context);
    await context.route("https://javdb.com/tags?**", route => {
        requested.push(route.request().url());
        const body = requested.length === 1
            ? tagPage(["ABC-601", "ABC-602"], 61).replace("?t=d&amp;c10=1&amp;page=61", query + "61")
            : tagPage(["ABC-601", "ABC-602", "ABC-611"]);
        return route.fulfill({ contentType: "text/html; charset=utf-8", body });
    });
    await page.goto(url + "60");
    await injectUserscriptRuntime(page, { settingOverrides: { autoPage: "yes", defaultQuickFilterTab: "all" } });
    await expect(page.locator("#tag-results .video-title strong")).toHaveText(["ABC-601", "ABC-602", "ABC-611"]);
    expect(requested).toEqual([url + "60", url + "61"]);
});

test("blocking an actor saves the visible page and offers cancellable history separately", async ({ context, page }, info) => {
    test.skip(info.project.name !== "desktop-wide");
    await fulfillHostFixtures(context);
    const url = "https://javdb.com/actors/fixture";
    const requests = [];
    await context.route(url + "**", route => {
        requests.push(route.request().url());
        const body = tagPage(["ABC-001"], 2).replace('<nav class="main-tabs">', '<h2 class="actor-section-name">Fixture</h2><div class="toolbar"></div><nav class="main-tabs">');
        return route.fulfill({ contentType: "text/html; charset=utf-8", body });
    });
    await page.goto(url);
    await injectUserscriptRuntime(page, { settingOverrides: { enableLoadActressInfo: "no", autoPage: "no", checkRequestSleep: 3000, enableCheckBlacklist: "no" } });
    const entry = page.locator("#addBlacklistBtn");
    await entry.click();
    await page.locator(".layui-layer-btn").getByText("屏蔽", { exact: true }).click();
    await expect(entry).toHaveText("已加入黑名单");
    await expect.poll(() => page.evaluate(async () => (await window.stateService.getBlacklistCarList()).map(item => item.carNum))).toContain("ABC-001");
    await entry.click();
    await page.locator(".layui-layer-btn").getByText("补齐", { exact: true }).click();
    const progress = page.getByRole("dialog", { name: "补齐历史屏蔽" });
    await expect(progress).toContainText("已处理 1 页");
    await page.screenshot({ path: info.outputPath("blacklist-history.png") });
    await progress.getByRole("button", { name: "取消" }).click();
    await expect(progress).toBeHidden();
    expect(requests).toEqual([url]);
});
