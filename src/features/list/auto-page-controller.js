// @ts-check
import { PRIVACY_DOCUMENT_TITLE_ATTRIBUTE } from "../../contracts/privacy-targets.js";

import { isCardVisible } from "../../core/list-filters.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { readListItem } from "../../core/list-item-reader.js";
import { requestHostPage } from "../../core/host-page-request.js";
import { findReorderedListNodes } from "./list-dom-observer.js";

const EMPTY_PAGE_DELAY = 500;
const EMPTY_PAGE_LIMIT = 3;
const VISIBILITY_SETTLE_TIMEOUT = 1500;

export const AUTO_PAGE_STYLES = `
    .jhs-scroll { text-align:center; padding-top:var(--jhs-space-5); font-size:var(--jhs-font-size-md); }
    .jhs-scroll.waterfall-loading { color:var(--jhs-text); }
    .jhs-scroll.waterfall-error { color:var(--jhs-danger-text); }
    .jhs-scroll.waterfall-stopped { color:var(--jhs-warning-text); }
    .jhs-scroll__retry { display:inline-flex; margin-inline-start:var(--jhs-space-2); }
    .jhs-scroll.waterfall-no-more { color:var(--jhs-success-text); }
`;

/** Feature-owned waterfall pagination; all list access crosses injected capabilities. */
export class AutoPageController {
    /** @param {{hostAdapter: any, http: any, settings: any, list?: any, ui: {jquery: (value: any) => any}, eventBus?: any, scope: import("../../core/lifecycle-scope.js").LifecycleScope, document?: Document, window?: Window, logger?: any}} options */
    constructor(options) {
        this.hostAdapter = options.hostAdapter;
        this.http = options.http;
        this.settings = options.settings;
        this.list = options.list ?? null;
        this.ui = options.ui;
        this.eventBus = options.eventBus ?? null;
        this.scope = options.scope;
        this.document = options.document ?? options.hostAdapter?.document ?? globalThis.document;
        this.window = options.window ?? options.hostAdapter?.location?.window ?? globalThis.window;
        this.logger = options.logger ?? console;
        this.preloadDistance = 500;
        this.pagePositionsDirty = true;
        /** @type {Set<object>} */ this.hiddenPages = new Set();
        this.currentPage = this.getInitialPageNumber();
        this.loadedPage = this.currentPage;
        /** @type {Array<{page: number, top: number, url: string, items: Element[]}>} */ this.pageItems = [];
        /** @type {boolean} */ this.started = false;
        /** @type {import("../../core/lifecycle-scope.js").LifecycleScope | null} */ this.liveScope = null;
        /** @type {number} */ this.generation = 0;
        /** @type {HTMLElement | undefined} */ this.container = undefined;
        /** @type {HTMLDivElement | undefined} */ this.loader = undefined;
        /** @type {string | null} */ this.nextUrl = null;
        this.hasMore = false;
        this.isLoading = false;
        this.emptyPages = 0;
        /** @type {Element[] | null} */ this.pendingPageCards = null;
        /** @type {(() => void) | null} */ this.pageDelay = null;
        /** @type {(() => void) | null} */ this.releaseVisibilityTimer = null;
        /** @type {Element | null} */ this.knownCarContainer = null;
        /** @type {Set<string> | null} */ this.knownCarNums = null;
        /** @type {WeakSet<Element>} */ this.appendedCards = new WeakSet();
        const visibility = this.list?.getVisibilitySnapshot?.();
        /** @type {string | null} */ this.activeFilter = visibility?.filter ?? null;
        /** @type {number | null} */ this.visibleCount = visibility?.visible ?? null;
        this.mounted = false;
        this.disposed = false;
        this.settingsListener = null;
        this.unsubscribeItems = null;
        this.waterfallPromise = null;
    }

    async mount() {
        this.scope.assertActive();
        if (this.mounted || this.disposed) return false;
        this.mounted = true;
        this.scope.addCleanup(() => this.dispose());
        this.settingsListener = (/** @type {any} */ event) => {
            if (event.detail?.names?.includes("autoPage")) void this.reconfigure();
        };
        this.settings.addEventListener("settings.changed", this.settingsListener);
        this.scope.addCleanup(() => this.settings.removeEventListener("settings.changed", this.settingsListener));
        this.unsubscribeItems = this.eventBus?.on?.("list-items-added", (/** @type {any} */ payload) => {
            const pending = this.pendingPageCards;
            if (pending?.length && pending.every(card => !card.isConnected || card.getAttribute("data-jhs-processed") === "true" || payload?.items?.includes(card))) {
                this.finishPageVisibility();
            } else if (payload?.items?.length) this.checkLoad();
        }) ?? null;
        if (this.unsubscribeItems) this.scope.addCleanup(this.unsubscribeItems);
        this.unsubscribeVisibility = this.eventBus?.on?.("list-visibility-changed", (/** @type {any} */ snapshot) => this.onVisibilityChanged(snapshot)) ?? null;
        if (this.unsubscribeVisibility) this.scope.addCleanup(this.unsubscribeVisibility);
        await this.reconfigure();
        return !this.disposed && !this.scope.disposed;
    }

