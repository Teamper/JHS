// @ts-check
import { defineMovieDetail } from "../../contracts/models.js";

/** @param {string | Document} html @param {string} baseUrl */
export function parseFc2ContentImages(html, baseUrl) {
    const document = typeof html === "string" ? new DOMParser().parseFromString(html, "text/html") : html, images = new Set();
    for (const image of document.querySelectorAll(".items_article_SampleImagesArea img[src]")) {
        const url = new URL(image.getAttribute("src") || "", baseUrl);
        if (url.protocol === "https:") images.add(url.href);
    }
    return Object.freeze([...images].map((url) => Object.freeze({ url, providerId: "fc2content" })));
}

/** @param {string} html @param {string} url @param {string} [expectedId] */
export function parseFc2ContentDetail(html, url, expectedId) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const id = new URL(url).pathname.match(/^\/article\/(\d+)\/?$/)?.[1];
    const heading = doc.querySelector(".items_article_headerInfo h3");
    heading?.querySelectorAll("span[style]").forEach(span => {
        if (/zoom\s*:\s*0\.01|display\s*:\s*none/i.test(span.getAttribute("style") || "")) span.remove();
    });
    const raw = doc.querySelector('meta[property="og:title"]')?.getAttribute("content")?.trim() || heading?.textContent?.trim() || doc.title.trim();
    const prefix = /^FC2-(?:PPV-)?(\d+)\s*[:：-]?\s*/i;
    const title = raw.replace(prefix, "").replace(/\s*[|｜]\s*FC2コンテンツマーケット.*$/, "").trim();
    const code = raw.match(prefix)?.[1] || doc.title.match(prefix)?.[1];
    if (!id || (expectedId && id !== expectedId) || (code && id !== code) || !title || (!heading && !code)) {
        throw new TypeError("FC2 content detail is malformed");
    }
    const date = doc.body.textContent?.match(/販売日\s*[:：]\s*(\d{4}\/\d{2}\/\d{2})/)?.[1].replaceAll("/", "-");
    const cover = doc.querySelector('meta[property="og:image"]')?.getAttribute("content") || doc.querySelector(".items_article_MainitemThumb img")?.getAttribute("src");
    return defineMovieDetail({
        carNum: 'FC2-' + id, title, providerId: "fc2content", url,
        releaseDate: date && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date) ? date : null,
        coverUrl: cover && URL.canParse(cover, url) && new URL(cover, url).protocol === "https:" ? new URL(cover, url).href : null,
        studio: doc.querySelector('.items_article_headerInfo a[href*="/users/"], .items_article_seller a')?.textContent?.trim(),
        stills: parseFc2ContentImages(doc, url).map(image => ({ url: image.url, thumbnail: null })),
    });
}
