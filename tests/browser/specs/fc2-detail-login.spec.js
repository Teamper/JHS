import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";
import { injectRealLayer } from "../harness/real-layer.js";

const ownedUrl = "https://javdb.com/users/collection_codes?movieId=fixture-id&carNum=FC2-4995326&url=https%3A%2F%2Fjavdb.com%2Fv%2Ffixture-id&source=fc2";

for (const [entry, screenshotUnavailable] of [["owned", false], ["card", false], ["owned", true]]) {
    test("FC2 " + entry + " detail keeps card metadata and reloads after login"
        + (screenshotUnavailable ? " when the screenshot source fails" : ""), async ({ page, context }, info) => {
        const search = await readFile(new URL("../../fixtures/integrations/javstore/search-fc2-4995326.html", import.meta.url), "utf8");
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await fulfillHostFixtures(context);
        let loggedIn = false;
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        const detail = (await readFile(new URL("../../fixtures/integrations/javdb/fc2-detail.html", import.meta.url), "utf8"))
            .replace("FC2 网页详情", "FC2 Fixture title") + '<img class="video-cover" src="https://images.example.test/cover.svg">';
        await context.route("https://javdb.com/v/fixture-id", async route => {
            if (!loggedIn && entry === "card") await pending;
            await route.fulfill({ contentType: "text/html; charset=utf-8", body: loggedIn ? detail : '<form action="/login"></form>' });
        });
        await context.route("https://javdb.com/users/edit", route => route.fulfill({ contentType: "text/html", body: '<form action="/login"></form>' }));
        const image = route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#60758c"/><text x="30" y="210" fill="white" font-size="28">FC2 media fixture</text></svg>' });
        await context.route("https://images.example.test/**", image);
        await context.route("https://img2.javstore.net/**", image);
        const detailsUrl = new URL(ownedUrl);
        if (screenshotUnavailable) detailsUrl.searchParams.set("url", "https://fc2ppvdb.com/articles/4995326");
        await page.goto(entry === "card" ? "https://javdb.com/tags/fc2" : detailsUrl.href);
        await injectUserscriptRuntime(page, {
            hostStyles: true, realFeedback: true,
            settingOverrides: { themeMode: info.project.name === "mobile" ? "dark" : "light", needClosePage: "no", enableLoadReview: "no", enableLoadRelated: "no", enableLoadOtherSite: "no", enableLoadScreenShot: "yes", translateTitle: "no" },
            beforeUserscriptInjection: async host => {
                await injectRealLayer(host);
                await host.evaluate(({ search, entry, screenshotUnavailable }) => {
                    if (entry === "card") {
                        const card = document.querySelector(".movie-list .item");
                        card.querySelector("a").setAttribute("href", "/v/fixture-id");
                        card.querySelector("a").setAttribute("title", "Card title before opening");
                        card.querySelector(".video-title strong").textContent = "FC2-4995326";
                        card.querySelector("img").src = "https://images.example.test/card.svg";
                    }
                    window.fc2ScreenshotQueries = [];
                    const original = window.GM_xmlhttpRequest;
                    window.GM_xmlhttpRequest = options => {
                        const url = new URL(options.url);
                        let data, status = 200;
                        if (url.hostname === "javstore.net") {
                            if (url.pathname === "/search") window.fc2ScreenshotQueries.push(url.searchParams.get("q"));
                            if (screenshotUnavailable && url.pathname === "/search") status = 404;
                            data = url.pathname === "/search" ? (screenshotUnavailable ? "<main></main>" : search) : '<main><img src="https://img2.javstore.net/fc2ppv-4995326_s.jpg" alt="FC2PPV-4995326"></main>';
                        } else return original(options);
                        const deliver = () => options.onload({ status, response: data, responseText: typeof data === "string" ? data : JSON.stringify(data), finalUrl: url.href, responseHeaders: typeof data === "string" ? "content-type: text/html" : "content-type: application/json" });
                        queueMicrotask(deliver);
                        return { abort() {} };
                    };
                }, { search, entry, screenshotUnavailable });
            },
        });
        if (entry === "card") await page.locator('.movie-list a[data-jhs-fc2-primary="true"]').click();
        const summary = page.locator('[data-jhs-role="summary-content"]');
        const magnets = page.locator('[data-jhs-role="native-magnets"]');
        const original = page.getByRole("link", { name: "JavDB 原页面", exact: true });
        await expect(original).toBeVisible();
        await expect(original).toHaveAttribute("href", "https://javdb.com/v/fixture-id");
        await original.scrollIntoViewIfNeeded();
        if (entry === "card") {
            await expect(summary).toContainText("Card title before opening");
            await expect(summary).toContainText("加载中");
            release();
        }
        await expect(summary).toContainText("请先登录 JavDB 网页");
        await expect(magnets).toContainText("请先登录 JavDB 网页");
        await expect(page.getByRole("link", { name: "登录 JavDB 网页" })).toHaveAttribute("href", "https://javdb.com/login");
        if (entry === "card") {
            await expect(summary).toContainText("Card title before opening");
            await expect(page.locator('[data-jhs-role="main-preview"] img')).toHaveAttribute("src", "https://images.example.test/card.svg");
            expect(await page.locator('[data-jhs-role="main-preview"] img').evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
        }
        if (screenshotUnavailable) {
            await expect.poll(() => page.evaluate(() => window.fc2ScreenshotQueries.length)).toBeGreaterThan(0);
            await expect(page.locator('[data-jhs-role="screenshot"] img')).toHaveCount(0);
        } else {
            await expect(page.locator('[data-jhs-role="screenshot"] img')).toHaveAttribute("src", "https://img2.javstore.net/fc2ppv-4995326_s.jpg");
        }
        loggedIn = true;
        await summary.getByRole("button", { name: "重试" }).click();
        await magnets.getByRole("button", { name: "重试" }).click();
        await expect(summary).toContainText("FC2 Fixture title");
        await expect(magnets).toContainText("FC2 网页资源");
        await expect(page.locator('[data-jhs-role="gallery-grid"] img')).toHaveAttribute("src", "https://images.example.test/gallery.svg");
        await expect(page.locator('[data-jhs-role="main-preview"] img')).toHaveAttribute("src", "https://images.example.test/cover.svg");
        await expect(original).toHaveCount(1);
        const watched = page.locator(".jhs-fc2-workspace #hasWatchBtn");
        await watched.click();
        await expect(watched).toHaveAttribute("aria-pressed", "true");
        expect(await page.evaluate(() => window.fc2ScreenshotQueries)).toEqual(["FC2-PPV-4995326"]);
        await page.locator(".jhs-fc2-workspace").evaluate(root => { root.scrollTop = 0; });
        await page.screenshot({ path: info.outputPath("fc2-login-restored.png") });
        expect(errors).toEqual([]);
    });

}

test("FC2 web detail and magnets share the page and recover after web login", async ({ page, context }) => {
    await fulfillHostFixtures(context);
    const body = await readFile(new URL("../../fixtures/integrations/javdb/fc2-detail.html", import.meta.url), "utf8");
    await page.goto(ownedUrl);
    await injectUserscriptRuntime(page, {
        settingOverrides: { enableLoadReview: "no", enableLoadRelated: "no", enableLoadOtherSite: "no", enableLoadScreenShot: "no", translateTitle: "no" },
        beforeUserscriptInjection: async host => {
            await injectRealLayer(host);
            await host.evaluate(html => {
                const originalFetch = window.fetch.bind(window);
                window.fc2DetailRequests = 0;
                const redirected = (text, url) => {
                    const response = new Response(text, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
                    Object.defineProperty(response, "url", { value: url });
                    Object.defineProperty(response, "redirected", { value: true });
                    return response;
                };
                window.fetch = async (input, init) => {
                    const href = String(typeof input === "string" ? input : input?.url || "");
                    if (href === "https://javdb.com/v/fixture-id") {
                        // The independent want/watched form also reads this URL with Accept: text/html.
                        const headers = new Headers(init?.headers || (typeof input === "object" ? input?.headers : undefined));
                        const form = headers.get("accept") === "text/html";
                        if (!form) window.fc2DetailRequests += 1;
                        return form || window.fc2DetailRequests === 1
                            ? redirected("<main>Login</main>", "https://javdb.com/login")
                            : redirected(html, href);
                    }
                    return originalFetch(input, init);
                };
            }, body);
        },
    });
    const summary = page.locator('[data-jhs-role="summary-content"]');
    const magnets = page.locator('[data-jhs-role="native-magnets"]');
    await expect(summary).toContainText("请先登录 JavDB 网页");
    await expect(magnets).toContainText("请先登录 JavDB 网页");
    expect(await page.evaluate(() => window.fc2DetailRequests)).toBe(1);
    await summary.getByRole("button", { name: "重试" }).click();
    await expect(summary).toContainText("FC2 网页详情");
    await magnets.getByRole("button", { name: "重试" }).click();
    await expect(magnets.locator('a[href^="magnet:"]')).toHaveText("FC2 网页资源");
});

test("FC2 plans redirect falls through malformed FC2CMADB to official detail", async ({ page, context }) => {
    await fulfillHostFixtures(context);
    const market = (await readFile(new URL("../../fixtures/integrations/fc2content/detail.html", import.meta.url), "utf8")).replace("FC2-PPV-123", "FC2-PPV-4995326");
    await page.goto(ownedUrl);
    await injectUserscriptRuntime(page, {
        disabledPlugins: ["MagnetHubPlugin"],
        settingOverrides: { enableLoadReview: "no", enableLoadRelated: "no", enableLoadOtherSite: "no", enableLoadScreenShot: "no", translateTitle: "no" },
        beforeUserscriptInjection: async host => {
            await injectRealLayer(host);
            await host.evaluate(market => {
                const originalFetch = window.fetch.bind(window);
                window.fetch = async (input, init) => {
                    const href = String(typeof input === "string" ? input : input?.url || "");
                    if (href === "https://javdb.com/v/fixture-id") {
                        const response = new Response("<main>VIP</main>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
                        Object.defineProperty(response, "url", { value: "https://javdb.com/plans" });
                        Object.defineProperty(response, "redirected", { value: true });
                        return response;
                    }
                    return originalFetch(input, init);
                };
                const original = window.GM_xmlhttpRequest;
                window.publicRequests = [];
                window.GM_xmlhttpRequest = options => {
                    const url = new URL(options.url);
                    if (!["fc2cmadb.com", "adult.contents.fc2.com"].includes(url.hostname)) return original(options);
                    window.publicRequests.push(url.href);
                    const data = url.hostname === "fc2cmadb.com" ? "<main>Missing article</main>" : market;
                    queueMicrotask(() => options.onload({ status: 200, response: data, responseText: data, finalUrl: url.href, responseHeaders: "content-type: text/html" }));
                    return { abort() {} };
                };
            }, market);
        },
    });
    const summary = page.locator('[data-jhs-role="summary-content"]');
    await expect(summary).toContainText("Sample");
    await expect(summary).toContainText("卖家：Studio");
    await expect(page.locator('[data-jhs-role="native-magnets"]')).toContainText("会员权限");
    await expect(page.locator('[data-jhs-role="gallery-grid"] img')).toHaveAttribute("src", "https://images.example.test/sample.jpg");
    expect(await page.evaluate(() => window.publicRequests.slice(0, 2))).toEqual(["https://fc2cmadb.com/articles/4995326", "https://adult.contents.fc2.com/article/4995326/"]);
});
