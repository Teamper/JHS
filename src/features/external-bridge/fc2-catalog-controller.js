// @ts-check
import { mountPageJump } from "../../ui/table/page-jump.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";

import { PRODUCT_NAMES } from "../../core/product-names.js";

import { normalizeHttpUrl } from "../../core/feature-helpers.js";
import { classifyJavDbPage } from "../../core/site-context.js";
import { renderFc2Gallery, renderFc2State, renderFc2SummaryState } from "../../ui/detail/fc2-workspace-view.js";

/** @typedef {{ root: any, carNum: string, isAlive: () => boolean, initialMovie?: {title?: string, releaseDate?: string} }} Fc2DetailContext */
/** @typedef {{actors: Array<{name: string, url: string}>, seller?: {name: string, url?: string} | null}} Fc2ActressData */

/** Native owner for the 123AV FC2 catalog and the FC2 detail lookup capability. */
export class Fc2CatalogController {
    /** @param {{document: Document, window: Window, site: string, route: string, hostAdapter: any, movie: any, ui: any, notifications: any, diagnostics: any, scope: import("../../core/lifecycle-scope.js").LifecycleScope, processAddedItems?: (items: Element[]) => Promise<unknown> | unknown}} options */
    constructor(options) {
        this.document = options.document;
        this.window = options.window;
        this.site = options.site;
        this.route = options.route;
        this.hostAdapter = options.hostAdapter;
        this.movie = options.movie;
        this.ui = options.ui;
        this.notifications = options.notifications;
        this.diagnostics = options.diagnostics;
        this.scope = options.scope;
        this.processAddedItems = options.processAddedItems ?? null;
        this.jquery = this.ui.jquery;
        this.urlParams = new URLSearchParams(this.window.location.search);
        this.currentPage = Math.max(1, Number.parseInt(this.urlParams.get("page") || "1", 10) || 1);
        this.maxPage = null;
        this.keyword = this.urlParams.get("keyword") || "";
        this.queryGeneration = 0;
        /** @type {LifecycleScope | null} */ this.queryScope = null;
        /** @type {WeakMap<Fc2DetailContext, Fc2ActressData | null>} */ this.actressData = new WeakMap();
        this.started = false;
        this.categoryLink = null;
        this.catalogRoot = null;
        this.contentBox = null;
        this.heading = null;
        this.headingSnapshot = null;
        this.ownedHeading = false;
        this.controls = null;
        this.searchInput = null;
        this.pageBox = null;
        this.paginationList = null;
        this.namespace = ".jhsFc2Catalog";
        /** @type {Array<() => void>} */ this.listenerCleanups = [];
        this.managedByFeature = true;
        this.runtimeStatus = "managed-feature";
    }

    /** @returns {Promise<boolean>} */
    async start() {
        if (this.started || this.scope.disposed || this.site !== "javdb") return false;
        this.started = true;
        this.scope.addCleanup(() => this.dispose());
        this.mountCategoryLink();
        if (classifyJavDbPage(this.window.location).kind === "external-fc2-catalog") {
            this.mountCatalog();
            await this.query();
        }
        return true;
    }

    /** Resolve the JavDB movie associated with an FC2 number. @param {string} carNum */
    async resolveMovieId(carNum) {
        const movie = await this.movie.resolve({ carNum }, { scope: this.scope });
        return movie?.movieId || null;
    }

    mountCategoryLink() {
        const categoryLink = this.document.querySelector('#navbar-menu-hero a[href^="/tags/fc2"]');
        if (!categoryLink || this.document.querySelector("#jhs-123av-nav")) return;
        const link = this.document.createElement("a");
        link.id = "jhs-123av-nav";
        link.className = "navbar-item";
        link.href = "/tags/fc2?c10=1&jhs_source=123av";
        link.textContent = `${PRODUCT_NAMES.av123} · ${PRODUCT_NAMES.fc2} 片库`;
        categoryLink.after(link);
        this.categoryLink = link;
    }

