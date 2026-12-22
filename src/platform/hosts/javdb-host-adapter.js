// @ts-check
import { locateNativeDetailActions } from "../../core/native-detail-actions.js";
import { privacySelectors } from "../../contracts/privacy-targets.js";

import { classifyJavDbPage } from "../../core/site-context.js";
import {
    parseJavDbMovieActors,
    readJavDbMovieRef,
    readJavDbActorProfile,
    readJavDbMovieInfo,
    resolveJavDbListBoundary,
    locateJavDbDetailRoot,
    getJavDbDetailImageSequence,
    readJavDbDetailPreview,
    getJavDbDetailGalleryBoundaries,
    getJavDbDetailRecommendationBoundaries,
    isJavDbDetailRecommendationList,
    getJavDbDetailMediaRegion,
    locateJavDbNativeMagnets,
    parseJavDbActorMovies,
    parseJavDbActorMoviePage,
    parseJavDbActorCollection,
    parseJavDbActorSearch
} from "../../core/javdb-html-parser.js";

const JAVDB_ACTOR_PATH = /^\/actors\/([^/?#]+)/u;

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
    readMovieRef() { return readJavDbMovieRef(this.document, this.location.href); }
    /** @param {Document | Element} [root] @param {string} [baseUrl] */
    readActorProfile(root = this.document, baseUrl = this.location.href) { return readJavDbActorProfile(root, baseUrl); }
    /** @param {Document | Element} [root] @param {string} [baseUrl] */
    readMovieActors(root = this.document, baseUrl = this.location.href) {
        return parseJavDbMovieActors(root, baseUrl);
    }
    readMovieInfo() { return readJavDbMovieInfo(this.document, this.location.href); }
    /** Resolve native result ownership equally for live and fetched documents. @param {Document | Element} [sourceRoot] */
    resolveListBoundary(sourceRoot = this.document) { return resolveJavDbListBoundary(sourceRoot, { ownedListRoots: this.ownedListRoots }); }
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
    locateDetailRoot() { return locateJavDbDetailRoot(this.document); }
    /** Detail Feature compatibility behavior: only HTTP(S) metadata links are opened in a new tab. */
    locateDetailExternalLinks() { return [...(this.document.querySelectorAll(".video-meta-panel a") ?? [])]; }
    /** @returns {import("../../contracts/ports.js").NativeDetailMetadata} */
    readDetailMetadata() {
        const root = this.locateDetailRoot() ?? this.document;
        const title = root.querySelector(".current-title, .column-video-info h1")?.textContent?.trim() || "";
        const originalTitle = root.querySelector(".origin-title")?.textContent?.trim() || "";
        let releaseDate = "";
        let studio = "", series = "";
        /** @type {number | null} */ let durationMinutes = null;
        /** @type {string[]} */ const genres = [];
        for (const block of root.querySelectorAll(".movie-panel-info .panel-block")) {
            const label = block.querySelector("strong, .label")?.textContent?.trim() || "";
            const valueEl = block.querySelector(".value");
            const value = valueEl?.textContent?.trim() || "";
            if (!releaseDate && /日期|發行|发行|Released/i.test(label) && !/發行商|发行商/.test(label)) releaseDate = value.match(/\d{4}-\d{2}-\d{2}/)?.[0] || "";
            else if (!studio && /片商|製作|制作|發行商|发行商|Studio|Maker/i.test(label)) studio = value;
            else if (!series && /系列|Series/i.test(label)) series = value;
            else if (!durationMinutes && /時長|时长|Duration/i.test(label)) {
                const parsed = parseInt(value, 10);
                if (Number.isSafeInteger(parsed) && parsed > 0) durationMinutes = parsed;
            } else if (/類別|类别|Genre|Tags/i.test(label) && valueEl) {
                genres.push(...[...valueEl.querySelectorAll("a, .tag")].map(el => el.textContent?.trim() || "").filter(Boolean));
            }
        }
        const coverSource = root.querySelector("img.video-cover, .column-video-cover img")?.getAttribute("src") || "";
        return { title, originalTitle, releaseDate, studio, series, durationMinutes, genres, coverSource };
    }
    readDetailEntityLinks() {
        const root = this.locateDetailRoot() ?? this.document;
        return [...root.querySelectorAll(".movie-panel-info a[href]")].map(node => {
            const link = /** @type {HTMLAnchorElement} */ (node);
            return { href: link.href, name: link.textContent.trim() };
        });
    }
    /** @param {Element} root @returns {import("../../contracts/ports.js").DetailWorkspaceRegions} */
    locateDetailRegions(root) {
        const summary = root.querySelector(":scope > .video-meta-panel") ?? root.querySelector(":scope > .movie-panel-info");
        const galleries = new Set(this.getDetailGalleryBoundaries().map(boundary => boundary.region));
        return {
            summary,
            headings: [...root.querySelectorAll(":scope > h2")],
            galleries: [...galleries].filter(region => region.parentElement === root && region !== summary),
            actions: locateNativeDetailActions(summary),
        };
    }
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
    getDetailImageSequence() { return getJavDbDetailImageSequence(this.document, this.location.href); }
    /** Read the site's preview marker without treating its poster as a video source. */
    readDetailPreview() { return readJavDbDetailPreview(this.document); }
    getNativeGalleryRegion() { return this.locateDetailRoot()?.querySelector('.columns.preview, .preview-images') ?? null; }
    /** @param {Element} element */
    isDetailMediaBoundary(element) {
        const selector = '.tile-images,.preview-images,.movie-list,[data-jhs-native-gallery],[data-jhs-native-recommendations]';
        return element.matches(selector) || !!element.querySelector(selector);
    }
    /** Native media boundaries preserve the site's nodes and delegated actions. */
    getDetailGalleryBoundaries() { return getJavDbDetailGalleryBoundaries(this.document); }
    getDetailRecommendationBoundaries() { return getJavDbDetailRecommendationBoundaries(this.document, this.location.pathname); }
    /** Movie tiles share the gallery class but carry navigation and movie metadata. @param {Element} list */
    isDetailRecommendationList(list) { return isJavDbDetailRecommendationList(list); }
    /** Filter host insertions for the feature-owned title translator. @param {Element} element */
    isDetailRecommendationMutation(element) {
        const selector = '.tile-small,.movie-list,.tile-item,.item,.video-number,.video-title';
        return element.matches(selector) || !!element.querySelector(selector);
    }
    /** @param {Element} root @param {Element} node */
    detailMediaRegion(root,node) { return getJavDbDetailMediaRegion(root, node); }
    locateNativeMagnets() { return locateJavDbNativeMagnets(this.document); }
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
            getResource(/** @type {Element} */ row) {
                const copy = row.querySelector(".copy-to-clipboard[data-clipboard-text]")?.getAttribute("data-clipboard-text")?.trim();
                if (copy && /^(?:magnet|ed2k):/i.test(copy)) return copy;
                return row.querySelector('.magnet-name a:is([href^="magnet:" i], [href^="ed2k:" i]), .buttons a[href^="ed2k:" i]')?.getAttribute("href") || "";
            },
            getActionTarget: (/** @type {Element} */ row) => row.querySelector(".buttons"),
            actionTargetRequiresWrapper: () => false,
            getTitleTarget: (/** @type {Element} */ row) => row.querySelector(".name"), hasSubtitleTag: (/** @type {Element} */ row) => [...row.querySelectorAll(".tag")].some(tag => tag.textContent?.includes("字幕")),
        });
    }
    /** @param {string} html @param {string} baseUrl */
    parseActorMovies(html, baseUrl) { return parseJavDbActorMovies(html, baseUrl); }
    /** @param {string} html @param {string} baseUrl */
    parseActorMoviePage(html, baseUrl) { return parseJavDbActorMoviePage(html, baseUrl); }
    /** @param {string} html @param {string} baseUrl @param {{allowEmptySearch?: boolean}} [options] */
    parseActorCollection(html, baseUrl, options = {}) { return parseJavDbActorCollection(html, baseUrl, options); }
    /** @param {string} html @param {string} baseUrl */
    parseActorSearch(html, baseUrl) { return parseJavDbActorSearch(html, baseUrl); }
}