    /** Turns the live scroll/request scope on or off when the master setting changes. */
    reconfigure() {
        if (this.disposed || this.scope.disposed) return Promise.resolve(false);
        return this.settings.snapshot().autoPage === "no" ? (this.stop(), Promise.resolve(false)) : this.start();
    }

    start() {
        if (this.disposed || this.scope.disposed) return Promise.resolve(false);
        if (this.started) return this.waterfallPromise || Promise.resolve(true);
        this.started = true;
        this.liveScope?.dispose();
        this.liveScope = new LifecycleScope("autopage:live");
        this.generation++;
        const pending = this.waterfall().finally(() => { if (this.waterfallPromise === pending) this.waterfallPromise = null; });
        this.waterfallPromise = pending;
        return this.waterfallPromise;
    }

    /** Releases the live scope and invalidates all in-flight page responses. */
    stop() {
        this.started = false;
        this.generation++;
        this.liveScope?.dispose();
        this.liveScope = null;
        this.isLoading = false;
        this.clearPendingPageCards();
        this.pageDelay = null;
        this.emptyPages = 0;
        /** @type {Element | null} */ this.knownCarContainer = null;
        /** @type {Set<string> | null} */ this.knownCarNums = null;
        this.appendedCards = new WeakSet();
        this.loader?.remove();
        this.loader = undefined;
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        if (this.settingsListener) this.settings.removeEventListener("settings.changed", this.settingsListener);
        this.settingsListener = null;
        this.unsubscribeItems?.();
        this.unsubscribeItems = null;
        this.unsubscribeVisibility?.();
        this.unsubscribeVisibility = null;
        this.stop();
        this.container = undefined;
        /** @type {Element | null} */ this.knownCarContainer = null;
        /** @type {Set<string> | null} */ this.knownCarNums = null;
        this.pageItems = [];
        this.hiddenPages.clear();
        this.nextUrl = null;
        this.hasMore = false;
    }

    getInitialPageNumber() {
        const location = this.hostAdapter?.location ?? this.window?.location;
        const pathPage = this.hostAdapter?.site === "javbus" ? location?.pathname?.match(/\/(?:page|star\/[^/]+)\/(\d+)/) : null;
        const queryPage = this.hostAdapter?.site === "javdb" ? new URLSearchParams(location?.search ?? "").get("page") : null;
        const page = pathPage?.[1] ?? queryPage;
        return page && /^\d+$/.test(page) ? Number.parseInt(page, 10) : 1;
    }

    getSelector() { return this.hostAdapter.getListSelectors(); }

