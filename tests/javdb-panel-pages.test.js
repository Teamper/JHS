// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import jquery from "jquery";
import { JhsError } from "../src/core/jhs-error.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { createJavDbAppCatalog } from "../src/integrations/javdb-app/catalog.js";
import { ReviewPanel } from "../src/ui/detail/review-panel.js";
import { RelatedPanel } from "../src/ui/detail/related-panel.js";

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

function harness(list, related = false) {
    const panelScope = new LifecycleScope("panel");
    const options = {
        settings: { snapshot: () => ({ enableLoadReview: "yes", reviewCount: 10, enableLoadRelated: "yes" }) },
        jquery, scope: async () => panelScope, logger: { error: vi.fn() },
        review: { list }, related: { list }, keywordRules: { getReviewKeywords: async () => [] },
    };
    const target = jquery("<div>").appendTo(document.body);
    const panel = related ? new RelatedPanel(options) : new ReviewPanel(options);
    const show = () => related ? panel.show(target, "M") : panel.show("M", target);
    return { panel, target, show, panelScope };
}

it("continues through null review pages, bounds requests and keeps a manual continuation", async () => {
    const request = vi.fn(async (_, { page }) => ({
        reviews: page <= 3 ? Array(10).fill(null) : [{ id: "ok", content: "visible" }],
        has_next: page <= 3,
    }));
    const catalog = createJavDbAppCatalog({ request });
    const { show, target, panelScope } = harness((_, options) => catalog.listReviews("M", options));
    await show();
    expect(request).toHaveBeenCalledTimes(3);
    expect(target.text()).not.toContain("暂无评论");
    target.find(".jhs-review-load-more").trigger("click");
    await vi.waitFor(() => expect(target.find(".jhs-review-content").text()).toBe("visible"));
    expect(request.mock.calls.map(([, q]) => q.page)).toEqual([1, 2, 3, 4]);
    panelScope.dispose();
});

it("removes a page if filtering fails after insertion, then retries it without duplicates", async () => {
    const list = vi.fn(async (_, { page }) => Object.assign([{ id: String(page), content: "row" + page }], { hasNext: page === 1 }));
    const { show, panel, target, panelScope } = harness(list);
    await show();
    vi.spyOn(panel, "filterReviews").mockImplementationOnce(() => { throw new Error("filter interrupted"); });
    target.find(".jhs-review-load-more").trigger("click");
    await vi.waitFor(() => expect(target.text()).toContain("重试"));
    expect(target.find(".jhs-review-content").text()).toBe("row1");
    target.find(".jhs-review-footer button").trigger("click");
    await vi.waitFor(() => expect(target.find(".jhs-review-content").text()).toBe("row1row2"));
    expect(list.mock.calls.map(([, o]) => o.page)).toEqual([1, 2, 2]);
    panelScope.dispose();
});

it.each([true, false])("commits IDs, numbers and page only on successful render (related=%s)", async related => {
    const list = vi.fn(async (_, { page }) => {
        const ids = page === 1 ? ["a"] : ["a", "b", "c", "d", "d"];
        return Object.assign(ids.map(id => ({
            id, name: id, content: id, createdAt: { a: null, b: 1750000000, c: "1750000000000", d: "invalid" }[id],
        })), { hasNext: page === 1, source: "app" });
    });
    const { show, target, panelScope } = harness(list, related);
    await show();
    const prefix = related ? ".jhs-related" : ".jhs-review";
    const rows = () => target.find(prefix + (related ? "-title" : "-content")).toArray().map(el => el.textContent);
    const append = DocumentFragment.prototype.append;
    let count = 0;
    const fault = vi.spyOn(DocumentFragment.prototype, "append").mockImplementation(function (...nodes) {
        if (++count === 2) throw new Error("render interrupted");
        return append.apply(this, nodes);
    });
    target.find(prefix + "-load-more").trigger("click");
    await vi.waitFor(() => expect(target.text()).toContain("重试"));
    fault.mockRestore();
    expect(rows()).toEqual(["a"]);
    target.find(prefix + "-footer button").trigger("click");
    await vi.waitFor(() => expect(rows()).toEqual(["a", "b", "c", "d"]));
    expect(list.mock.calls.map(([, o]) => o.page)).toEqual([1, 2, 2]);
    expect(target.find(related ? ".jhs-related-index" : ".jhs-review-floor").toArray()
        .map(el => el.textContent.replace("楼", ""))).toEqual(["#1", "#2", "#3", "#4"]);
    const dates = target.find("time");
    expect(dates).toHaveLength(2);
    expect(dates.eq(0).text()).toContain("2025-");
    expect(dates.eq(1).text()).toBe(dates.eq(0).text());
    panelScope.dispose();
});

it("displays specific App/network failure messages in RelatedPanel instead of hiding them", async () => {
    const list = vi.fn()
        .mockRejectedValueOnce(new JhsError("TIMEOUT", "JavDB App 请求超时"))
        .mockRejectedValueOnce(new JhsError("AUTH_REQUIRED", "JavDB App 请求失败；回退网页失败：JavDB 要求会员权限才能查看相关清单"));
    const { show, target, panelScope } = harness(list, true);
    await show();
    expect(target.text()).toContain("请求超时，请重试");
    target.find(".jhs-related-container button:contains('重试')").trigger("click");
    await vi.waitFor(() => expect(target.text()).toContain("JavDB App 请求失败；回退网页失败：JavDB 要求会员权限才能查看相关清单"));
    panelScope.dispose();
});
