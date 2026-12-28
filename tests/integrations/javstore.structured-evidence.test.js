// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import jquery from "jquery";
import { expect, it, vi } from "vitest";
import { inspectJavStorePreviews, inspectJavStoreSearch, parseJavStoreSearch, parseJavStorePreview } from "../../src/integrations/javstore/parser.js";
import { createJavStoreAdapter } from "../../src/integrations/javstore/manifest.js";

const fixture = name => readFileSync(join(import.meta.dirname, "../fixtures/integrations/javstore", name), "utf8");
const msfh = fixture("msfh-search.html");
const tenn = fixture("tenn-search.html");
const gana = fixture("gana-search.html");
const ganaDetail = fixture("gana-detail.html");
const urls = (html, code) => parseJavStoreSearch(html, code);
const msfhImage = "https://img.javstore.net/images/2025/12/04/MOSAIC-ARCHIVE-msfh-021_s.jpg";
const tennImage = "https://img2.javstore.net/images/2026/09/12/TENN-052.1080p_s.jpg";
const ganaArticle = new URL("/599547-200GANA-3471-サンプル-460-pn.html", "https://javstore.net").href;
const ganaImage = "https://img2.javstore.net/images/2026/11/24/200GANA-3471_s.jpg";

it.each(["MSFH-021", "TENN-052"])("recognizes all actual search cards for %s in every supported document form", code => {
    const html = code === "MSFH-021" ? msfh : tenn;
    const expected = code === "MSFH-021" ? 4 : 2;
    for (const page of [html, new DOMParser().parseFromString(html, "text/html"), jquery(html)]) {
        expect(urls(page, code)).toHaveLength(expected);
    }
});

it.each(["Case01", "Case 01", "Ｃａｓｅ０１", "Case　01", "Part02", "Volume03", "Chapter04", "Disc05", "CD06", "Episode07", "Season08"])("reads chapter marker %s as prose after the primary identity", label => {
    expect(urls(msfh.replaceAll("Case01", label), "MSFH-021")).toHaveLength(4);
});

it.each(["CASE-01", "PART-02", "MSFH-022", "TENN-052"])("preserves explicit secondary code conflict %s", other => {
    expect(urls(msfh.replaceAll("Case01", other), "MSFH-021")).toEqual([]);
});

it("keeps a chapter-like primary identifier as a real movie code", () => {
    expect(urls('<a href="/CASE01-pn.html">CASE01 Fixture</a>', "CASE-01")).toEqual(["https://javstore.net/CASE01-pn.html"]);
    expect(urls('<a href="/MSFH021-pn.html">CASE01 Fixture</a>', "MSFH-021")).toEqual([]);
});

it.each([
    ["digital/video", "h_491tenn00052"], ["mono/movie/adult", "h_491tenn052"],
    ["digital/video", "1tenn00052"], ["mono/movie/adult", "118tenn00052"],
    ["digital/video", "tenn00052"], ["mono/movie/adult", "tenn052"],
])("normalizes CID aliases only in the complete DMM %s/%s cover structure", (directory, cid) => {
    const html = `<a href="/TENN052-pn.html"><h3>TENN-052 Fixture</h3><img src="https://pics.dmm.co.jp/${directory}/${cid}/${cid}pl.jpg"></a>`;
    expect(urls(html, "TENN-052")).toHaveLength(1);
    expect(urls(html.replaceAll(cid, cid.replace(/52$/, "53")), "TENN-052")).toEqual([]);
});

it.each([
    "https://pics.dmm.co.jp/mono/movie/adult/h_491tenn053/h_491tenn053pl.jpg",
    "https://pics.dmm.co.jp/digital/video/h_491tenn00052/h_491tenn00053pl.jpg",
    "https://pics.dmm.co.jp.evil.example/digital/video/h_491tenn00052/h_491tenn00052pl.jpg",
    "https://user@pics.dmm.co.jp/digital/video/h_491tenn00052/h_491tenn00052pl.jpg",
])("retains conflicting cover evidence for %s", cover => {
    const card = `<a href="/TENN052-pn.html"><h3>TENN-052 Fixture</h3><img src="${cover}"></a>`;
    expect(urls(card, "TENN-052")).toEqual([]);
});