    mountCatalog() {
        const container = this.hostAdapter.getListContainer?.();
        if (!container) throw new Error("JavDB 列表容器不可用");
        this.contentBox = container;
        const existingHeading = container.querySelector("h2.section-title");
        if (existingHeading) {
            this.heading = existingHeading;
            this.headingSnapshot = existingHeading.cloneNode(true);
            existingHeading.textContent = `${PRODUCT_NAMES.av123} · ${PRODUCT_NAMES.fc2} 片库`;
        } else {
            this.heading = this.document.createElement("h2");
            this.heading.className = "section-title";
            this.heading.textContent = `${PRODUCT_NAMES.av123} · ${PRODUCT_NAMES.fc2} 片库`;
            container.prepend(this.heading);
            this.ownedHeading = true;
        }
        const controls = this.controls = this.document.createElement("div");
        controls.className = "jhs-ui jhs-123av-search";
        this.searchInput = this.document.createElement("input");
        this.searchInput.id = "search-123av-keyword";
        this.searchInput.type = "text";
        this.searchInput.placeholder = `搜索 ${PRODUCT_NAMES.av123} ${PRODUCT_NAMES.fc2} 影片`;
        this.searchInput.className = "jhs-field";
        this.searchInput.value = this.keyword;
        const searchButton = this.createButton("搜索", "jhs-btn jhs-btn--primary");
        const clearButton = this.createButton("重置", "jhs-btn jhs-btn--secondary");
        controls.append(this.searchInput, searchButton, clearButton);
        this.heading.after(controls);

        this.catalogRoot = this.hostAdapter.createOwnedListRoot(["jhs-123av-list"]);
        this.hostAdapter.mountExternalFc2Catalog(this.catalogRoot);
        this.contentBox.querySelector(".empty-message")?.remove();
        this.contentBox.querySelector("#foldCategoryBtn")?.remove();
        this.pageBox = this.document.createElement("div");
        this.pageBox.className = "page-box";
        this.pageBox.setAttribute("data-jhs-catalog-pagination", "");
        const nav = this.document.createElement("nav");
        nav.className = "pagination";
        const previous = this.createButton("上一页", "jhs-btn pagination-previous");
        this.paginationList = this.document.createElement("ul");
        this.paginationList.className = "pagination-list";
        const next = this.createButton("下一页", "jhs-btn pagination-next");
        nav.append(previous, this.paginationList, next);
        this.pageBox.append(nav);
        this.contentBox.append(this.pageBox);
        const jump = mountPageJump(this.paginationList, this.currentPage, page => void this.changePage(page), this.scope);
        this.writeAddress(true);
        this.listen(this.window, "popstate", () => {
            const params = new URLSearchParams(this.window.location.search);
            this.currentPage = Math.max(1, Number.parseInt(params.get("page") || "1", 10) || 1);
            this.keyword = params.get("keyword") || "";
            if (this.searchInput) this.searchInput.value = this.keyword;
            void this.query();
        });
        this.scope.addCleanup(() => { this.queryScope?.dispose(); jump.remove(); });

        this.listen(searchButton, "click", () => void this.search());
        this.listen(this.searchInput, "keydown", (event) => {
            const keyEvent = /** @type {KeyboardEvent} */ (event);
            if (keyEvent.key === "Enter" && !keyEvent.isComposing) {
                keyEvent.preventDefault();
                void this.search();
            }
        });
        this.listen(clearButton, "click", () => void this.clearSearch());
        this.listen(previous, "click", (event) => {
            event.preventDefault();
            if (this.currentPage > 1) void this.changePage(this.currentPage - 1);
        });
        this.listen(next, "click", (event) => {
            event.preventDefault();
            if (this.currentPage < (this.maxPage ?? 0)) void this.changePage(this.currentPage + 1);
        });
        this.listen(this.paginationList, "click", (event) => {
            const target = /** @type {Element | null} */ (event.target);
            const button = target && typeof target.closest === "function" ? target.closest(".pagination-link") : null;
            if (!button || !this.paginationList?.contains(button)) return;
            event.preventDefault();
            const page = Number.parseInt(button.getAttribute("data-page") || "", 10);
            if (Number.isInteger(page) && page >= 1) void this.changePage(page);
        });
    }

    /** @param {EventTarget} target @param {string} type @param {EventListener} listener */
    listen(target, type, listener) { this.listenerCleanups.push(this.scope.listen(target, type, listener)); }

    /** @param {string} label @param {string} className */
    createButton(label, className) {
        const button = this.document.createElement("button");
        button.type = "button";
        button.className = className;
        button.textContent = label;
        return button;
    }

