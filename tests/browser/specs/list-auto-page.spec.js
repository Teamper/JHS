import { expect, test } from "@playwright/test";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";

const tagUrl = "https://javdb.com/tags?t=d&c10=1";

function tagPage(carNums, nextPage, year = 2026) {
    const cards = carNums.map(carNum => `
        <div class="item">
            <a class="box" href="/v/${carNum.toLowerCase()}">
                <div class="cover" aria-hidden="true"></div>
                <div class="video-title"><strong>${carNum}</strong> 测试作品</div>
                <div class="meta">${year}-08-25</div>
            </a>
            <div class="tags"></div>
        </div>`).join("");
    const next = nextPage ? `<a class="pagination-next" href="?t=d&amp;c10=1&amp;page=${nextPage}">下一页</a>` : "";
    return `<!doctype html>
        <html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>JavDB 标签筛选</title>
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

test("JavDB tag year range preserves filters, retries, skips empty years and deduplicates", async ({ context, page }, info) => {
    test.skip(!["desktop-wide", "mobile-small"].includes(info.project.name));
    await fulfillHostFixtures(context);
    const base = "https://javdb.com/tags?c7=390&c9=gt-120&sort=1";
    const requests = [];
    await context.route("https://javdb.com/tags?**", route => {
        const request = route.request();
        const url = new URL(request.url());
        if (!request.isNavigationRequest()) requests.push(url.href);
        const year = url.searchParams.get("c11");
        let body = tagPage(["ABC-101"], 60, 2016);
        if (requests.length === 1) body = "<form>Login</form>";
        else if (year === "2016" && url.searchParams.has("page")) body = tagPage(["ABC-102"], null, 2016);
        else if (year === "2015") body = tagPage([]).replace('<div id="tag-results" class="movie-list"></div>', '<div class="notification">没有找到结果</div>');
        else if (year === "2014") body = tagPage(["ABC-102", "ABC-103"], 1, 2014);
        return route.fulfill({ contentType: "text/html; charset=utf-8", body: body.replace('<nav class="main-tabs"></nav>', '<div id="tags"><select name="c11"><option>2016</option><option>2015</option><option>2014</option></select></div>') });
    });
    const inject = () => injectUserscriptRuntime(page, { hostStyles: true, settingOverrides: { autoPage: "yes", defaultQuickFilterTab: "all" } });
    await page.goto(base + "&page=3");
    await inject();
    const row = page.locator(".jhs-tag-years");
    await row.getByLabel("起始年份").selectOption("2014");
    await row.getByLabel("结束年份").selectOption("2016");
    await row.getByText("应用").click();
    await expect(page).toHaveURL(base + "&c11=2016&jhs_year=2014-2016");
    await inject();
    await expect(row.getByLabel("起始年份")).toHaveValue("2014");
    await page.getByText("点击重试", { exact: true }).click();
    await expect(page.locator(".jhs-scroll")).toHaveText("已经到底了");
    await expect(row.getByRole("status")).toHaveText("2016 年可能有截断");
    await expect(page.locator("#tag-results strong")).toHaveText(["ABC-101", "ABC-102", "ABC-103"]);
    await expect(page.locator("#tag-results .meta")).toHaveText(["2016-08-25", "2016-08-25", "2014-08-25"]);
    expect(requests).toEqual(["2016&page=60", "2016&page=60", "2015", "2014"].map(value => base + "&c11=" + value));
    await expect(page.locator(".pagination-next")).toBeHidden();
    if (info.project.name === "mobile-small") {
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await expect.poll(() => new URL(page.url()).searchParams.get("c11")).toBe("2014");
        await expect(row.getByRole("status")).toHaveText("2014 年 · 2016 年可能有截断");
        expect(new URL(page.url()).searchParams.get("jhs_year")).toBe("2014-2016");
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page).toHaveURL(base + "&c11=2016&jhs_year=2014-2016");
    await page.screenshot({ path: info.outputPath("tag-years.png") });
    await row.getByText("清除").click();
    await expect(page).toHaveURL(base);
});

test("JavDB applies native year choices, resumes the bookmarked page and respects the waterfall switch", async ({ context, page }, info) => {
    test.skip(info.project.name !== "desktop-wide");
    await fulfillHostFixtures(context);
    const base = "https://javdb.com/tags?c7=390";
    const requests = [];
    await context.route(base + "**", route => {
        if (!route.request().isNavigationRequest()) requests.push(route.request().url());
        const body = tagPage(["ABC-001"], 61, 2013).replace('<nav class="main-tabs"></nav>',
            '<div id="tags"><a href="?c11=2010">2010</a><a href="?c11=2016">2016</a></div>');
        return route.fulfill({ contentType: "text/html; charset=utf-8", body });
    });
    await page.goto(base);
    await injectUserscriptRuntime(page, { settingOverrides: { autoPage: "no" } });
    const row = page.locator(".jhs-tag-years");
    await expect(row).toHaveCount(0);
    await page.evaluate(() => window.settingsService.set("autoPage", "yes"));
    await row.getByLabel("起始年份").selectOption("2010");
    await row.getByLabel("结束年份").selectOption("2016");
    await row.getByText("应用").click();
    await expect(page).toHaveURL(base + "&c11=2016&jhs_year=2010-2016");

    const bookmark = base + "&c11=2013&jhs_year=2010-2016&page=60";
    await page.goto(bookmark);
    await page.locator("#tag-results").evaluate(list => { list.style.minHeight = "2000px"; });
    await injectUserscriptRuntime(page, { settingOverrides: { autoPage: "yes" } });
    await expect(row.getByRole("status")).toHaveText("2013 年");
    await expect(page).toHaveURL(bookmark);
    await expect(page.locator(".pagination-next")).toBeHidden();
    await page.evaluate(() => window.settingsService.set("autoPage", "no"));
    await expect(row).toHaveCount(0);
    await expect(page.locator(".pagination-next")).toBeVisible();
    expect(requests).toEqual([]);
});

test("JavDB all years includes next-year releases and continues before the oldest native tag", async ({ context, page }, info) => {
    test.skip(!["desktop-wide", "mobile-small"].includes(info.project.name));
    await fulfillHostFixtures(context);
    const base = "https://javdb.com/tags?c7=390&c9=gt-120";
    const current = new Date().getFullYear();
    const requests = [];
    await context.route(base + "**", route => {
        const request = route.request();
        const year = Number(new URL(request.url()).searchParams.get("c11"));
        if (!request.isNavigationRequest()) requests.push(request.url());
        const hasItems = [0, current + 1, current, 2000, 1996].includes(year);
        const body = hasItems ? tagPage(["ABC-" + (year || current)], null, year || current)
            : tagPage([]).replace('<div id="tag-results" class="movie-list"></div>', '<div class="empty-message">暂无内容</div>');
        const tags = `<div id="tags"><div class="tag-category"><div class="tag_labels">
            <a class="tag" href="?c11=${current}">${current}</a><a class="tag" href="?c11=2001">2001</a>
        </div></div></div>`;
        return route.fulfill({ contentType: "text/html; charset=utf-8", body: body.replace('<nav class="main-tabs"></nav>', tags) });
    });
    const inject = () => injectUserscriptRuntime(page, { hostStyles: true, settingOverrides: { autoPage: "yes", defaultQuickFilterTab: "all" } });
    await page.goto(base);
    await inject();
    const row = page.locator(".jhs-tag-years");
    await row.getByText("应用").click();
    await expect(page).toHaveURL(base + "&c11=" + (current + 1) + "&jhs_year=all");
    await inject();
    await expect(row.getByLabel("起始年份")).toHaveValue("0");
    await expect(row.getByLabel("结束年份")).toHaveValue("0");
    await expect(page.locator("#tag-results .meta")).toHaveText([`${current + 1}-08-25`, `${current}-08-25`]);
    expect(requests[0]).toBe(base + "&c11=" + current);
    await page.screenshot({ path: info.outputPath("all-years.png") });

    await page.goto(base + "&c11=2001&jhs_year=all");
    requests.length = 0;
    await inject();
    await expect(page.locator(".movie-list .meta")).toHaveText("2000-08-25");
    await expect(page.locator(".empty-message")).toHaveCount(0);
    const more = page.getByRole("button", { name: "继续加载", exact: true });
    await expect(more).toBeVisible();
    expect(requests).toEqual([2000, 1999, 1998, 1997].map(year => base + "&c11=" + year));
    await more.click();
    await expect(page.locator(".movie-list .meta")).toHaveText(["2000-08-25", "1996-08-25"]);
    await row.getByText("清除").click();
    await expect(page).toHaveURL(base);
});

test("JavDB restores a range-only bookmark and starts on an empty latest year", async ({ context, page }, info) => {
    test.skip(info.project.name !== "desktop-wide");
    await fulfillHostFixtures(context);
    const base = "https://javdb.com/tags?c7=390";
    await context.route(base + "**", route => {
        const year = new URL(route.request().url()).searchParams.get("c11");
        const body = year === "2016" ? tagPage([]).replace('<div id="tag-results" class="movie-list"></div>',
            '<div class="notification">暫無公告</div><div class="no-results">沒有找到影片</div>') : tagPage(["ABC-201"], null, 2015);
        return route.fulfill({ contentType: "text/html; charset=utf-8", body });
    });
    await page.goto(base + "&jhs_year=2015-2016");
    const inject = () => injectUserscriptRuntime(page, { settingOverrides: { autoPage: "yes", defaultQuickFilterTab: "all" } });
    await injectUserscriptRuntime(page, { expectRedirect: true });
    await expect(page).toHaveURL(base + "&c11=2016&jhs_year=2015-2016");
    await inject();
    await expect(page.locator(".movie-list strong")).toHaveText("ABC-201");
    await expect(page.locator(".no-results")).toHaveCount(0);
    await expect(page.locator(".notification")).toHaveText("暫無公告");
});