it.each([["MSFH-021", msfh, 3, msfhImage, "msfh"], ["TENN-052", tenn, 1, tennImage, "tenn"]])("resolves %s through the actual ordered detail chain", async (code, html, detailCount, image, prefix) => {
    const candidates = urls(html, code);
    const request = vi.fn(async options => ({ data: options.url.includes("/search?") ? html : fixture(`${prefix}-detail-${candidates.indexOf(options.url) + 1}.html`), finalUrl: options.url }));
    await expect(createJavStoreAdapter({ request }).getImages({ carNum: code })).resolves.toEqual([{ url: image, providerId: "javstore" }]);
    expect(request.mock.calls.map(([options]) => options.url)).toEqual([`https://javstore.net/search?q=${code}`, ...candidates.slice(0, detailCount)]);
});

it.each(["GANA-3471", "200GANA-3471"])("resolves the MGS cover and JavStore article for %s", async carNum => {
    const request = vi.fn(async options => ({
        data: options.url === ganaArticle ? ganaDetail : gana,
        finalUrl: options.url,
    }));
    await expect(createJavStoreAdapter({ request }).getImages({ carNum })).resolves.toEqual([{ url: ganaImage, providerId: "javstore" }]);
    expect(request.mock.calls.map(([options]) => options.url)).toEqual([`https://javstore.net/search?q=${carNum}`, ganaArticle]);
});

it.each([
    ["adjacent cover code", gana.replace("/3471/pake-03_sp-200gana-3471.jpg", "/3472/pake-03_sp-200gana-3472.jpg")],
    ["mismatched cover directory and filename", gana.replace("/3471/pake-03_sp-", "/3472/pake-03_sp-")],
    ["lookalike cover host", gana.replace("image.mgstage.com", "image.mgstage.com.example.test")],
    ["different numeric prefix", gana.replaceAll("200GANA", "201GANA").replaceAll("200gana", "201gana")],
])("rejects GANA cards with %s", (_case, html) => {
    expect(urls(html, "GANA-3471")).toEqual([]);
});

it("rejects a different GANA code in the explicit preview link", () => {
    expect(parseJavStorePreview(ganaDetail.replace("200GANA-3471_s.jpg", "200GANA-3472_s.jpg"), ganaArticle, "GANA-3471")).toBeNull();
});

it("ranks complete code evidence over an original title match and drops adjacent codes", () => {
    const search = fixture("first-open-search.html");
    const { candidates } = inspectJavStoreSearch(search, "ABC-170", undefined, { title: "探索用プレビュー" });
    expect(candidates.map(({ articleCode, rank }) => ({ articleCode, rank }))).toEqual([
        { articleCode: "ABC170", rank: 4 }, { articleCode: "XYZ987", rank: 1 },
    ]);
    expect(parseJavStoreSearch(search, "ABC-170")).toEqual([]);
    const article = candidates[1];
    expect(inspectJavStorePreviews(fixture("first-open-detail.html"), article.url, "ABC-170", article).previews).toEqual([
        { url: "https://img.javstore.net/XYZ-987_s.jpg", match: "candidate", rank: 1 },
    ]);
});

it("accepts an unfamiliar maker prefix as a candidate and rejects the neighboring full identifier", () => {
    const search = '<a href="/300GANA-3471-pn.html"><h3>300GANA-3471 Fixture</h3></a><a href="/300GANA-3472-pn.html"><h3>300GANA-3472 Fixture</h3></a><a href="/200GANA-3471-pn.html"><h3>200GANA-3471 Fixture</h3></a>';
    const { candidates } = inspectJavStoreSearch(search, "GANA-3471", undefined, {});
    expect(candidates.map(candidate => candidate.articleCode)).toEqual(["GANA3471", "300GANA3471"]);
    const detail = '<main><article><h1>300GANA-3471 Fixture</h1><a href="/300GANA-3471_s.jpg">CLICK HERE!</a></article></main>';
    expect(inspectJavStorePreviews(detail, candidates[1].url, "GANA-3471", candidates[1]).previews[0].match).toBe("candidate");
});