    async search() { await this.setSearch(this.searchInput?.value.trim() || ""); }

    async clearSearch() {
        if (this.searchInput) this.searchInput.value = "";
        await this.setSearch("");
    }

    /** @param {string} keyword */
    async setSearch(keyword) {
        if (keyword === this.keyword && this.currentPage === 1) return;
        this.keyword = keyword;
        this.maxPage = null;
        await this.changePage(1);
    }

    /** @param {number} page */
    async changePage(page) {
        this.currentPage = this.maxPage ? Math.min(page, this.maxPage) : page;
        this.writeAddress();
        await this.query();
    }

    writeAddress(replace = false) {
        const url = new URL(this.window.location.href);
        url.searchParams.set("page", String(this.currentPage));
        if (this.keyword) url.searchParams.set("keyword", this.keyword);
        else url.searchParams.delete("keyword");
        if (url.href !== this.window.location.href) this.window.history[replace ? "replaceState" : "pushState"]({}, "", url.href);
    }

    renderPagination() {
        if (!this.paginationList) return;
        const jump = this.paginationList.querySelector("#gemini-jump-page-control");
        for (const child of [...this.paginationList.children]) if (child !== jump) child.remove();
        const input = jump?.querySelector("input");
        if (input) input.value = String(Math.min(this.maxPage || this.currentPage + 1, this.currentPage + 1));
        const maxPage = this.maxPage ?? 1;
        let first = Math.max(1, this.currentPage - 2), last = Math.min(maxPage, this.currentPage + 2);
        if (this.currentPage <= 3) last = Math.min(6, maxPage);
        else if (this.currentPage >= maxPage - 2) first = Math.max(maxPage - 5, 1);
        if (first > 1) {
            this.appendPageButton(1);
            if (first > 2) this.appendEllipsis();
        }
        for (let page = first; page <= last; page += 1) this.appendPageButton(page, page === this.currentPage);
        if (last < maxPage) {
            if (last < maxPage - 1) this.appendEllipsis();
            this.appendPageButton(maxPage);
        }
    }

    /** @param {number} page @param {boolean} [current] */
    appendPageButton(page, current = false) {
        if (!this.paginationList) return;
        const item = this.document.createElement("li");
        const button = this.createButton(String(page), `jhs-btn pagination-link${current ? " is-current" : ""}`);
        button.setAttribute("data-page", String(page));
        if (current) button.setAttribute("aria-current", "page");
        item.append(button);
        this.paginationList.insertBefore(item, this.paginationList.querySelector("#gemini-jump-page-control"));
    }

    appendEllipsis() {
        if (!this.paginationList) return;
        const item = this.document.createElement("li");
        const span = this.document.createElement("span");
        span.className = "pagination-ellipsis";
        span.textContent = "…";
        item.append(span);
        this.paginationList.insertBefore(item, this.paginationList.querySelector("#gemini-jump-page-control"));
    }

    /** @returns {Promise<void>} */
    async query() {
        if (!this.catalogRoot || this.scope.disposed) return;
        const generation = ++this.queryGeneration;
        this.queryScope?.dispose();
        const scope = this.queryScope = new LifecycleScope("fc2-catalog-page");
        let loading = this.ui.loading();
        try {
            if (this.pageBox) this.pageBox.hidden = false;
            const result = await this.movie.catalog("av123", { page: this.currentPage, keyword: this.keyword }, { scope });
            if (this.scope.disposed || generation !== this.queryGeneration) return;
            const items = Array.isArray(result?.items) ? result.items : [];
            this.maxPage = Math.max(1, Number(result?.maxPage) || 1);
            if (this.currentPage > this.maxPage) {
                this.currentPage = this.maxPage;
                this.writeAddress(true);
                loading?.close?.();
                loading = null;
                return await this.query();
            }
            this.renderPagination();
            this.renderItems(items);
            if (!items.length) this.renderStatus("暂无匹配影片");
            if (this.processAddedItems) await this.processAddedItems([...this.catalogRoot.querySelectorAll(".item")]);
            await this.ui.smoothScrollToTop?.();
        } catch (error) {
            if (!this.scope.disposed && generation === this.queryGeneration) {
                this.diagnostics.recordError({ source: "fc2-catalog", featureId: "external-bridge", contributionId: "detail.fc2-lookup", message: error instanceof Error ? error.message : String(error) });
                this.renderStatus("123AV 列表加载失败", true);
            }
        } finally {
            loading?.close?.();
            scope.dispose();
            if (this.queryScope === scope) this.queryScope = null;
        }
    }