    async waterfall() {
        const scope = this.liveScope;
        const generation = this.generation;
        if (!scope || !this.isCurrent(generation, scope) || await this.shouldDisablePaging()) return;
        if (!this.isCurrent(generation, scope)) return;
        const selectors = this.getSelector();
        const container = /** @type {HTMLElement | null} */ (this.hostAdapter.resolveListBoundary ? this.hostAdapter.locateListRoot() : this.document.querySelector(selectors.boxSelector));
        if (!container || !container.parentNode) return this.log("error", "没有找到容器节点,停止瀑布流!");
        if (this.container !== container || !this.pageItems.length) {
            this.currentPage = this.getInitialPageNumber();
            this.loadedPage = this.currentPage;
            this.pageItems = [{ page: this.currentPage, top: 0, url: this.window.location.href, items: [...container.querySelectorAll(selectors.requestDomItemSelector)] }];
            const next = /** @type {HTMLAnchorElement | null} */ (this.hostAdapter.resolveListBoundary ? this.hostAdapter.resolveListBoundary()?.nextLink : this.document.querySelector(selectors.nextPageSelector));
            this.nextUrl = next?.href ?? null;
            this.hasMore = Boolean(this.nextUrl);
        }
        this.container = container;
        this.invalidatePagePositions();
        scope.listen(this.window, "resize", () => this.invalidatePagePositions());
        scope.listen(container, "load", () => this.invalidatePagePositions(), true);
        if (this.window.MutationObserver) {
            const itemSelector = selectors.requestDomItemSelector;
            const containsCard = (/** @type {Element} */ node, /** @type {string} */ selector) =>
                node.matches(selector) || Boolean(node.querySelector(selector));
            const observer = new this.window.MutationObserver((/** @type {MutationRecord[]} */ records) => {
                const moved = findReorderedListNodes(records, container);
                for (const record of records) {
                    if (record.type !== "childList" || /** @type {Element} */ (record.target).closest?.(itemSelector)) continue;
                    for (const node of record.addedNodes) {
                        if (node.nodeType !== 1 || moved.has(node)) continue;
                        const element = /** @type {Element} */ (node);
                        if (!this.appendedCards.delete(element) && containsCard(element, itemSelector)) this.knownCarNums = null;
                    }
                    // Removed cards no longer match selectors that include the list ancestor.
                    if ([...record.removedNodes].some(node => node.nodeType === 1 && !moved.has(node) && containsCard(/** @type {Element} */ (node), ".item"))) {
                        this.knownCarNums = null;
                    }
                }
                this.invalidatePagePositions();
            });
            observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
            scope.ownObserver(observer);
        }
        if (this.window.ResizeObserver) {
            let height = container.clientHeight;
            const observer = new this.window.ResizeObserver(() => {
                this.invalidatePagePositions();
                const current = container.clientHeight;
                const shrank = current < height;
                height = current;
                if (shrank) this.checkLoad();
            });
            observer.observe(container);
            scope.ownObserver(observer);
        }
        const loader = this.document.createElement("div");
        this.loader = loader;
        loader.className = "jhs-scroll";
        container.parentNode.insertBefore(loader, container.nextSibling);
        loader.addEventListener("click", () => {
            if (!loader.classList.contains("waterfall-error") || !this.isCurrent(generation, scope)) return;
            void this.loadNextPage().catch((/** @type {unknown} */ error) => this.log("error", "瀑布流重试失败", error));
        });
        let scheduled = false;
        scope.listen(this.window, "scroll", () => {
            if (scheduled) return;
            scheduled = true;
            this.window.requestAnimationFrame?.(() => {
                if (this.isCurrent(generation, scope)) { this.checkLoad(); this.checkScrollPosition(); }
                scheduled = false;
            }) ?? setTimeout(() => { if (this.isCurrent(generation, scope)) { this.checkLoad(); this.checkScrollPosition(); } scheduled = false; }, 0);
        });
        scope.ownTimeout(setTimeout(() => this.checkLoad(), 1000));
        if (!this.hasMore) this.setState("waterfall-no-more", "已经到底了");
    }

    /** @param {{filter: string, visible: number}} snapshot */
    onVisibilityChanged({ filter, visible }) {
        this.invalidatePagePositions();
        const filterChanged = filter !== this.activeFilter;
        const shouldLoad = filterChanged || (this.visibleCount !== null && visible < this.visibleCount);
        if (filterChanged) {
            this.emptyPages = 0;
            this.pageDelay?.();
            this.pageDelay = null;
            if (this.hasMore && this.loader?.classList.contains("waterfall-stopped")) this.setState("waterfall-loading", "");
        }
        this.activeFilter = filter;
        this.visibleCount = visible;
        if (shouldLoad) this.checkLoad();
    }

    clearPendingPageCards() {
        this.releaseVisibilityTimer?.();
        this.releaseVisibilityTimer = null;
        this.pendingPageCards = null;
    }

    finishPageVisibility() {
        const cards = this.pendingPageCards, scope = this.liveScope;
        this.clearPendingPageCards();
        if (!cards || !scope || scope.disposed || !this.hasMore) return;
        this.emptyPages = cards.some(card => card.isConnected && isCardVisible(card)) ? 0 : this.emptyPages + 1;
        if (this.emptyPages >= EMPTY_PAGE_LIMIT) {
            this.setState("waterfall-stopped", `连续 ${this.emptyPages} 页没有符合筛选的影片`);
            const button = this.document.createElement("button");
            button.type = "button";
            button.className = "jhs-btn jhs-btn--secondary jhs-scroll__retry";
            button.textContent = "继续加载";
            button.addEventListener("click", () => {
                this.emptyPages = 0;
                void this.loadNextPage().catch(error => this.log("error", "继续翻页失败", error));
            }, { once: true });
            this.loader?.append(button);
        } else if (this.emptyPages) {
            this.pageDelay = scope.ownTimeout(this.window.setTimeout(() => {
                this.pageDelay?.();
                this.pageDelay = null;
                this.checkLoad();
            }, EMPTY_PAGE_DELAY));
        } else this.checkLoad();
    }