it("handles the known GANA alias as confirmed in the first-open pipeline", async () => {
    const request = vi.fn(async options => ({
        data: options.url === ganaArticle ? ganaDetail : gana,
        finalUrl: options.url,
    }));
    const adapter = createJavStoreAdapter({ request });
    const choices = adapter.getImageBatches({ carNum: "GANA-3471" }, { preview: { visitedArticles: new Set() } });
    expect((await choices.next()).value).toEqual([{ url: ganaImage, providerId: "javstore", match: "confirmed" }]);
    await choices.return();
});

it("finds the confirmed MIDV-233 preview after five photo-only articles without a title search", async () => {
    const search = fixture("midv-search.html"), detail = fixture("midv-detail.html");
    const request = vi.fn(async ({ url }) => ({ finalUrl: url, data: url.includes("/search?") ? search
        : url.includes("/447638-") ? detail : "<main><article><h1>MIDV-233 Fixture</h1><img src='/cover.jpg'></article></main>" }));
    const preview = { visitedArticles: new Set() };
    const batches = createJavStoreAdapter({ request }).getImageBatches({ carNum: "MIDV-233" }, { preview });
    expect((await batches.next()).value).toEqual([{
        providerId: "javstore", match: "confirmed", url: "https://img.javstore.net/images/2025/01/08/ARCHIVE-MOSAIC-midv-233_s.jpg",
    }]);
    await batches.return();
    expect(request.mock.calls.map(([options]) => new URL(options.url).pathname.split("-")[0])).toEqual([
        "/search", "/275494", "/276042", "/276442", "/277389", "/282577", "/447638",
    ]);
});

it("rejects a wrong image on the sixth article and keeps checking the remaining exact matches", async () => {
    const search = fixture("midv-search.html"), detail = fixture("midv-detail.html");
    const request = vi.fn(async ({ url }) => {
        if (url.includes("/search?")) return { data: search };
        if (url.includes("/447638-")) return { data: detail.replace("midv-233_s.jpg", "midv-234_s.jpg") };
        if (url.includes("/275530-")) return { data: detail };
        return { data: "<main><article></article></main>" };
    });
    const preview = { visitedArticles: new Set() };
    const batches = createJavStoreAdapter({ request }).getImageBatches({ carNum: "MIDV-233" }, { preview });
    expect((await batches.next()).value[0]).toMatchObject({ match: "confirmed", url: expect.stringContaining("midv-233_s.jpg") });
    await batches.return();
    expect(preview.visitedArticles.size).toBe(7);
    expect(request.mock.calls.at(-1)[0].url).toContain("/275530-");
});

it("limits title-only matches to five distinct detail pages per pass and skips visited URLs", async () => {
    const title = "探索用プレビュー";
    const articles = Array.from({ length: 6 }, (_, index) => `<a href="/${700 + index}-XYZ-987-pn.html"><h3>XYZ-987 ${title}</h3></a>`);
    articles.splice(1, 0, articles[0].replace('.html"', '.html?from=search#card"'));
    const search = `<main><div class="grid">${articles.join("")}</div></main>`;
    const request = vi.fn(async options => ({ data: options.url.includes("/search?") ? search : "<main><article></article></main>", finalUrl: options.url }));
    const { getImageBatches } = createJavStoreAdapter({ request });
    const preview = { visitedArticles: new Set() };
    const movie = { carNum: "ABC-170", title };
    for await (const images of getImageBatches(movie, { preview })) expect(images).toHaveLength(0);
    expect(preview.visitedArticles.size).toBe(5);
    for await (const images of getImageBatches(movie, { preview: { ...preview, titleQuery: true } })) expect(images).toHaveLength(0);
    expect(preview.visitedArticles.size).toBe(6);
    expect(request.mock.calls.map(([options]) => new URL(options.url).searchParams.get("q")).filter(Boolean)).toEqual(["ABC-170", title]);
    const details = request.mock.calls.map(([options]) => new URL(options.url).pathname).filter(path => path.endsWith("-pn.html"));
    expect(details).toHaveLength(6);
    expect(new Set(details).size).toBe(6);
});