    /** @param {string} message */
    renderStatus(message, retry = false) {
        const status = this.document.createElement("div");
        status.className = "jhs-state";
        status.textContent = message;
        if (retry) {
            const button = this.createButton("重试", "jhs-btn jhs-btn--secondary");
            button.addEventListener("click", () => void this.query(), { once: true });
            status.append(button);
        }
        this.catalogRoot?.replaceChildren(status);
    }

    /** @param {Array<{url?: string, imageUrl?: string, title?: string, carNum?: string}>} items */
    renderItems(items) {
        if (!this.catalogRoot) return;
        const fragment = this.document.createDocumentFragment();
        for (const item of items) {
            const href = normalizeHttpUrl(item.url);
            if (!href) continue;
            const card = this.document.createElement("div");
            card.className = "item";
            card.setAttribute("data-jhs-fc2-source", "123av");
            const link = this.document.createElement("a");
            link.className = "box";
            link.href = href;
            link.title = String(item.title ?? "");
            const cover = this.document.createElement("div");
            cover.className = "cover";
            const imageUrl = normalizeHttpUrl(item.imageUrl);
            if (imageUrl) {
                const image = this.document.createElement("img");
                image.loading = "lazy";
                image.src = imageUrl;
                image.alt = "";
                cover.append(image);
            }
            const title = this.document.createElement("div");
            title.className = "video-title";
            const carNum = this.document.createElement("strong");
            carNum.textContent = String(item.carNum ?? "");
            title.append(carNum, this.document.createTextNode(` ${String(item.title ?? "")}`));
            const score = this.document.createElement("div"); score.className = "score";
            const meta = this.document.createElement("div"); meta.className = "meta";
            const toolbar = this.document.createElement("div"); toolbar.className = "jhs-toolbar";
            const tags = this.document.createElement("div"); tags.className = "tags";
            link.append(cover, title, score, meta, tags, toolbar);
            card.append(link);
            fragment.append(card);
        }
        this.catalogRoot.replaceChildren(fragment);
    }

    /** Load 123AV details into the active FC2 workspace. @param {Fc2DetailContext} context @param {string} url */
    async loadDetail(context, url) {
        const infoPromise = this.loadSummary(context, url);
        const imagesPromise = this.reloadImages(context);
        const actressPromise = this.getActressInfo(context.carNum).then((data) => {
            if (!context.isAlive()) return;
            this.actressData.set(context, data);
            this.renderCachedActress(context);
        }).catch((error) => {
            if (context.isAlive()) {
                this.actressData.set(context, null);
                this.renderCachedActress(context);
            }
            this.diagnostics.recordError({ source: "fc2-catalog", message: error instanceof Error ? error.message : String(error) });
        });
        await Promise.allSettled([infoPromise, imagesPromise, actressPromise]);
    }

    /** @param {Fc2DetailContext} context @param {string} url */
    async loadSummary(context, url) {
        const body = context.root.find('[data-jhs-role="summary-content"]');
        const status = renderFc2SummaryState(context, "加载中…");
        try {
            const info = await this.get123AvVideoInfo(context.carNum, url);
            if (!context.isAlive()) return null;
            this.render123AvSummary(context, info);
            return info;
        } catch (error) {
            if (context.isAlive()) renderFc2SummaryState(context, "影片信息加载失败，可重试补全详情", () => void this.loadSummary(context, url));
            this.diagnostics.recordError({ source: "fc2-catalog", message: error instanceof Error ? error.message : String(error) });
            return null;
        } finally {
            status.attr("aria-busy", "false");
            body.attr("aria-busy", "false");
        }
    }