    renderErrorState() {
        if (!this.loader) return;
        this.setState("waterfall-error", "加载失败");
        const button = this.document.createElement("button");
        button.type = "button";
        button.className = "jhs-btn jhs-btn--secondary jhs-scroll__retry";
        button.textContent = "点击重试";
        this.loader.append(" ", button);
    }

    async loadNextPage() {
        if (!this.started) return;
        if (this.settings.snapshot().autoPage === "no") return this.setState("waterfall-loading", "");
        if (this.isLoading || !this.nextUrl || !this.container) return;
        if (!this.list) {
            this.nextUrl = null;
            this.hasMore = false;
            return this.setState("waterfall-error", "列表功能已禁用，无法继续翻页");
        }
        this.isLoading = true;
        this.setState("waterfall-loading", "加载中…");
        const selectors = this.getSelector();
        const generation = this.generation;
        const scope = this.liveScope;
        const expectedContainer = this.container;
        try {
            if (!this.isCurrent(generation, scope)) return;
            const html = await requestHostPage(this.http, this.nextUrl, scope ?? undefined);
            if (!this.isCurrent(generation, scope)) return;
            this.log("log", "请求下一页内容:", this.nextUrl);
            const parsedDocument = new this.window.DOMParser().parseFromString(html, "text/html");
            const page = this.ui.jquery(parsedDocument);
            this.hostAdapter.removeListActorCards?.(parsedDocument);
            const boundary = this.hostAdapter.resolveListBoundary?.(parsedDocument);
            if (this.hostAdapter.resolveListBoundary && !boundary) throw new Error("下一页正式影片列表无法确定");
            const cards = boundary ? this.ui.jquery(boundary.root).children(".item") : page.find(selectors.requestDomItemSelector);
            const nextCarNums = this.readCarNumbers(cards);
            if (!this.knownCarNums || this.knownCarContainer !== this.container) {
                this.knownCarContainer = this.container;
                this.knownCarNums = new Set(this.readCarNumbers(this.hostAdapter.resolveListBoundary ? this.ui.jquery(this.container).children(".item") : this.ui.jquery(selectors.itemSelector)).filter(Boolean));
            }
            if (this.hasRepeatedCarNumbers(this.knownCarNums, nextCarNums)) {
                this.nextUrl = null;
                this.hasMore = false;
                return this.setState("waterfall-stopped", "下一页包含重复内容，已停止自动翻页");
            }
            if (!this.isCurrent(generation, scope)) return;
            const container = this.container;
            if (!container || container !== expectedContainer || !container.isConnected || (this.hostAdapter.resolveListBoundary && this.hostAdapter.locateListRoot() !== container)) return;
            const pageUrl = new URL(this.nextUrl, this.window.location.href).href;
            const pageTop = container.getBoundingClientRect().top + this.window.scrollY + container.scrollHeight;
            const addedCards = cards.toArray();
            this.pendingPageCards = addedCards;
            for (const card of addedCards) this.appendedCards.add(card);
            this.ui.jquery(container).append(cards);
            for (const carNum of nextCarNums) if (carNum) this.knownCarNums?.add(carNum);
            this.loadedPage++;
            this.pageItems.push({ page: this.loadedPage, top: pageTop, url: pageUrl, items: addedCards });
            this.invalidatePagePositions();
            const nextHref = boundary ? boundary.nextLink?.getAttribute("href") : page.find(selectors.nextPageSelector).first().attr("href");
            this.nextUrl = nextHref ? new URL(nextHref, pageUrl).href : null;
            this.hasMore = Boolean(this.nextUrl);
            if (this.hostAdapter.resolveListBoundary) {
                const currentPagination = this.hostAdapter.resolveListBoundary()?.pagination;
                if (currentPagination && boundary?.pagination) currentPagination.replaceWith(boundary.pagination);
                else currentPagination?.remove();
            } else this.ui.jquery(".pagination").replaceWith(page.find(".pagination"));
            this.setState("waterfall-loading", "");
            if (!this.hasMore) this.setState("waterfall-no-more", "已经到底了");
        } catch (error) {
            if (!this.isCurrent(generation, scope)) return;
            this.clearPendingPageCards();
            this.renderErrorState();
            this.log("error", "加载失败:", error);
        } finally {
            if (generation === this.generation) {
                this.isLoading = false;
                if (!this.isCurrent(generation, scope) || !this.hasMore) this.clearPendingPageCards();
                else if (!this.pendingPageCards?.length) this.finishPageVisibility();
                else if (scope) {
                    this.releaseVisibilityTimer = scope.ownTimeout(this.window.setTimeout(() => this.finishPageVisibility(), VISIBILITY_SETTLE_TIMEOUT));
                }
            }
        }
    }

