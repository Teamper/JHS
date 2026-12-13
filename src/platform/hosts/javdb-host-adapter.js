// @ts-check
import { privacySelectors } from "../../contracts/privacy-targets.js";

import { cleanActressName, readCleanActorElementText } from "../../core/actress-measurements.js";
import { resolveJavDbMovieIdentity } from "../../core/movie-identity.js";
import { classifyJavDbPage } from "../../core/site-context.js";
import { JhsError } from "../../core/jhs-error.js";

const JAVDB_NON_NAME_META_RE = /^(?:女[優优]|男[優优]|有[碼码]|無[碼码]|无[码碼]|歐美|欧美|素[人]|FC2|VR|動畫|动画|中文字幕)$/iu;
const JAVDB_ACTOR_PATH = /^\/actors\/([^/?#]+)/u;
const JAVDB_NUMERIC_META_RE = /^(?:\d+(?:\.\d+)?(?:\s*(?:cm|kg|歳|岁|年|月|日|部))?|(?:19|20)\d{2}[-/.年].*|\d+\s*[-/]\s*\d+(?:\s*[-/]\s*\d+)+|(?:[BWH]\s*\d+|身高|体重|體重|三围|三圍|胸围|胸圍|腰围|腰圍|臀围|臀圍|罩杯|年齢|年齡|出生|生日|血型).*|[A-Z](?:カップ|罩杯|cup))$/iu;

/** @param {string} token */
function isJavDbNonNameMetaToken(token) {
    if (!token || token.includes("影片")) return true;
    if (JAVDB_NON_NAME_META_RE.test(token) || JAVDB_NUMERIC_META_RE.test(token)) return true;
    return /\b[BWH]\d{2,3}\b|^\d+\s*(?:cm|kg|歳|岁)\b/iu.test(token);
}




/** @typedef {{name: string, starId: string | null, role: "actress" | "actor" | "unknown", url: string | null, link: Element | null}} MovieActor */

/** Resolve actor identities only from a canonical, same-host actor detail link. @param {Element | null} link @param {string} baseUrl */
function readActorIdentity(link, baseUrl) {
    try {
        const href = link?.getAttribute("href");
        if (!href) return null;
        const base = new URL(baseUrl), url = new URL(href, base);
        const match = url.pathname.match(/^\/actors\/([\w-]+)\/?$/u);
        if (!match || !["http:", "https:"].includes(url.protocol) || url.origin !== base.origin) return null;
        return { starId: match[1], url: `${url.origin}/actors/${match[1]}` };
    } catch { return null; }
}

/** Read transient cast DOM references without inferring a role from an unmarked actor link.
 * @param {Document | Element} root @param {string} baseUrl
 * @returns {{actors: MovieActor[], panel: Element | null}}
 */
function parseJavDbMovieActors(root, baseUrl) {
    const heading = [...root.querySelectorAll("strong, .label")].find((element) => /^(?:演员|演員)\s*[:：]?$/u.test(element.textContent?.trim() || ""));
    const firstMarker = root.querySelector(".actor-female, .actor-male, .female, .male");
    const panel = heading?.closest(".panel-block") ?? heading?.parentElement ?? firstMarker?.closest(".panel-block") ?? null;
    const castRoot = panel?.querySelector("a[href], .female, .male") ? panel : root;
    /** @type {MovieActor[]} */ const actors = [];
    const seen = new Set();
    for (const element of castRoot.querySelectorAll("a[href], .female, .male")) {
        let source = element;
        /** @type {MovieActor["role"]} */ let role = "unknown";
        if (element.matches(".female, .male")) {
            role = element.matches(".female") ? "actress" : "actor";
            let previous = element.previousSibling;
            while (previous && !previous.textContent?.trim()) previous = previous.previousSibling;
            if (!previous) continue;
            if (previous.nodeType !== 1) {
                const name = previous.textContent?.trim() || "", key = `${role}:name:${name}`;
                if (name && !seen.has(key)) { seen.add(key); actors.push({ name, role, starId: null, url: null, link: null }); }
                continue;
            }
            source = /** @type {Element} */ (previous);
        } else {
            const marker = element.nextElementSibling;
            if (element.matches(".actor-female") || marker?.matches(".female")) role = "actress";
            else if (element.matches(".actor-male") || marker?.matches(".male")) role = "actor";
        }
        const link = source.matches("a[href]") ? source : null;
        const identity = readActorIdentity(link, baseUrl), name = source.textContent?.trim() || "";
        if (!name || role === "unknown" && !identity) continue;
        const key = `${role}:${identity ? `id:${identity.starId}` : `name:${name}`}`;
        if (seen.has(key)) continue;
        seen.add(key);
        actors.push({ name, role, starId: identity?.starId ?? null, url: identity?.url ?? null, link });
    }
    return { actors, panel };
}

export class JavDbHostAdapter {
    getDetailReviewActionSelector() {
        return '[data-jhs-workspace-site="javdb"] .video-meta-panel .movie-panel-info > .review-buttons :is(a.button, button.button):not(.review-buttons :is(.modal, [role="dialog"]) *, .jhs-btn, [id^="jhs-"])';
    }
    getWebAccountContext() {
        const current = new URL(this.location.href);
        const links = [...this.document.querySelectorAll("#navbar-menu-user a[href],.navbar-menu-user a[href]")];
        const account = links.map(link => { try { return new URL(link.getAttribute("href") || "", current); } catch { return null; } })
            .find(url => url?.origin === current.origin && /^\/users\/(?:edit|settings|account|profile)\/?$/.test(url.pathname));
        return { origin: current.origin, accountUrl: `${current.origin}${(account || current).pathname}` };
    }
    /** @param {string} route */
    getTitleKeywordSelector(route) { return route === "detail" ? ".video-detail h1,.video-detail h2,.title strong,.current-title" : ".video-title,.jhs-fc2-title"; }
    getPrivacySelectors() { return privacySelectors({ title: ".video-title,.video-detail h2,.video-detail h1,.title.is-4,.column-video-info h1,.column-video-info h2", code: ".video-title strong,.video-number,.video-id,#video_id,.column-video-info [data-clipboard-text]", actors: '.tags a[href^="/actors/"],.column-video-info a[href^="/actors/"],.actor-avatar,.actor-box,.actor-section-name,.section-meta,.actress-info', images: "span.avatar,.actor-avatar img,.actor-box img,.movie-list img,.video-detail img,.column-video-cover img,.tile-images img,.preview-images img" }); }
    locateMediaLibraryDetailRoot() { return this.detectRoute() === "detail" ? this.document.querySelector(".column-video-info,.video-detail .panel") : null; }
    /** @param {Document} [documentRuntime] @param {Location | URL} [locationRuntime] @param {{getSubjectInfo: (options: any) => any, parseFilterPage: (options: any) => any} | null} [blacklistParser] */
    constructor(documentRuntime = document, locationRuntime = window.location, blacklistParser = null) {
        this.site = "javdb";
        /** @type {WeakSet<Element>} */ this.ownedListRoots = new WeakSet();
        /** @type {Element | null} */ this.markedListRoot = null;
        this.document = documentRuntime;
        this.location = locationRuntime;
        this.blacklistParser = blacklistParser;
        /** @type {((message: string) => void) | undefined} */ this.reportListIssue = undefined;
        /** @type {WeakMap<Element, {container: Element, replacedNodes: Array<{node: Element, anchor: Comment}>}>} */ this.externalFc2CatalogMounts = new WeakMap();
    }
    /** 解析当前搜索条件第一页：删除 page 查询参数，保留其余搜索条件；非法 URL 原样返回。 */
    /** @param {string} currentUrl */
    resolveFirstPageUrl(currentUrl) {
        try {
            const url = new URL(currentUrl);
            url.searchParams.delete("page");
            return url.href;
        } catch {
            return currentUrl;
        }
    }
    /** @param {MutationRecord} record */
    isResourceMutation(record) {
        const selector = '[data-controller~="magnet-sort"],#magnets-content';
        if (record.target.nodeType === 1 && /** @type {Element} */ (record.target).closest(selector)) return true;
        return [...record.addedNodes,...record.removedNodes].some(node => node.nodeType === 1 && (/** @type {Element} */ (node).matches(selector) || /** @type {Element} */ (node).querySelector(selector)));
    }
    /** @param {Document} doc */
    prepareEmptyTagList(doc) {
        if (doc.querySelector(".movie-list")) return;
        const messages = doc.querySelectorAll("section .container :is(.no-result, .no-results, .empty-message, .notification)");
        const empty = [...messages].find(node => (node.matches(".empty-message") && /^(?:暂无内容|暫無內容)$/.test(node.textContent.trim())) ||
            /(?:沒有找到|没有找到|未找到|暫無|暂无).*(?:影片|作品|結果|结果)|無結果|无结果|no (results|movies)/i.test(node.textContent));
        if (!empty) return;
        empty.setAttribute("data-jhs-empty-years", "");
        empty.after(this.createOwnedListRoot());
    }
    detectRoute() {
        if (/^\/tags\/?$/.test(this.location.pathname) && /[?&](?:c11|jhs_year)=/.test(this.location.search)) this.prepareEmptyTagList(this.document);
        if (this.location.pathname.startsWith("/v/") || this.location.pathname.startsWith("/movies/")) return "detail";
        if (this.location.pathname === "/users/collection_codes") return "owned-detail";
        if (["actor-ranking", "award-ranking"].includes(this.getPageContext().kind)) return "other";
        return this.locateListRoot() ? "list" : "other";
    }
    getPageContext() { return classifyJavDbPage(this.location); }
    isActorPage() { return JAVDB_ACTOR_PATH.test(this.location.pathname); }
    isTagPage() { return this.location.pathname.includes("/tags"); }
    isMovieListItem() { return true; }

    /** @param {Document | Element} root @param {string} baseUrl */
    readMovieActressNames(root, baseUrl) {
        return this.readMovieActors(root, baseUrl).actors.filter(actor => actor.role === "actress").map(actor => actor.name).join(" ");
    }
    getBlacklistSubjectInfo() {
        if (!this.blacklistParser) throw new Error("黑名单页面解析器尚未配置");
        return this.blacklistParser.getSubjectInfo({ site: this.site, href: this.location.href, document: this.document });
    }
    /** @param {any} page @param {string} name @param {string} starId @param {string} [site] */
    parseBlacklistFilterPage(page, name, starId, site = this.site) {
        if (!this.blacklistParser) throw new Error("黑名单页面解析器尚未配置");
        return this.blacklistParser.parseFilterPage({ page, name, starId, site });
    }
    getTop250FilterContainer() { return this.document.querySelector("section .container") ?? this.getListContainer(); }
    locateTop250SubtitleCards() { return this.locateListItems(); }
    /** @param {Element} controls */
    mountTop250SubtitleControls(controls) {
        const root = this.locateListRoot();
        root?.parentElement?.insertBefore(controls, root);
    }
    /** @param {Element} root */
    mountExternalFc2Catalog(root) {
        const container = this.getListContainer();
        if (!container) throw new Error("JavDB 列表容器不可用");
        const replacedNodes = [...container.children].filter((child) => child.matches(".movie-list, nav.pagination, .box, .tool-box")).map((node) => {
            const anchor = this.document.createComment("jhs-fc2-catalog-slot");
            node.before(anchor);
            node.remove();
            return { node, anchor };
        });
        container.append(root);
        this.externalFc2CatalogMounts.set(root, { container, replacedNodes });
    }
    /** Restore host list controls after the 123AV Feature releases its owned catalog root. @param {Element} root */
    unmountExternalFc2Catalog(root) {
        root.remove();
        const mount = this.externalFc2CatalogMounts.get(root);
        if (!mount) return false;
        for (const { node, anchor } of mount.replacedNodes) {
            if (anchor.parentNode !== mount.container) continue;
            if (node.isConnected) anchor.remove();
            else anchor.replaceWith(node);
        }
        this.externalFc2CatalogMounts.delete(root);
        return true;
    }
    /** Carry only the JHS local filter while native TOP250 controls change category, year or page. */
    /** @param {string} value */
    syncTop250SubtitleLinks(value) {
        const container = this.getTop250FilterContainer();
        if (!container) return;
        for (const element of container.querySelectorAll('a[href^="/rankings/top"],select[data-url^="/rankings/top"]')) {
            const attribute = element.matches("select") ? "data-url" : "href";
            const original = element.getAttribute(attribute);
            if (!original) continue;
            const url = new URL(original, this.location.origin);
            value === "all" ? url.searchParams.delete("jhs_subtitle") : url.searchParams.set("jhs_subtitle", value);
            element.setAttribute(attribute, `${url.pathname}${url.search}`);
        }
    }
    readMovieRef() {
        const location = new URL(this.location.href);
        const copiedCarNum = this.document.querySelector('.column-video-info a[data-clipboard-text][title*="番"], .video-detail a[data-clipboard-text][title*="番"], .column-video-info a[data-clipboard-text][data-jhs-privacy-original-title*="番"], .video-detail a[data-clipboard-text][data-jhs-privacy-original-title*="番"]')?.getAttribute("data-clipboard-text");
        const copiedTitleCarNum = this.document.querySelector('a[title="複製番號"],a[data-jhs-privacy-original-title="複製番號"]')?.getAttribute("data-clipboard-text");
        const panelNumbers = [];
        for (const panel of this.document.querySelectorAll(".column-video-info .panel-block, .video-detail .panel-block, .movie-panel-info .panel-block")) {
            const label = panel.querySelector("strong, .label")?.textContent?.trim() ?? "";
            if (!/(?:番号|番號|^ID)\s*[:：]?/i.test(label)) continue;
            panelNumbers.push(panel.querySelector("[data-clipboard-text]")?.getAttribute("data-clipboard-text") || panel.querySelector(".value")?.textContent);
        }
        const fallbackCarNum = [...this.document.querySelectorAll("#video_id, .video-id, .video-title strong")]
            .find(element => !element.closest(".movie-list, .masonry, .item"))?.textContent;
        const identity = resolveJavDbMovieIdentity([copiedCarNum, copiedTitleCarNum, ...panelNumbers, fallbackCarNum], location.href,
            { hint: location.searchParams.get("jhsCarNum") });
        return identity.carNum ? Object.freeze({ ...identity, url: location.href, site: "javdb" }) : null;
    }
    /** @param {Document | Element} [root] @param {string} [baseUrl] */
    readActorProfile(root = this.document, baseUrl = this.location.href) {
        let starId = null;
        let isUncensored = false;
        try {
            const parsed = new URL(baseUrl, this.location?.href || "https://javdb.com");
            if (parsed.pathname.includes("uncensored")) isUncensored = true;
            const match = parsed.pathname.match(JAVDB_ACTOR_PATH);
            if (match) {
                try { starId = decodeURIComponent(match[1]); }
                catch { starId = match[1]; }
            }
        } catch {
            starId = null;
        }
        const title = root.querySelector(".actor-section-name");
        const anchorParent = title?.parentElement ?? null;
        /** @type {string[]} */
        const names = [];
        const seen = new Set();
        const pushName = (/** @type {string} */ raw) => {
            const cleaned = cleanActressName(raw);
            if (!cleaned || seen.has(cleaned)) return;
            seen.add(cleaned);
            names.push(cleaned);
        };
        if (title) {
            const titleText = readCleanActorElementText(title);
            if (/無碼|无码/u.test(titleText)) isUncensored = true;
            for (const part of titleText.split(/[,，、]/u)) pushName(part);
        }
        for (const meta of root.querySelectorAll(".section-meta")) {
            const text = readCleanActorElementText(meta);
            if (!text || text.includes("影片")) continue;
            if (/無碼|无码/u.test(text)) isUncensored = true;
            for (const part of text.split(/[,，、]/u)) {
                const cleaned = cleanActressName(part);
                if (!cleaned || isJavDbNonNameMetaToken(cleaned)) continue;
                if (!seen.has(cleaned)) {
                    seen.add(cleaned);
                    names.push(cleaned);
                }
            }
        }
        if (!names.length) return null;
        return Object.freeze({ starId: starId || null, name: names[0], names: Object.freeze(names), actressType: isUncensored ? "uncensored" : "censored", anchorParent });
    }
    /** @param {Document | Element} [root] @param {string} [baseUrl] */
    readMovieActors(root = this.document, baseUrl = this.location.href) {
        return parseJavDbMovieActors(root, baseUrl);
    }
    readMovieInfo() {
        const ref = this.readMovieRef();
        if (!ref) return null;
        const { actors } = this.readMovieActors();
        const dateLabel = [...this.document.querySelectorAll("strong")].find((element) => element.textContent?.includes("日期:"));
        const publishTime = dateLabel?.parentElement?.querySelector(".value")?.textContent?.trim() ?? "";
        const title = this.document.querySelector(".column-video-info h1, .video-detail h1, .video-title, h2.title")?.textContent?.trim() ?? "";
        return Object.freeze({ ...ref, title, actress: actors.filter(actor => actor.role === "actress").map(actor => actor.name).join(" "), actors: actors.filter(actor => actor.role === "actor").map(actor => actor.name).join(" "), publishTime });
    }
    /** Resolve native result ownership equally for live and fetched documents. @param {Document | Element} [sourceRoot] */
    resolveListBoundary(sourceRoot = this.document) {
        const listRoots = [...sourceRoot.querySelectorAll(".movie-list")].filter(root => !root.closest('.layui-layer,[data-jhs-native-gallery]'));
        const candidates = listRoots.filter(root => !root.closest('[data-jhs-native-recommendations]'));
        if (sourceRoot.nodeType === 1 && /** @type {Element} */ (sourceRoot).matches(".movie-list")) candidates.unshift(/** @type {Element} */ (sourceRoot));
        const owned = candidates.filter(root => this.ownedListRoots?.has(root));
        const after = (/** @type {Element} */ anchor) => {
            for (let node = anchor.nextElementSibling; node; node = node.nextElementSibling) if (candidates.includes(node)) return node;
            return null;
        };
        const anchored = candidates.length === 1 ? [] : [...sourceRoot.querySelectorAll(".toolbar,.main-tabs-wrap,.main-tabs")]
            .filter(anchor => !anchor.closest('.movie-list,.layui-layer') && !anchor.parentElement?.closest('.main-tabs-wrap'))
            .map(after).filter(Boolean);
        const paged = candidates.length === 1 ? [] : [...sourceRoot.querySelectorAll(".pagination,.pagination-list")].map(pagination => {
            for (let node = pagination.previousElementSibling; node; node = node.previousElementSibling) if (candidates.includes(node)) return node;
            return null;
        }).filter(Boolean);
        const unique = (/** @type {Array<Element | null>} */ roots) => [...new Set(roots)];
        const choices = unique(owned.length ? owned : anchored.length ? anchored : paged.length ? paged : candidates);
        const root = choices.length === 1 ? choices[0] : null;
        if (!root) return null;
        const container = root.parentElement;
        const otherLists = listRoots.filter(list => list !== root);
        const containsOtherList = (/** @type {Element} */ element) => otherLists.some(list => element.contains(list));
        let pagination = null, nextLink = null;
        let sibling = root.nextElementSibling;
        for (; sibling && !containsOtherList(sibling); sibling = sibling.nextElementSibling) {
            if (sibling.matches(".pagination,.pagination-list")) pagination = sibling;
            nextLink ||= sibling.matches(".pagination-next") ? sibling : sibling.querySelector(".pagination-next");
            if (pagination) break;
        }
        // Older host layouts place the only pagination outside the list container.
        if (!otherLists.length) {
            const regions = [...sourceRoot.querySelectorAll(".pagination")];
            const standalone = [...sourceRoot.querySelectorAll(".pagination-list")];
            pagination ||= regions.length === 1 ? regions[0] : !regions.length && standalone.length === 1 ? standalone[0] : null;
            const links = [...sourceRoot.querySelectorAll(".pagination-next")];
            nextLink ||= links.length === 1 ? links[0] : null;
        } else if (!sibling && !pagination && !nextLink) {
            const regions = [];
            for (let node = container?.nextElementSibling; node && sourceRoot.contains(node) && !containsOtherList(node); node = node.nextElementSibling) {
                if (node.matches(".pagination,.pagination-list")) regions.push(node);
            }
            if (regions.length === 1) {
                pagination = regions[0];
                nextLink = pagination.querySelector(".pagination-next");
            }
        }
        return { root, container, pagination, nextLink };
    }
    getPaginationBoundary() {
        const region = this.resolveListBoundary()?.pagination;
        const list = region?.matches(".pagination-list") ? region : region?.querySelector(".pagination-list");
        if (!list?.querySelector(".pagination-link.is-current") || list.closest(".page-box")?.matches("[data-jhs-catalog-pagination]")) return null;
        const address = new URL(this.location.href);
        return { list, page: Number(address.searchParams.get("page")) || 1, target: (/** @type {number} */ page) => {
            const url = new URL(address);
            url.searchParams.set("page", String(page));
            return url.href;
        } };
    }
    locateListRoot() {
        if (/^\/(?:v|movies)\//.test(this.location.pathname)) return null;
        const root = this.resolveListBoundary()?.root ?? null;
        if (this.markedListRoot && this.markedListRoot !== root) this.markedListRoot.removeAttribute("data-jhs-primary-list");
        this.markedListRoot = root;
        if (root && root.getAttribute("data-jhs-primary-list") !== "true") root.setAttribute("data-jhs-primary-list", "true");
        if (!root && this.document.querySelectorAll('.movie-list').length > 1 && !this.reportedAmbiguousList) {
            this.reportedAmbiguousList = true;
            this.reportListIssue?.("JHS：无法唯一确定正式影片列表，已跳过列表增强");
        }
        return root;
    }
    locateListItems() { return [...(this.locateListRoot()?.querySelectorAll(":scope > .item") ?? [])]; }
    getListContainer() { return this.locateListRoot()?.parentElement ?? null; }
    getListSelectors() {
        return Object.freeze({
            boxSelector: ".movie-list", itemSelector: ".movie-list .item", coverImgSelector: ".cover img",
            requestDomItemSelector: ".movie-list .item", nextPageSelector: ".pagination-next",
        });
    }
    /** Card decoration includes supplementary native lists; result operations keep their own boundary. */
    locateCardEnhancementRoots() {
        const primary = this.locateListRoot();
        if (!primary) {
            for (const root of this.document.querySelectorAll("[data-jhs-card-list]")) root.removeAttribute("data-jhs-card-list");
            return [];
        }
        const roots = [...this.document.querySelectorAll(".movie-list")].filter(root =>
            !root.closest('.layui-layer,[data-jhs-native-recommendations],[data-jhs-native-gallery]') &&
            (root === primary || [...root.querySelectorAll(":scope > .item a[href]")].some(link => {
                try { const url = new URL(link.getAttribute("href") || "", this.location.href); return url.origin === this.location.origin && /^\/v\/[^/]+/.test(url.pathname); } catch { return false; }
            })));
        for (const root of this.document.querySelectorAll('[data-jhs-card-list]')) if (!roots.includes(root)) root.removeAttribute("data-jhs-card-list");
        for (const root of roots) if (!root.hasAttribute("data-jhs-card-list")) root.setAttribute("data-jhs-card-list", "true");
        return roots;
    }
    getCardEnhancementSelectors() {
        this.locateCardEnhancementRoots();
        return Object.freeze({ ...this.getListSelectors(), boxSelector: '[data-jhs-card-list]', itemSelector: '[data-jhs-card-list] > .item', coverImgSelector: '[data-jhs-card-list] > .item .cover img' });
    }
    getLiveListSelectors() {
        this.locateListRoot();
        return Object.freeze({ ...this.getListSelectors(), boxSelector: '[data-jhs-primary-list]', itemSelector: '[data-jhs-primary-list] > .item', coverImgSelector: '[data-jhs-primary-list] > .item .cover img' });
    }
    getListLayoutContainer() { return this.locateListRoot()?.closest("section .container") ?? null; }
    /** @param {string[]} [classes] */
    createOwnedListRoot(classes = []) {
        const root = this.document.createElement("div");
        this.ownedListRoots.add(root);
        root.classList.add("movie-list", "h", "cols-4", "vcols-8", ...classes);
        return root;
    }
    /** 接管榜单容器，替换原生或旧榜单列表及其分页。 */
    /** @param {Element} container @param {Element} root */
    mountOwnedListRoot(container, root) {
        for (const child of [...container.children]) {
            if (child.matches(".movie-list, nav.pagination")) child.remove();
        }
        container.append(root);
    }
    locateDetailRoot() { return this.document.querySelector(".video-detail") ?? this.document.querySelector(".movie-panel-info")?.closest(".container") ?? this.document.querySelector("main"); }
    /** Detail Feature compatibility behavior: only HTTP(S) metadata links are opened in a new tab. */
    locateDetailExternalLinks() { return [...(this.document.querySelectorAll(".video-meta-panel a") ?? [])]; }
    locateDetailSlots() {
        const root = this.locateDetailRoot();
        return Object.freeze({
            summary: root?.querySelector('[data-jhs-slot="summary-actions"]') ?? this.document.querySelector(".movie-panel-info"),
            resources: this.document.querySelector("#magnets-content"),
            reviews: root?.querySelector('[data-jhs-slot="reviews"]') ?? this.document.querySelector("#reviews"),
            related: root?.querySelector('[data-jhs-slot="related"]'),
        });
    }
    /** Mount JHS detail actions at the host's native action boundary. @param {Element} element */
    mountDetailActions(element) {
        const tabs = this.document.querySelector(".tabs");
        if (!tabs) return false;
        tabs.after(element);
        return true;
    }
    locateNativeGallery() { return this.getDetailGalleryBoundaries()[0]?.root ?? null; }
    getDetailImageSequence() {
        return this.getDetailGalleryBoundaries().flatMap(boundary => boundary.items).flatMap(trigger => {
            if (trigger.closest(".screen-container")) return [];
            const image = trigger.querySelector("img");
            if (!image || trigger.matches(".preview-video-container") || trigger.getAttribute("data-action")?.includes("loadPreview") || trigger.querySelector("video") || trigger.getAttribute("href")?.startsWith("#")) return [];
            const href = trigger.getAttribute("href");
            if (!href) return [];
            let url;
            try { url = new URL(href, this.location.href); } catch { return []; }
            if (url.origin === this.location.origin && /^\/v\//.test(url.pathname)) return [];
            return ["https:","http:"].includes(url.protocol) ? [{ trigger, image, url:url.href }] : [];
        });
    }
    /** Read the site's preview marker without treating its poster as a video source. */
    readDetailPreview() {
        const root = this.locateDetailRoot();
        const trigger = root?.querySelector(".preview-video-container");
        const video = root?.querySelector("video#preview-video") ?? this.document.querySelector("video#preview-video");
        if (!trigger && !video) return null;
        const image = trigger?.querySelector("img");
        return {
            poster: image?.getAttribute("data-src") || image?.getAttribute("src") || video?.getAttribute("poster") || null,
            video: video?.getAttribute("src") || video?.querySelector("source[src]")?.getAttribute("src") || null,
            endpoint: video?.getAttribute("data-url") || null,
            requiresLogin: Boolean(trigger?.hasAttribute("data-auth-open") || trigger?.querySelector("[data-auth-open]")),
        };
    }
    getNativeGalleryRegion() { return this.locateDetailRoot()?.querySelector('.columns.preview, .preview-images') ?? null; }
    /** @param {Element} element */
    isDetailMediaBoundary(element) {
        const selector = '.tile-images,.preview-images,.movie-list,[data-jhs-native-gallery],[data-jhs-native-recommendations]';
        return element.matches(selector) || !!element.querySelector(selector);
    }
    /** Native media boundaries preserve the site's nodes and delegated actions. */
    getDetailGalleryBoundaries() {
        const root = this.locateDetailRoot();
        if (!root) return [];
        return [...root.querySelectorAll(".tile-images,.preview-images")].filter(gallery => !gallery.querySelector(".tile-images,.preview-images") && !this.isDetailRecommendationList(gallery)).map(gallery => ({
            root: gallery, region: this.detailMediaRegion(root, gallery),
            items: [...gallery.querySelectorAll(".tile-item,a,button")].filter(item => item.closest(".screen-container") ? item.matches(".screen-container") : !!item.querySelector("img") && !item.querySelector("a,button,.tile-item")),
        }));
    }
    getDetailRecommendationBoundaries() {
        const root = this.locateDetailRoot();
        if (!root || this.detectRoute() !== "detail") return [];
        return [...this.document.querySelectorAll(".movie-list,.tile-images")].filter(list => this.isDetailRecommendationList(list) && !list.closest("#magnets-content,[data-jhs-slot],.layui-layer") && !list.hasAttribute("data-jhs-primary-list")).map(list => {
            const panel = list.closest('.message.video-panel') || list.closest('section');
            return { root:list, region:this.detailMediaRegion(root,list), panel, heading:panel?.querySelector('.message-header') || panel?.querySelector(':scope > h3') };
        });
    }
    /** Movie tiles share the gallery class but carry navigation and movie metadata. @param {Element} list */
    isDetailRecommendationList(list) {
        return list.matches(".movie-list,.tile-small") || !!list.querySelector('a.tile-item[href] .video-number');
    }
    /** Filter host insertions for the feature-owned title translator. @param {Element} element */
    isDetailRecommendationMutation(element) {
        const selector = '.tile-small,.movie-list,.tile-item,.item,.video-number,.video-title';
        return element.matches(selector) || !!element.querySelector(selector);
    }
    /** @param {Element} root @param {Element} node */
    detailMediaRegion(root,node) {
        if (!root.contains(node)) return node.parentElement ?? node;
        let region = node;
        while (region.parentElement && region.parentElement !== root) region = region.parentElement;
        return region === node ? root : region;
    }
    locateNativeMagnets() { return this.document.querySelector("#magnets-content"); }
    getDetailResourceBoundary() {
        const resourceRoot = this.locateNativeMagnets(), controller = resourceRoot?.closest('[data-controller~="magnet-sort"]') || resourceRoot?.closest(".video-panel") || resourceRoot?.parentElement, hostRoot = this.locateDetailRoot();
        if (!hostRoot || !controller || !resourceRoot) return null;
        const resourceRegion = [...hostRoot.children].find((child) => child === controller || child.contains(controller)) || controller;
        return Object.freeze({
            site: "javdb", hostRoot, controller, observeRoot: controller, resourceRoot, resourceRegion,
            rows: () => [...resourceRoot.querySelectorAll(".item")].filter(row => row.querySelector(".magnet-name") && row.querySelector(".buttons")),
            sortSelect: controller.querySelector('select[data-action*="magnet-sort#sort"]'),
            prepareLayout() {
                resourceRoot.setAttribute("data-jhs-magnets", "true");
                resourceRegion.setAttribute("data-jhs-host-region", "resources");
                const surface = resourceRoot.closest(".message.video-panel, .video-panel") || controller;
                surface.setAttribute("data-jhs-resource-surface", "true");
                const body = resourceRoot.closest(".message-body");
                if (body && surface.contains(body)) body.setAttribute("data-jhs-resource-body", "true");
                for (const row of resourceRoot.querySelectorAll(".item")) {
                    if (!row.matches(".item")) continue;
                    const info = row.querySelector(".magnet-name"), date = row.querySelector(".date"), actions = row.querySelector(".buttons");
                    if (!info || !actions) continue;
                    row.setAttribute("data-jhs-magnet-row", "true");
                    info.setAttribute("data-jhs-magnet-part", "info");
                    date?.setAttribute("data-jhs-magnet-part", "date");
                    actions.setAttribute("data-jhs-magnet-part", "actions");
                }
            },
            getResource(/** @type {Element} */ row) { return row.querySelector('.copy-to-clipboard[data-clipboard-text^="magnet:"]')?.getAttribute("data-clipboard-text") || row.querySelector('.magnet-name a[href^="magnet:"]')?.getAttribute("href") || ""; },
            getActionTarget: (/** @type {Element} */ row) => row.querySelector(".buttons"),
            actionTargetRequiresWrapper: () => false,
            getTitleTarget: (/** @type {Element} */ row) => row.querySelector(".name"), hasSubtitleTag: (/** @type {Element} */ row) => [...row.querySelectorAll(".tag")].some(tag => tag.textContent?.includes("字幕")),
        });
    }
    /** @param {string} html @param {string} baseUrl */
    parseActorMovies(html, baseUrl) {
        return this.parseActorMoviePage(html, baseUrl).items;
    }
    /** @param {string} html @param {string} baseUrl */
    parseActorMoviePage(html, baseUrl) {
        if (typeof html !== "string") throw new TypeError("JavDB actor page must be HTML text");
        const document = new DOMParser().parseFromString(html, "text/html"), challenge = document.querySelector("title")?.textContent ?? document.body?.textContent ?? "";
        if (/Just a moment|cf-chl-|Cloudflare/i.test(challenge)) throw new JhsError("CF_BLOCKED", "JavDB 需要通过 Cloudflare 验证");
        if (!document.querySelector(".movie-list,.empty-message")) throw new JhsError("PARSE_ERROR", "新作品检测-解析列表失败");
        const items = [...document.querySelectorAll(".movie-list .item")];
        const href = document.querySelector(".pagination-next[href]:not([disabled], [aria-disabled=true])")?.getAttribute("href");
        const next = href ? new URL(href, baseUrl) : null;
        if (next) {
            const current = new URL(baseUrl);
            if (!items.length || next.origin !== current.origin || next.username || next.password ||
                !/^\/actors\/[\w-]+\/?$/u.test(next.pathname) || next.pathname.replace(/\/$/u, "") !== current.pathname.replace(/\/$/u, "") ||
                Number(next.searchParams.get("page")) <= Number(current.searchParams.get("page") || 1) ||
                !Number.isSafeInteger(Number(next.searchParams.get("page")))) {
                throw new JhsError("PARSE_ERROR", "演员作品下一页地址无效");
            }
            next.searchParams.set("t", "d");
            next.hash = "";
        }
        return Object.freeze({ nextUrl: next?.href ?? null, items: Object.freeze(items.map((item) => {
            const titleNode = item.querySelector(".video-title"), rawCarNum = titleNode?.querySelector("strong")?.textContent?.trim() ?? "";
            const numbers = [...item.querySelectorAll(".video-title strong, .video-number")].map(element => element.textContent);
            const rawCover = item.querySelector("img")?.getAttribute("src") ?? "", href = item.querySelector("a[href]")?.getAttribute("href") ?? "";
            const identity = resolveJavDbMovieIdentity(numbers, href, { baseUrl });
            const scoreText = item.querySelector(".score .value, .score")?.textContent?.trim() ?? "", countText = item.querySelector(".score .count, .meta .count")?.textContent?.trim() ?? "";
            return Object.freeze({
                ...identity, title: (titleNode?.textContent ?? "").replace(rawCarNum, "").trim(),
                coverUrl: rawCover ? new URL(rawCover, baseUrl).href.replace("thumbs", "covers") : null,
                url: href ? new URL(href, baseUrl).href : null, publishTime: item.querySelector(".meta")?.textContent?.trim() || null,
                score: Number.parseFloat(scoreText) || 0, voteCount: Number.parseInt(countText.replace(/[^\d]/g, "")) || 0,
            });
        })) });
    }
    /** @param {string} html @param {string} baseUrl @param {{allowEmptySearch?: boolean}} [options] */
    parseActorCollection(html, baseUrl, options = {}) {
        if (typeof html !== "string") throw new TypeError("JavDB actor collection must be HTML text");
        const document = new DOMParser().parseFromString(html, "text/html"), challenge = document.querySelector("title")?.textContent ?? document.body?.textContent ?? "";
        if (/Just a moment|cf-chl-|Cloudflare/i.test(challenge)) return Object.freeze({ state: "challenge", isEmpty: false, actors: Object.freeze([]), nextUrl: null });
        const container = document.querySelector("#actors");
        if (!container) {
            if (options.allowEmptySearch) {
                const bodyText = document.querySelector("main, section, .container")?.textContent ?? "";
                if (document.querySelector(".empty-message") || /沒有找到|没有找到|暫無|暂无|No result/iu.test(bodyText)) {
                    return Object.freeze({ state: "valid", isEmpty: true, actors: Object.freeze([]), nextUrl: null });
                }
            }
            return Object.freeze({ state: "invalid", isEmpty: false, actors: Object.freeze([]), nextUrl: null });
        }
        try {
            const boxes = [...container.querySelectorAll(".actor-box")], actors = boxes.map((box) => {
                const anchor = box.querySelector("a[title][href]"), title = anchor?.getAttribute("title") ?? "", href = anchor?.getAttribute("href") ?? "";
                const avatarSrc = anchor?.querySelector("img")?.getAttribute("src") ?? "", allName = title.split(",").map((name) => name.trim()).filter(Boolean), actorUrl = new URL(href, baseUrl), starId = actorUrl.pathname.split("/").filter(Boolean).pop() ?? "";
                if (!starId || !allName.length) throw new TypeError("演员卡身份字段无效");
                return Object.freeze({
                    starId, name: allName[0], allName: Object.freeze(allName), avatar: avatarSrc ? new URL(avatarSrc, baseUrl).href : null,
                    actressType: anchor?.querySelector(".info")?.textContent?.trim().includes("無碼") ? "uncensored" : "censored", lastCheckTime: null, lastUpdateTime: null,
                });
            });
            const nextHref = document.querySelector(".pagination-next")?.getAttribute("href"), nextUrl = nextHref ? new URL(nextHref, baseUrl).href : null;
            return Object.freeze({ state: "valid", isEmpty: boxes.length === 0, actors: Object.freeze(actors), nextUrl });
        } catch { return Object.freeze({ state: "invalid", isEmpty: false, actors: Object.freeze([]), nextUrl: null }); }
    }
    /** @param {string} html @param {string} baseUrl */
    parseActorSearch(html, baseUrl) {
        return this.parseActorCollection(html, baseUrl, { allowEmptySearch: true });
    }
}
