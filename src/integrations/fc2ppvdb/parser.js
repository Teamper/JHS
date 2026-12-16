// @ts-check
import { defineMovieDetail } from "../../contracts/models.js";

/** @param {unknown} value */
function nameOf(value) { return typeof value === "string" ? value.trim() : ""; }

/** @param {string | Document} page */
function readProps(page) {
    const doc = typeof page === "string" ? new DOMParser().parseFromString(page, "text/html") : page;
    const data = doc.querySelector('script[data-page="app"]')?.textContent?.trim() ||
        doc.querySelector('[data-page]:not([data-page="app"])')?.getAttribute("data-page");
    if (!data) throw new TypeError("FC2CMADB page is malformed");
    let payload;
    try { payload = JSON.parse(data); }
    catch (cause) { throw new TypeError("FC2CMADB JSON is malformed", { cause }); }
    const props = payload?.props, status = Number(props?.status);
    if (payload?.component === "Error" || status >= 400 || props?.article?.not_found === true) {
        const code = status === 403 ? "AUTH_REQUIRED" : status === 404 || props?.article?.not_found ? "NOT_FOUND" : "INVALID_RESPONSE";
        throw Object.assign(new TypeError("FC2CMADB error page"), { code });
    }
    return { props, doc };
}

/** @param {string | Document} page @param {string} url @param {string} [expectedId] */
function readArticle(page, url, expectedId) {
    const location = new URL(url);
    const id = location.origin === "https://fc2cmadb.com" && location.pathname.match(/^\/articles\/(\d+)\/?$/)?.[1];
    const { props, doc } = readProps(page);
    const article = props?.article;
    if (!id || (expectedId && id !== expectedId) || !article ||
        String(article.video_id) !== id) throw new TypeError("FC2CMADB article is malformed");
    return { id, article, props, doc };
}

/** @param {string} value */
function minutes(value) {
    const parts = /^(?:(\d+):([0-5]\d)|(\d+)):([0-5]\d)$/.exec(value);
    if (!parts) return undefined;
    const total = Number(parts[1] || 0) * 60 + Number(parts[2] ?? parts[3]) + Math.ceil(Number(parts[4]) / 60);
    return Number.isSafeInteger(total) && total > 0 ? total : undefined;
}

/** @param {string | Document} page @param {string} url @param {string} [expectedId] */
export function parseFc2PpvDbDetail(page, url, expectedId) {
    const { id, article } = readArticle(page, url, expectedId);
    if (!nameOf(article.title)) throw new TypeError("FC2CMADB article title is malformed");
    const date = article.release_date, cover = article.image_url;
    return defineMovieDetail({
        carNum: 'FC2-' + id, title: article.title.trim(), providerId: "fc2ppvdb", url,
        releaseDate: /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date) ? date : null,
        durationMinutes: minutes(article.duration),
        coverUrl: URL.canParse(cover) && new URL(cover).protocol === "https:" ? new URL(cover).href : null,
        studio: nameOf(article.writer?.name),
        tags: (article.tags ?? []).map((/** @type {any} */ tag) => nameOf(tag.name)).filter(Boolean),
    });
}

/** @param {string | Document} page @param {string} url @param {string} [expectedId] */
export function parseFc2PpvDbPeople(page, url, expectedId) {
    const { article, props, doc } = readArticle(page, url, expectedId);
    /** @type {Map<string,string>} */
    const names = new Map();
    /** @param {any} item */
    function collect(item) {
        if (Array.isArray(item)) return item.forEach(collect);
        if (!item || typeof item !== "object") return;
        if (item.data) collect(item.data);
        if (item.actress) return collect(item.actress);
        const id = item.actress_id ?? item.actressId ?? item.id;
        if (!validId(id)) return;
        const key = String(id);
        names.set(key, nameOf(item.name) || names.get(key) || "演员 #" + key);
    }
    for (const source of [article, props]) {
        for (const key of ["actress", "actresses", "cast", "casts", "performer", "performers"]) collect(source[key]);
        collect({ id: source.actress_id ?? source.actressId });
    }
    if (!names.size) {
        const articleNode = doc.querySelector("main article, article");
        for (const link of articleNode?.querySelectorAll("a[href]") ?? []) {
            const href = link.getAttribute("href") || "";
            if (!URL.canParse(href, url)) continue;
            const target = new URL(href, url);
            const id = target.pathname.match(/^\/actresses\/([1-9]\d*)\/?$/)?.[1];
            if (target.origin === "https://fc2cmadb.com" && id) collect({ id, name: link.textContent });
        }
    }
    /** @type {{name:string,url:string|null}[]} */
    const actors = Array.from(names, ([id, name]) => ({ name, url: "https://fc2cmadb.com/actresses/" + id }));
    const model = nameOf(article.model_name);
    if (!actors.length && model) actors.push({ name: model, url: null });
    const name = nameOf(article.writer?.name), slug = nameOf(article.writer?.slug);
    const seller = name ? { name, url: /^[\w-]+$/.test(slug) ? 'https://fc2cmadb.com/writers/' + slug : null } : null;
    return Object.freeze({ actors: Object.freeze(actors), seller });
}

/** @param {unknown} id */
export function validId(id) {
    return (typeof id === "string" || typeof id === "number") && /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id));
}

/** @param {string | Document} page @param {string} url @param {string} actressId @param {number} current */
export function parseActressCatalog(page, url, actressId, current) {
    const { props } = readProps(page), pages = props?.articles, location = new URL(url);
    if (location.origin !== "https://fc2cmadb.com" || location.pathname.replace(/\/$/, "") !== "/actresses/" + actressId ||
        (props?.actress?.id != null && String(props.actress.id) !== actressId) ||
        !Array.isArray(pages?.data) || !validId(pages.last_page) || Number(pages.last_page) < current ||
        Number(pages.current_page ?? location.searchParams.get("page") ?? 1) !== current) {
        throw new TypeError("FC2CMADB catalog is malformed");
    }
    const items = pages.data.map((/** @type {any} */ item) => {
        if (!validId(item?.video_id)) throw new TypeError("FC2CMADB video identifier is malformed");
        return { providerId: "fc2ppvdb", carNum: "FC2-" + item.video_id, title: nameOf(item.title),
            url: "https://fc2cmadb.com/articles/" + item.video_id };
    });
    return { items, maxPage: Number(pages.last_page) };
}