    /** @param {any} collection */
    readCarNumbers(collection) {
        return collection.toArray().flatMap((/** @type {Element} */ element, /** @type {number} */ index) => {
            try { return [readListItem(this.ui.jquery(element)).carNum]; }
            catch (error) { this.log("error", "[AutoPage] 忽略番号无效的列表项", index, error); return []; }
        });
    }

    /** Stops only after two consecutive numbers repeat from the current page. */
    /** @param {string[] | Set<string>} current @param {string[]} next */
    hasRepeatedCarNumbers(current, next) {
        const existing = current instanceof Set ? current : new Set(current);
        if (!existing.size || !next.length) return false;
        let consecutive = 0;
        for (const carNum of next) {
            if (carNum && existing.has(carNum)) {
                if (++consecutive >= 2) return true;
            } else consecutive = 0;
        }
        return false;
    }

    invalidatePagePositions() { this.pagePositionsDirty = true; }

    /** Batch geometry reads only after layout/visibility changes; scrolling consumes numbers. */
    refreshPagePositions() {
        if (!this.pagePositionsDirty) return;
        this.pagePositionsDirty = false;
        this.hiddenPages.clear();
        const scrollY = this.window.scrollY;
        for (const [index, page] of this.pageItems.entries()) {
            if (!index) continue;
            const item = page.items.find(item => item.isConnected && item.getClientRects().length > 0);
            if (item) page.top = item.getBoundingClientRect().top + scrollY;
            else this.hiddenPages.add(page);
        }
    }

    checkScrollPosition() {
        this.refreshPagePositions();
        const scrollY = this.window.scrollY;
        for (let index = this.pageItems.length - 1; index >= 0; index--) {
            const page = this.pageItems[index];
            if (this.hiddenPages.has(page)) continue;
            if (scrollY >= page.top) {
                if (this.currentPage !== page.page) {
                    this.currentPage = page.page;
                    this.updatePageUrl(page.url);
                }
                break;
            }
        }
    }

    checkLoad() {
        if (!this.loader || !this.hasMore || this.pendingPageCards || this.pageDelay || this.loader.classList.contains("waterfall-error") || this.loader.classList.contains("waterfall-stopped")) return;
        if (this.loader.getBoundingClientRect().top < this.window.innerHeight + this.preloadDistance) {
            void this.loadNextPage().catch((/** @type {unknown} */ error) => this.log("error", "瀑布流自动加载失败", error));
        }
    }

    async shouldDisablePaging() {
        if (!this.window.isListPage) return true;
        if (this.settings.snapshot().autoPage === "no") return true;
        const url = this.window.location.href;
        return ["search?q", "/rankings/movies", "/rankings/playback", "/rankings/top", "/want_watch_videos", "/watched_videos", "jhs_source=123av"].some((part) => url.includes(part));
    }

    /** @param {string} url */
    updatePageUrl(url) {
        this.window.history.replaceState({}, "", url);
        if (this.hostAdapter.site === "javbus") {
            const root = this.document.documentElement, original = root.getAttribute(PRIVACY_DOCUMENT_TITLE_ATTRIBUTE);
            const next = (original ?? this.document.title).replace(/第\d+頁/, `第${this.currentPage}頁`);
            if (original === null) this.document.title = next;
            else root.setAttribute(PRIVACY_DOCUMENT_TITLE_ATTRIBUTE, next);
        }
    }

    /** @param {string} state @param {string} text */
    setState(state, text) {
        if (!this.loader) return;
        this.loader.className = `jhs-scroll ${state}`;
        this.loader.textContent = text;
    }

    /** @param {string} method @param {...any} args */
    log(method, ...args) { this.logger?.[method]?.(...args); }

    /** @param {number} generation @param {import("../../core/lifecycle-scope.js").LifecycleScope | null} scope */
    isCurrent(generation, scope) { return this.started && scope !== null && !scope.disposed && generation === this.generation && !this.scope.disposed; }
}