it.each(["<h1>MSFH-021 Fixture</h1>", ""])("verifies opaque covers with article or image identity before accepting a preview %s", async title => {
    const html = '<a href="/MSFH021-pn.html"><h3>MSFH-021 Fixture</h3><img src="/opaque-cover.jpg"></a>';
    expect(inspectJavStoreSearch(html, "MSFH-021").candidates[0].requiresDetailIdentity).toBe(true);
    const request = vi.fn(async options => ({ data: options.url.includes("/search?") ? html : `<main><article>${title}<a href="/images/${title ? "opaque" : "MSFH-021"}_s.jpg">CLICK HERE!</a></article></main>`, finalUrl: options.url }));
    expect((await createJavStoreAdapter({ request }).getImages({ carNum: "MSFH-021" }))[0].url).toContain("_s.jpg");
});

it("reports unverified opaque previews instead of accepting them", async () => {
    const html = '<a href="/MSFH021-pn.html"><h3>MSFH-021 Fixture</h3><img src="/opaque-cover.jpg"></a>';
    const request = vi.fn(async options => ({ data: options.url.includes("/search?") ? html : '<main><article><a href="/opaque.jpg">CLICK HERE!</a></article></main>', finalUrl: options.url }));
    await expect(createJavStoreAdapter({ request }).getImages({ carNum: "MSFH-021" })).rejects.toMatchObject({ code: "INVALID_RESPONSE", source: "javstore", details: { stage: "detail", reason: "identity", candidateCount: 1 } });
});

it("keeps opaque-cover search candidates whose title matches even when the article path omits the carNum, then confirms on detail", async () => {
    const html = '<a href="/12345-pn.html"><h3>MSFH-021 Fixture</h3><img src="/opaque-cover.jpg"></a>';
    expect(inspectJavStoreSearch(html, "MSFH-021")).toMatchObject({
        candidateCount: 1,
        unrecognizedCount: 0,
        candidates: [{ url: "https://javstore.net/12345-pn.html", requiresDetailIdentity: true }],
    });
    const request = vi.fn(async options => ({
        data: options.url.includes("/search?")
            ? html
            : '<main><article><h1>MSFH-021 Fixture</h1><a href="/images/opaque_s.jpg">CLICK HERE!</a></article></main>',
        finalUrl: options.url,
    }));
    await expect(createJavStoreAdapter({ request }).getImages({ carNum: "MSFH-021" })).resolves.toEqual([
        { url: "https://javstore.net/images/opaque_s.jpg", providerId: "javstore" },
    ]);
    expect(request.mock.calls.map(([options]) => options.url)).toEqual([
        "https://javstore.net/search?q=MSFH-021",
        "https://javstore.net/12345-pn.html",
    ]);

    const unverified = createJavStoreAdapter({
        request: async options => ({
            data: options.url.includes("/search?") ? html : '<main><article><a href="/images/opaque.jpg">CLICK HERE!</a></article></main>',
            finalUrl: options.url,
        }),
    });
    await expect(unverified.getImages({ carNum: "MSFH-021" })).rejects.toMatchObject({
        code: "INVALID_RESPONSE", source: "javstore", details: { stage: "detail", reason: "identity", candidateCount: 1 },
    });
});

it("confines explicit links to the article and rejects contradictory detail titles", () => {
    const detail = '<main><article><h1>MSFH-021 Fixture Case01:CA</h1><a href="/MSFH-021_s.jpg">CLICK HERE!</a></article><aside><a href="/wrong.jpg">CLICK HERE!</a></aside></main>';
    expect(parseJavStorePreview(detail, "https://javstore.net/MSFH021-pn.html", "MSFH-021")).toBe("https://javstore.net/MSFH-021_s.jpg");
    expect(parseJavStorePreview(detail.replace("<h1>MSFH-021", "<h1>MSFH-022"), "https://javstore.net/MSFH021-pn.html", "MSFH-021")).toBeNull();
});

it.each([
    ['<main><h1>Search: MSFH-021</h1><div>Changed layout</div></main>', "structure"],
    ['<main><a href="/MSFH021-pn.html"><h3>MSFH-022</h3></a></main>', "identity"],
    ['<main><a href="/new-route"><h3>MSFH-021</h3></a></main>', "structure"],
])("reports bounded search diagnostics for %s", async (html, reason) => {
    const request = vi.fn(async options => ({ data: html, finalUrl: options.url }));
    await expect(createJavStoreAdapter({ request }).getImages({ carNum: "MSFH-021" })).rejects.toMatchObject({ code: "INVALID_RESPONSE", details: { stage: "search", reason } });
    expect(request).toHaveBeenCalledOnce();
});

