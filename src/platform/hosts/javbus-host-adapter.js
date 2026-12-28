// @ts-check
import { locateNativeDetailActions } from "../../core/native-detail-actions.js";
import { privacySelectors } from "../../contracts/privacy-targets.js";
import { findJavBusDetailRoot, readJavBusDetailImageSequence } from "../../core/javbus-detail-images.js";

import { cleanActressName, readCleanActorElementText } from "../../core/actress-measurements.js";
import { getMovieStateEligibility, normalizeMovieCarNum } from "../../core/movie-identity.js";

/** JavBus 带分页的列表路径前缀（除 /page/N 外的 /<prefix>/<id>/N 形式）。 */
const JAVBUS_LIST_PREFIXES = new Set([ "star", "genre", "maker", "actress", "series", "tag", "search", "director", "studio", "label" ]);
const JAVBUS_ACTOR_PATH = /\/star\/([^/?#]+)/u;

export class JavBusHostAdapter {
    /** @param {string} route */
    getTitleKeywordSelector(route) { return route === "detail" ? ".row.movie h3,.container > h3,.current-title" : ".video-title,.jhs-fc2-title"; }
    getPrivacySelectors() { return privacySelectors({ title: ".movie-box .photo-info span,.container > h3,.container > .row > h3", code: ".movie-box date,.info .header + span,.info p", actors: ".star-box,.star-name,.info a[href*='/star/']", images: ".avatar-box,.avatar-box img,.movie-box img,.bigImage img,.sample-box img,.star-box img" }); }
    locateMediaLibraryDetailRoot() { return this.detectRoute() === "detail" ? this.document.querySelector(".container .info") : null; }
    /** @param {Document} [documentRuntime] @param {Location | URL} [locationRuntime] @param {{getSubjectInfo: (options: any) => any, parseFilterPage: (options: any) => any} | null} [blacklistParser] */
    constructor(documentRuntime = document, locationRuntime = window.location, blacklistParser = null) { this.site = "javbus"; this.document = documentRuntime; this.location = locationRuntime; this.blacklistParser = blacklistParser; }
    getBlacklistSubjectInfo() {
        if (!this.blacklistParser) throw new Error("黑名单页面解析器尚未配置");
        return this.blacklistParser.getSubjectInfo({ site: this.site, href: this.location.href, document: this.document });
    }
    /** @param {any} page @param {string} name @param {string} starId @param {string} [site] */
    parseBlacklistFilterPage(page, name, starId, site = this.site) {
        if (!this.blacklistParser) throw new Error("黑名单页面解析器尚未配置");
        return this.blacklistParser.parseFilterPage({ page, name, starId, site });
    }
    /** 解析当前搜索条件第一页：去掉 /page/N 与 /<list-prefix>/<id>/N 的页码段；非法 URL 原样返回。 */
    /** @param {string} currentUrl */
    resolveFirstPageUrl(currentUrl) {
        try {
            const url = new URL(currentUrl);
            const segments = url.pathname.split("/").filter(Boolean);
            const last = segments[segments.length - 1];
            const secondLast = segments[segments.length - 2];
            if (segments.length >= 2 && /^\d+$/.test(last)) {
                const removable = secondLast === "page"
                    || (segments.length >= 3 && JAVBUS_LIST_PREFIXES.has(segments[segments.length - 3]));
                if (removable) {
                    const remaining = secondLast === "page" ? segments.slice(0, -2) : segments.slice(0, -1);
                    url.pathname = remaining.length ? "/" + remaining.join("/") : "/";
                }
            }
            return url.href;
        } catch {
            return currentUrl;
        }
    }
    /** @param {MutationRecord} record */
    isResourceMutation(record) {
        const selector = '#magnet-table';
        if (record.target.nodeType === 1 && /** @type {Element} */ (record.target).closest(selector)) return true;
        return [...record.addedNodes,...record.removedNodes].some(node => node.nodeType === 1 && (/** @type {Element} */ (node).matches(selector) || /** @type {Element} */ (node).querySelector(selector)));
    }
    detectRoute() { return this.locateNativeMagnets() ? "detail" : this.locateListRoot() ? "list" : "other"; }
    isActorPage() { return JAVBUS_ACTOR_PATH.test(this.location.pathname); }
    isTagPage() { return false; }
    /** @param {Element} item */
    isMovieListItem(item) { return !item.matches(".avatar-box") && !item.querySelector(".avatar-box"); }
    /** The actor strip can have the same waterfall ID as the movie grid.
     * Validate and enumerate the same region for pagination and batch writes.
     * @param {Document | Element} [source] */
    resolveListBoundary(source = this.document) {
        const text = source.querySelector("body")?.textContent ?? source.textContent ?? "";
        const title = source.querySelector("title")?.textContent ?? "";
        if (/Just a moment|cf-chl-|Cloudflare/i.test(title + "\n" + text)) return null;
        const find = (/** @type {string} */ selector) => "matches" in source && source.matches(selector) ? [source] : [...source.querySelectorAll(selector)];
        const grids = find(".masonry");
        const roots = grids.length ? grids : find("#waterfall");
        if (roots.length > 1) return null;
        const root = roots[0];
        const items = root ? this.locateListItems(root) : [];
        if (!items.length) {
            if (source.querySelector('form[action*="login" i], input[type="password"]') || /登录|登入|登錄|log\s*in|sign\s*in|维护|維護|maintenance/i.test(title)) return null;
            const empty = [...source.querySelectorAll(".alert-info, .no-results")].find(node =>
                /搜尋沒有結果|搜索没有结果|沒有找到|没有找到|no\s+results?/i.test(node.textContent ?? ""));
            const bareGrid = grids.length && !text.trim() && !root.childElementCount;
            if (!empty && !bareGrid) return null;
            return { root: root ?? empty, items, pagination: null, nextLink: null };
        }
        // Pagination may be a sibling of the row. Never follow a link from an actor strip.
        const outsideOtherGrids = (/** @type {Element} */ node) => {
            const grid = node.closest(".masonry, #waterfall");
            return !grid || grid === root;
        };
        const links = [...source.querySelectorAll("a#next[href]")].filter(outsideOtherGrids);
        if (links.length > 1) return null;
        const pagination = links[0]?.closest(".pagination") ?? [...source.querySelectorAll(".pagination")].find(outsideOtherGrids) ?? null;
        return { root, items, pagination, nextLink: links[0] ?? null };
    }
    /** @param {Document} [source] */
    isValidListPage(source = this.document) { return Boolean(this.resolveListBoundary(source)); }
    /** @param {Document} root */
    removeListActorCards(root) { root.querySelectorAll(".avatar-box").forEach(avatar => (avatar.closest(".item") ?? avatar).remove()); }
    /** @param {Document | Element} root */
    readMovieActressNames(root) {
        return [...root.querySelectorAll('span[onmouseover*="star_"] a')].map(link => link.textContent).join(" ");
    }
    /** @param {Document | Element} [root] @param {string} [baseUrl] */
    readActorProfile(root = this.document, baseUrl = this.location.href) {
        let starId = null;
        let isUncensored = false;
        try {
            const parsed = new URL(baseUrl, this.location?.href || "https://www.javbus.com");
            if (parsed.pathname.includes("uncensored")) isUncensored = true;
            const match = parsed.pathname.match(JAVBUS_ACTOR_PATH);
            if (match) {
                try { starId = decodeURIComponent(match[1]); }
                catch { starId = match[1]; }
            }
        } catch {
            starId = null;
        }
        const title = root.querySelector(".avatar-box .photo-info .pb10");
        const anchorParent = title?.parentElement ?? null;
        /** @type {string[]} */
        const names = [];
        const seen = new Set();
        if (title) {
            const titleText = readCleanActorElementText(title);
            if (/無碼|无码/u.test(titleText)) isUncensored = true;
            for (const part of titleText.split(/[,，、]/u)) {
                const cleaned = cleanActressName(part);
                if (!cleaned || seen.has(cleaned)) continue;
                seen.add(cleaned);
                names.push(cleaned);
            }
        }
        if (!names.length) return null;
        return Object.freeze({ starId: starId || null, name: names[0], names: Object.freeze(names), actressType: isUncensored ? "uncensored" : "censored", anchorParent });
    }
    readMovieRef() {
        const pathCarNum = this.location.pathname.split("/").filter(Boolean).pop()?.replace(/_\d{4}-\d{2}-\d{2}$/u, "") ?? null;
        const explicit = this.document.querySelector("[data-car-number]");
        const numberLabel = [...this.document.querySelectorAll(".info p")].find(element => /(?:識別碼|识别码|番号|番號|ID)\s*[:：]/i.test(element.textContent ?? ""));
        const numberValue = numberLabel?.cloneNode(true);
        if (numberValue?.nodeType === 1) /** @type {Element} */ (numberValue).querySelector(".header")?.remove();
        const domCarNum = normalizeMovieCarNum(explicit?.getAttribute("data-car-number") || numberValue?.textContent);
        const path = normalizeMovieCarNum(pathCarNum), carNum = domCarNum ?? path;
        const stateEligibility = getMovieStateEligibility(carNum);
        if (stateEligibility.eligible && domCarNum && path && domCarNum !== path) {
            stateEligibility.eligible = false;
            stateEligibility.reason = "conflicting";
        }
        return carNum ? Object.freeze({ carNum, url: this.location.href, site: "javbus", stateEligibility }) : null;
    }
    readMovieActors() {
        const panel = this.document.querySelector(".row.movie .info,.container .info");
        const links = [...(panel?.querySelectorAll('a[href*="/star/"]') ?? [])];
        const actors = links.flatMap(link => {
            const url = new URL(link.getAttribute("href") || "", this.location.href), id = url.pathname.match(/\/star\/([^/]+)/u)?.[1];
            const name = cleanActressName(readCleanActorElementText(link));
            const role = /男|male/i.test(link.getAttribute("data-role") || link.querySelector("i")?.className || "") && !/female/i.test(link.querySelector("i")?.className || "") ? "actor" : "actress";
            return id && name ? [{ starId: id, name, role, link }] : [];
        });
        return { actors, panel };
    }
    readMovieInfo() {
        const ref = this.readMovieRef();
        if (!ref) return null;
        const actress = [...this.document.querySelectorAll('span[onmouseover*="star_"] a')].map((element) => element.textContent?.trim()).filter(Boolean).join(" ");
        const release = [...this.document.querySelectorAll("span.header")].find((element) => element.textContent?.includes("發行日期:"));
        const publishTime = release?.parentElement?.textContent?.replace("發行日期:", "").trim() ?? "";
        const title = this.document.querySelector(".container > h3, .container > .row > h3")?.textContent?.trim() ?? "";
        return Object.freeze({ ...ref, title, actress, actors: "", publishTime });
    }
    locateListRoot() { return this.document.querySelector(".masonry"); }
    /** @param {Element | null} [root] */
    locateListItems(root = this.locateListRoot()) {
        if (!root) return [];
        return [...root.querySelectorAll(":scope > .item, :scope > .movie-box")].filter(item =>
            this.isMovieListItem(item) && (item.matches("a.movie-box[href]") || item.querySelector("a.movie-box[href]")
                || item.querySelector("a[href]") && item.querySelector("date, .video-title strong")));
    }
    getListContainer() { return this.locateListRoot()?.parentElement ?? null; }
    getListSelectors() {
        return Object.freeze({
            boxSelector: ".masonry", itemSelector: ".masonry .item", coverImgSelector: ".masonry .movie-box .photo-frame img",
            requestDomItemSelector: ".masonry > .item, .masonry > .movie-box, #waterfall > .item", nextPageSelector: "#next",
        });
    }
    getListLayoutContainer() { return this.locateListRoot()?.closest(".container-fluid > .row, .container") ?? null; }
    getPaginationBoundary() {
        const list = this.getListLayoutContainer()?.querySelector("ul.pagination") ?? this.document.querySelector("ul.pagination");
        if (!list?.querySelector(".active,[aria-current='page']")) return null;
        const url = new URL(this.location.href);
        const base = new URL(this.resolveFirstPageUrl(url.href)), prefix = base.pathname.split("/").filter(Boolean).at(-2) || "";
        const page = base.pathname === url.pathname ? 1 : Number(url.pathname.split("/").filter(Boolean).at(-1)) || 1;
        return { list, page, target: (/** @type {number} */ next) => {
            const address = new URL(base);
            if (next > 1) address.pathname = base.pathname.replace(/\/$/u, "") + (JAVBUS_LIST_PREFIXES.has(prefix) ? "/" : "/page/") + next;
            return address.href;
        } };
    }
    /** @param {string[]} [classes] */
    createOwnedListRoot(classes = []) {
        const root = this.document.createElement("div");
        root.classList.add("masonry", ...classes);
        return root;
    }
    locateDetailRoot() { return findJavBusDetailRoot(this.document); }
    /** @returns {import("../../contracts/ports.js").NativeDetailMetadata} */
    readDetailMetadata() {
        const root = this.locateDetailRoot() ?? this.document;
        const title = root.querySelector(":scope > h3, :scope > .row > h3")?.textContent?.trim() || "";
        const originalTitle = root.querySelector(".origin-title")?.textContent?.trim() || "";
        let releaseDate = "";
        let studio = "", series = "";
        /** @type {number | null} */ let durationMinutes = null;
        /** @type {string[]} */ const genres = [];
        for (const row of root.querySelectorAll(".row.movie .info p")) {
            const label = row.querySelector("span.header")?.textContent?.trim() || "";
            if (!releaseDate && /發行日期|发行日期/i.test(label)) releaseDate = row.textContent?.match(/\d{4}-\d{2}-\d{2}/)?.[0] || "";
            else if (!studio && /製作商|制作商|片商/i.test(label)) studio = row.querySelector("a")?.textContent?.trim() || "";
            else if (!series && /系列/i.test(label)) series = row.querySelector("a")?.textContent?.trim() || "";
            else if (!durationMinutes && /長度|长度/i.test(label)) {
                const parsed = parseInt(row.textContent?.replace(label, "") || "", 10);
                if (Number.isSafeInteger(parsed) && parsed > 0) durationMinutes = parsed;
            } else if (/類別|类别/i.test(label)) {
                genres.push(...[...row.querySelectorAll(".genre a, a")].map(el => el.textContent?.trim() || "").filter(Boolean));
            }
        }
        const coverSource = root.querySelector(".bigImage img")?.getAttribute("src") || root.querySelector("a.bigImage[href]")?.getAttribute("href") || "";
        return { title, originalTitle, releaseDate, studio, series, durationMinutes, genres, coverSource };
    }
    /** @param {Element} root @returns {import("../../contracts/ports.js").DetailWorkspaceRegions} */
    locateDetailRegions(root) {
        const summary = root.querySelector(":scope > .row.movie");
        return {
            summary,
            headings: [...root.querySelectorAll(":scope > h3")],
            galleries: [...root.children].filter(child => child.matches("#sample-waterfall") || child.querySelector("#sample-waterfall")),
            actions: locateNativeDetailActions(summary?.querySelector(".info") ?? null),
        };
    }
    locateDetailSlots() {
        const root = this.locateDetailRoot();
        return Object.freeze({
            summary: root?.querySelector('[data-jhs-slot="summary-actions"]') ?? root?.querySelector(".row.movie") ?? null,
            resources: this.locateNativeMagnets(),
            reviews: root?.querySelector('[data-jhs-slot="reviews"]') ?? this.document.querySelector("#reviews"),
            related: root?.querySelector('[data-jhs-slot="related"]') ?? root?.querySelector(".row.movie")?.parentElement,
        });
    }
    /** Mount JHS detail actions before the native offline-submit control. @param {Element} element */
    mountDetailActions(element) {
        const target = this.document.querySelector("#mag-submit-show");
        if (!target) return false;
        target.before(element);
        return true;
    }
    locateNativeGallery() { return this.document.querySelector("#sample-waterfall, .sample-box:not(.screen-container)"); }
    getDetailImageSequence() {
        return readJavBusDetailImageSequence(this.locateDetailRoot(), this.location.href);
    }
    locateNativeMagnets() { return this.document.querySelector("#magnet-table"); }
    getDetailResourceBoundary() {
        const resourceRoot = this.locateNativeMagnets(), hostRoot = this.locateDetailRoot();
        if (!hostRoot || !resourceRoot) return null;
        return Object.freeze({
            site: "javbus", hostRoot, controller: resourceRoot, observeRoot: resourceRoot.parentElement, resourceRoot,
            resourceRegion: [...hostRoot.children].find((child) => child === resourceRoot || child.contains(resourceRoot)) || resourceRoot,
            rows: () => [...resourceRoot.querySelectorAll("tr")].filter((row) => row.querySelector('td a[href^="magnet:"],td a[href^="ed2k:"]')),
            sortSelect: null,
            getResource: (/** @type {Element} */ row) => row.querySelector('td a[href^="magnet:"],td a[href^="ed2k:"]')?.getAttribute("href") || "",
            getTitleTarget: (/** @type {Element} */ row) => row.querySelector("td:first-child a:first-child"),
            hasSubtitleTag: (/** @type {Element} */ row) => [...row.querySelectorAll("td:first-child a")].slice(1).some((anchor) => anchor.textContent?.includes("字幕")),
            getActionTarget(/** @type {Element} */ row) {
                const stable = [...row.querySelectorAll(".buttons,.actions,.btn-group")].filter((element) => element.closest("td")).at(-1);
                if (stable) return stable;
                const resourceLink = row.querySelector('td a[href^="magnet:"],td a[href^="ed2k:"]'), resourceCell = resourceLink?.closest("td");
                return resourceCell || null;
            },
            actionTargetRequiresWrapper: (/** @type {Element} */ row) => ![...row.querySelectorAll(".buttons,.actions,.btn-group")].some((element) => element.closest("td")),
        });
    }
}