    /** @param {Fc2DetailContext} context @param {{title: string, publishDate: string}} info */
    render123AvSummary(context, info) {
        const $ = this.jquery;
        const body = context.root.find('[data-jhs-role="summary-content"]').empty();
        const title = $('<h1 class="jhs-fc2-title"><strong class="current-title"></strong></h1>');
        title.find("strong").text(info.title || context.initialMovie?.title || "无标题");
        body.append(title, $('<div class="jhs-fc2-meta"></div>').append($('<span></span>').text(`番号：${context.carNum}`), $('<span></span>').text(`发行：${info.publishDate || context.initialMovie?.releaseDate || "未知"}`)), '<div class="jhs-fc2-actors" data-jhs-role="actors" aria-busy="true"><strong>主演：</strong><span role="status">加载中…</span></div>', '<div class="jhs-fc2-meta" data-jhs-role="seller"></div>', $('<span class="jhs-is-hidden" data-jhs-role="publish-time"></span>').text(info.publishDate || ""));
        this.renderCachedActress(context);
    }

    /** @param {string} carNum @param {string} url */
    async get123AvVideoInfo(carNum, url) {
        const detail = await this.movie.detail({ carNum, url, providerId: "av123" }, { scope: this.scope });
        return { title: detail?.title || "", publishDate: detail?.releaseDate || "", moviePoster: null };
    }

    /** @param {string} carNum */
    async getActressInfo(carNum) { return this.movie.people("fc2ppvdb", { carNum }, { scope: this.scope }); }

    /** @param {string} carNum */
    async getImgList(carNum) {
        const images = /** @type {Array<{url: string}>} */ (await this.movie.images("fc2content", { carNum }, { scope: this.scope }));
        return images.map((item) => item.url);
    }

    /** @param {Fc2DetailContext} context */
    async reloadImages(context) {
        try {
            const images = await this.getImgList(context.carNum);
            if (context.isAlive()) renderFc2Gallery(context, images, null);
        } catch {
            if (context.isAlive()) renderFc2State(context.root.find('[data-jhs-role="gallery-grid"]'), "剧照加载失败", () => void this.reloadImages(context));
        }
    }

    /** @param {Fc2DetailContext} context */
    renderCachedActress(context) {
        const host = context.root.find('[data-jhs-role="actors"]');
        const data = this.actressData.get(context);
        if (!host.length || data === undefined) return;
        if (data) this.render123AvActress(context, data);
        else host.attr("aria-busy", "false").find("span").text("演员信息加载失败");
    }

    /** @param {Fc2DetailContext} context @param {Fc2ActressData} data */
    render123AvActress(context, data) {
        const $ = this.jquery;
        const host = context.root.find('[data-jhs-role="actors"]').attr("aria-busy", "false").empty().append("<strong>主演：</strong>");
        if (data.actors.length) {
            for (const actor of data.actors) {
                const href = normalizeHttpUrl(actor.url, this.window.location.href);
                host.append(href ? $('<a></a>').addClass("jhs-fc2-actor").attr({ href, target: "_blank", rel: "noopener noreferrer" }).text(actor.name) : this.document.createTextNode(actor.name));
            }
        } else host.append($('<span></span>').text("暂无演员信息"));
        context.root.find('[data-jhs-role="actress-data"]').remove();
        context.root.find(".jhs-fc2-summary__body").append($('<span class="jhs-is-hidden" data-jhs-role="actress-data"></span>').text(data.actors.map((actor) => actor.name).join(" ")));
        if (data.seller) {
            const href = normalizeHttpUrl(data.seller.url, this.window.location.href);
            context.root.find('[data-jhs-role="seller"]').empty().append("卖家：", href ? $('<a></a>').attr({ href, target: "_blank", rel: "noopener noreferrer" }).text(data.seller.name) : this.document.createTextNode(data.seller.name));
        }
    }

    dispose() {
        this.queryGeneration += 1;
        for (const cleanup of this.listenerCleanups.splice(0).reverse()) cleanup();
        if (this.catalogRoot) {
            if (typeof this.hostAdapter.unmountExternalFc2Catalog === "function") this.hostAdapter.unmountExternalFc2Catalog(this.catalogRoot);
            else this.catalogRoot.remove();
        }
        this.pageBox?.remove();
        this.controls?.remove();
        if (this.heading && this.headingSnapshot && this.heading.parentNode) this.heading.replaceWith(this.headingSnapshot);
        else if (this.ownedHeading) this.heading?.remove();
        this.categoryLink?.remove();
        this.catalogRoot = null;
        this.pageBox = null;
        this.controls = null;
        this.heading = null;
        this.categoryLink = null;
        this.started = false;
    }

}