it("treats explicit empty searches and ordinary-photo-only details as empty results", async () => {
    const empty = '<main><h1>Search: MSFH-021</h1><p>No results found</p></main>';
    await expect(createJavStoreAdapter({ request: async () => ({ data: empty }) }).getImages({ carNum: "MSFH-021" })).resolves.toEqual([]);
    const request = vi.fn(async options => ({ data: options.url.includes("/search?") ? '<a href="/MSFH021-pn.html">MSFH-021</a>' : fixture("msfh-detail-1.html"), finalUrl: options.url }));
    await expect(createJavStoreAdapter({ request }).getImages({ carNum: "MSFH-021" })).resolves.toEqual([]);
});

it("returns empty for valid photo-only candidates even when other search cards conflict", async () => {
    const html = '<a href="/MSFH021-pn.html">MSFH-021</a><a href="/MSFH022-pn.html">MSFH-021</a>';
    const request = vi.fn(async options => ({ data: options.url.includes("/search?") ? html : fixture("msfh-detail-1.html"), finalUrl: options.url }));
    await expect(createJavStoreAdapter({ request }).getImages({ carNum: "MSFH-021" })).resolves.toEqual([]);
});

it("reports a detail layout change and keeps trying later candidates", async () => {
    const html = '<a href="/first-pn.html">MSFH-021</a><a href="/second-pn.html">MSFH-021</a>';
    const changed = '<main><h1>MSFH-021 Fixture</h1><div>Unsupported detail layout</div></main>';
    const request = vi.fn(async options => ({ data: options.url.includes("/search?") ? html : options.url.includes("first") ? changed : fixture("msfh-detail-3.html"), finalUrl: options.url }));
    await expect(createJavStoreAdapter({ request }).getImages({ carNum: "MSFH-021" })).resolves.toEqual([{ url: msfhImage, providerId: "javstore" }]);
    const failed = createJavStoreAdapter({ request: async options => ({ data: options.url.includes("/search?") ? html : changed, finalUrl: options.url }) });
    await expect(failed.getImages({ carNum: "MSFH-021" })).rejects.toMatchObject({ details: { stage: "detail", reason: "structure", unrecognizedCount: 2 } });
});

it.each([true, false])("resolves the JUY-738 ImageTwist viewer to the matching full image (preview=%s)", async (preview) => {
    const search = '<main><div class="grid"><a href="/574601-[Reducing-Mosaic]-JUY-738-example-pn.html"><img src="https://pics.dmm.co.jp/mono/movie/adult/juy738/juy738pl.jpg"><h3>[Reducing Mosaic] JUY-738 示例</h3></a></div></main>';
    const request = vi.fn().mockResolvedValueOnce({ data: search })
        .mockResolvedValueOnce({ data: fixture("juy-detail.html") })
        .mockResolvedValueOnce({ data: fixture("juy-imagetwist.html") });
    const adapter = createJavStoreAdapter({ request });
    const movie = { carNum: "JUY-738" };
    const images = preview ? (await adapter.getImageBatches(movie, { preview: { visitedArticles: new Set() } }).next()).value : await adapter.getImages(movie);
    expect(images).toEqual([{ providerId: "javstore", ...(preview && { match: "confirmed" }),
        url: "https://img119.imagetwist.com/i/77838/i4mdj5lrvazr.jpg/Mosaic_reduce_JUY-738.jpg" }]);
    const viewer = request.mock.calls[2][0];
    expect(viewer.url).toBe("https://imagetwist.com/i4mdj5lrvazr/Mosaic_reduce_JUY-738.jpg");
    expect(viewer.requestOptions.anonymous).toBe(true);
    expect(viewer.cacheAccept({ data: fixture("juy-imagetwist.html").replaceAll("img119.imagetwist.com", "img119.imagetwist.com.invalid") })).toBe(false);
    expect(viewer.cacheAccept({ data: fixture("juy-imagetwist.html").replaceAll("i4mdj5lrvazr", "aaaaaaaaaaaa") })).toBe(false);
});
