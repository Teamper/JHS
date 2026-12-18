// @ts-check
import { acquireButtonBusy } from "../../core/button-busy.js";
import { openOwnedDialog } from "../../core/dialog-shell.js";
import { observeDocumentElements } from "../../core/document-element-observer.js";

import { OneOneFiveMatchService } from "../../services/one-one-five-match-service.js";
import { create115RenamePreview } from "../../ui/detail/one115-rename-preview.js";
import { create115ScrapeDialog } from "../../ui/detail/one115-scrape-dialog.js";
import { assertArtworkUrl } from "../../core/movie-artwork.js";

import { PRODUCT_NAMES } from "../../core/product-names.js";

import { escapeHtml, normalizeCarNum } from "../../core/constants.js";
import { readListItem } from "../../core/list-item-reader.js";
import { mapLimit, parseBooleanSetting } from "../../core/feature-helpers.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { format115Size, normalize115Keyword, preview115Rename } from "./one-one-five-utils.js";

/** Own optional 115 file matching on supported list and detail surfaces. */
export class OneOneFiveMatchController {
    /** @param {{document: Document, window: Window & typeof globalThis, route: string, host: any, offline: any, match?: any, movieNfo?: any, movieArtwork?: any, settings: any, events: any, dialog: any, ui: any, notifications: any, scope: LifecycleScope, diagnostics: any}} options */
    constructor(options) {
        this.document = options.document;
        this.window = options.window;
        this.route = options.route;
        this.host = options.host;
        this.offline = options.offline;
        this.match = options.match ?? new OneOneFiveMatchService(options.offline);
        this.movieNfo = options.movieNfo ?? null;
        this.movieArtwork = options.movieArtwork ?? null;
        this.settings = options.settings;
        this.events = options.events;
        this.dialog = options.dialog;
        this.ui = options.ui;
        this.notifications = options.notifications;
        this.scope = options.scope;
        this.diagnostics = options.diagnostics;
        this.matchGeneration = 0;
        this.concurrency = 4;
        this.cacheMinutes = 60;
        this.lifecycleScope = null;
        this.releaseMatchScope = null;
        this.observer = null;
        this.unsubscribeItems = null;
        this.flushTimer = null;
        this.flushTimerCleanup = null;
        this.pendingCards = new Set();
        /** @type {LifecycleScope | null} */ this.renameScope = null;
        /** @type {LifecycleScope | null} */ this.scrapeScope = null;
        this.disposed = false;
        this.managedByFeature = true;
        this.runtimeStatus = "managed-feature";
    }

    getName() { return "OneOneFiveMatchPlugin"; }

    /** Compatibility accessor for old diagnostics and integrations during migration. @param {string} name */
    getRuntimeService(name) {
        const services = /** @type {Record<string, any>} */ ({
            host: this.host, offline: this.offline, settings: this.settings, events: this.events,
            dialog: this.dialog, scope: () => Promise.resolve(this.lifecycleScope ?? this.scope),
        });
        return services[name];
    }

    start() {
        this.scope.assertActive();
        this.scope.listen(this.settings, "settings.changed", (/** @type {any} */ event) => {
            const names = event.detail?.names;
            if (names?.some((/** @type {string} */ name) => ["enable115Match", "oneOneFiveConcurrency", "oneOneFiveCacheMinutes"].includes(name))) {
                void this.configureMatching().catch((error) => this.report("115 匹配设置更新失败", error));
            }
        });
        if (this.events?.on) this.scope.addCleanup(this.events.on("subtitle.uploaded", () => {
            this.match.clear();
            return this.configureMatching().catch(error => this.report("115 字幕状态刷新失败", error));
        }));
        this.scope.addCleanup(() => this.dispose());
        void this.configureMatching().catch((error) => this.report("115 匹配启动失败", error));
        return true;
    }

    async configureMatching() {
        const generation = ++this.matchGeneration;
        this.stopMatching();
        const enabled = parseBooleanSetting(this.settings.snapshot().enable115Match, false);
        if (!enabled || this.disposed || this.scope.disposed || generation !== this.matchGeneration) return;
        const scope = this.lifecycleScope = new LifecycleScope(`115-match:${generation}`);
        this.releaseMatchScope = this.scope.addCleanup(() => {
            if (this.lifecycleScope === scope) this.lifecycleScope = null;
            scope.dispose();
        });
        await this.mountMatching(scope);
    }

    stopMatching() {
        this.scrapeScope?.dispose();
        this.scrapeScope = null;
        this.releaseMatchScope?.();
        this.releaseMatchScope = null;
        this.lifecycleScope?.dispose();
        this.lifecycleScope = null;
        this.unsubscribeItems?.();
        this.unsubscribeItems = null;
        this.flushTimerCleanup?.();
        this.flushTimerCleanup = null;
        this.flushTimer = null;
        this.pendingCards.clear();
        this.observer?.disconnect();
        this.observer = null;
        for (const node of this.document.querySelectorAll(".jhs-115-match,.jhs-115-list-match")) node.remove();
        for (const card of this.document.querySelectorAll("[data-jhs115-observed],[data-jhs115-state]")) {
            card.removeAttribute("data-jhs115-observed");
            card.removeAttribute("data-jhs115-state");
        }
    }

    /** @param {LifecycleScope} scope */
    async mountMatching(scope) {
        if (scope.disposed || this.lifecycleScope !== scope) return;
        this.watchOwnedDetails(scope);
        if (this.route === "detail") await this.mountDetailMatching(scope);
        if (this.route === "list") await this.mountListMatching(scope);
    }

    /** @param {LifecycleScope} scope */
    watchOwnedDetails(scope) {
        const selector = ".jhs-fc2-workspace[data-jhs-movie-code]";
        /** @type {Map<Element, LifecycleScope>} */ const surfaces = new Map();
        const refresh = () => {
            for (const [root, owned] of surfaces) if (!root.isConnected) { owned.dispose(); surfaces.delete(root); }
            for (const root of this.document.querySelectorAll(selector)) {
                const summary = root.querySelector(".jhs-fc2-resource-stack");
                if (!summary || surfaces.has(root)) continue;
                const movie = { carNum: root.getAttribute("data-jhs-movie-code") };
                if (!normalize115Keyword(movie.carNum)) continue;
                const owned = new LifecycleScope("115-match:fc2");
                const release = scope.addCleanup(() => owned.dispose());
                owned.addCleanup(release);
                surfaces.set(root, owned);
                void this.mountDetailMatching(scope, null, { movie, summary, owned });
            }
        };
        refresh();
        observeDocumentElements(scope, this.document.body, refresh);
    }

    /** @param {LifecycleScope} scope @param {any} [continuation] @param {{movie: any, summary: Element, owned: LifecycleScope}} [surface] */
    async mountDetailMatching(scope, continuation = null, surface) {
        const movie = surface?.movie ?? this.host.readMovieRef(), carNum = movie?.carNum, keyword = normalize115Keyword(carNum);
        if (!keyword) return;
        const summary = surface?.summary ?? this.host.locateDetailSlots()?.summary;
        if (!summary) return;
        const owner = surface?.owned ?? scope;
        const current = () => this.isCurrent(scope) && !owner.disposed && summary.isConnected;
        const block = this.document.createElement("div");
        block.className = "panel-block jhs-115-match";
        const label = this.document.createElement("strong");
        label.textContent = `${PRODUCT_NAMES.one115} 匹配：`;
        block.append(label, this.document.createTextNode("匹配中"));
        const previous = summary.querySelector(":scope > .jhs-115-match");
        const restoreFocus = previous?.contains(this.document.activeElement);
        previous?.remove();
        summary.append(block);
        try {
            const cacheMinutes = this.readCacheMinutes();
            const result = await this.match.matchMovie(movie, { scope: owner, ttlMs: cacheMinutes * 60_000, continuation });
            if (!current()) return;
            const matches = result.matches;
            block.replaceChildren(label);
            if (result.continuation) {
                const more = this.document.createElement("button");
                more.type = "button";
                more.className = "jhs-btn jhs-btn--secondary";
                more.textContent = "结果未完整 · 继续加载";
                more.addEventListener("click", () => {
                    if (current()) void this.mountDetailMatching(scope, result.continuation, surface);
                });
                block.append(more);
            } else if (!result.complete) {
                block.append(this.document.createTextNode("结果未完整 "));
                if (matches.length) block.append(this.createRetryButton(() => this.mountDetailMatching(scope, null, surface)));
            }
            if (!matches.length) {
                block.append(this.document.createTextNode(result.complete ? "未匹配 " : "尚未匹配 "), this.createRetryButton(() => this.mountDetailMatching(scope, null, surface)));
                return;
            }
            const renameSelected = this.document.createElement("button");
            renameSelected.type = "button";
            renameSelected.className = "jhs-btn jhs-btn--secondary";
            renameSelected.textContent = "预览与批量重命名";
            renameSelected.addEventListener("click", () => this.openRenamePreview(matches, carNum, renameSelected, owner));
            block.append(renameSelected);
            const hasVideoMatch = matches.some((/** @type {any} */ file) => !file?.isFolder && file?.isVideo !== false && /\.(mp4|mkv|avi|mov|flv|wmv|ts|m2ts|webm|m4v|mpg|mpeg|rmvb)$/i.test(String(file?.name || "")));
            if (hasVideoMatch && (this.movieNfo || this.movieArtwork)) {
                const scrapeButton = this.document.createElement("button");
                scrapeButton.type = "button";
                scrapeButton.className = "jhs-btn jhs-btn--secondary";
                scrapeButton.textContent = "整理刮削";
                scrapeButton.addEventListener("click", () => this.openScrapeDialog(movie, scrapeButton, owner));
                block.append(scrapeButton);
            }
            for (const match of matches) {
                const row = this.document.createElement("span");
                row.className = "jhs-115-match-row";
                row.dataset.jhs115FileId = match.fileId || "";
                const url = this.safePlayUrl(match);
                if (url) {
                    const link = this.document.createElement("a");
                    link.className = "jhs-btn jhs-btn--secondary jhs-115-match-filename";
                    link.href = url;
                    link.target = "_blank";
                    link.rel = "noopener noreferrer";
                    link.textContent = `${match.name}（${format115Size(match.size)}）`;
                    row.append(link);
                } else {
                    const unavailable = this.document.createElement("span");
                    unavailable.className = "jhs-115-match-filename";
                    unavailable.textContent = `${match.name}（${format115Size(match.size)}） · 不可播放`;
                    row.append(unavailable);
                }
                if (match.fileId) row.append(this.createRenameButton(match, carNum, owner));
                block.append(row);
            }
        } catch (error) {
            if (!current()) return;
            const needsLogin = (/** @type {{code?: string}} */ (error))?.code === "AUTH_REQUIRED";
            block.replaceChildren(label, this.document.createTextNode(needsLogin ? "匹配失败，请登录后重试 " : "匹配失败 "));
            if (needsLogin) {
                const login = this.document.createElement("a");
                login.className = "jhs-btn jhs-btn--ghost";
                login.href = this.offline.getIntegrationHomeUrl("one115");
                login.target = "_blank";
                login.rel = "noopener noreferrer";
                login.textContent = "去登录";
                block.append(login);
            }
            block.append(this.createRetryButton(() => this.mountDetailMatching(scope, null, surface)));
            this.report("115 匹配失败", error);
        } finally {
            if (restoreFocus && current() && this.document.activeElement === this.document.body) {
                /** @type {HTMLElement | null} */ (block.querySelector("button,a[href]") || null)?.focus({ preventScroll: true });
            }
        }
    }

    /** @param {LifecycleScope} scope */
    async mountListMatching(scope) {
        const root = this.host.locateListRoot?.();
        if (!root) return;
        const Observer = this.window.IntersectionObserver;
        if (typeof Observer !== "function") throw new Error("当前浏览器不支持 115 卡片懒匹配");
        this.concurrency = this.readConcurrency();
        this.cacheMinutes = this.readCacheMinutes();
        this.observer = new Observer((/** @type {IntersectionObserverEntry[]} */ entries) => {
            if (!this.isCurrent(scope)) return;
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                this.observer?.unobserve(entry.target);
                this.pendingCards.add(entry.target);
            }
            if (this.pendingCards.size) this.scheduleFlush(scope);
        }, { rootMargin: "200px" });
        this.registerCards([...root.querySelectorAll(".item")]);
        this.unsubscribeItems = this.events.on("list-items-added", (/** @type {any} */ payload) => this.registerCards(payload.items || []));
        scope.ownObserver(this.observer);
        scope.addCleanup(() => {
            this.unsubscribeItems?.();
            this.unsubscribeItems = null;
            this.flushTimerCleanup?.();
            this.flushTimerCleanup = null;
            this.flushTimer = null;
            this.pendingCards.clear();
        });
    }

    /** @param {Element[]} cards */
    registerCards(cards) {
        for (const card of cards) {
            if (!(card instanceof this.window.HTMLElement)) continue;
            const listCard = /** @type {HTMLElement} */ (card);
            if (listCard.dataset.jhs115Observed === "true" || listCard.dataset.jhs115State === "matched") continue;
            listCard.dataset.jhs115Observed = "true";
            this.observer?.observe(card);
        }
    }

    /** @param {LifecycleScope} scope */
    scheduleFlush(scope) {
        if (this.flushTimer || !this.isCurrent(scope)) return;
        this.flushTimer = setTimeout(() => {
            this.flushTimer = null;
            this.flushTimerCleanup?.();
            this.flushTimerCleanup = null;
            const cards = [...this.pendingCards];
            this.pendingCards.clear();
            void mapLimit(cards, this.concurrency, (card) => this.isCurrent(scope) ? this.matchCard(card, scope) : undefined);
        }, 50);
        this.flushTimerCleanup = scope.ownTimeout(this.flushTimer);
    }

    /** @param {Element} element @param {LifecycleScope} scope @param {boolean} [force] @param {any} [continuation] @param {HTMLElement} [trigger] */
    async matchCard(element, scope, force = false, continuation = null, trigger) {
        if (!this.isCurrent(scope)) return;
        const { carNum } = readListItem(element, this.ui.jquery);
        if (!carNum || element.getAttribute("data-jhs115-state") === "pending") return;
        const restoreFocus = trigger === this.document.activeElement;
        const release = trigger && acquireButtonBusy(trigger);
        if (trigger && !release) return;
        try {
            element.setAttribute("data-jhs115-state", "pending");
            const result = await this.match.matchMovie({ carNum }, { scope, ttlMs: this.cacheMinutes * 60_000, force, continuation });
            if (!this.isCurrent(scope) || !element.isConnected) return;
            const matches = result.matches;
            element.querySelector(".jhs-115-list-match")?.remove();
            const badge = this.document.createElement("button");
            badge.type = "button";
            badge.className = "jhs-btn jhs-btn--ghost jhs-115-list-match";
            if (result.continuation) badge.textContent = `结果未完整 · 已匹配${matches.length}个 · 继续加载`;
            else if (result.complete) badge.textContent = matches.length ? `匹配${matches.length}个` : "未匹配";
            else badge.textContent = matches.length ? `匹配${matches.length}个 · 结果未完整` : "结果未完整 · 重试";
            badge.addEventListener("click", (/** @type {MouseEvent} */ event) => {
                event.preventDefault();
                event.stopPropagation();
                if (!this.isCurrent(scope)) return;
                if (result.continuation) return void this.matchCard(element, scope, false, result.continuation, badge);
                if (!matches.length) return void this.matchCard(element, scope, true, null, badge);
                if (matches.length === 1) {
                    const url = this.safePlayUrl(matches[0]);
                    if (url) { this.window.open(url, "_blank", "noopener,noreferrer"); return; }
                }
                this.openMatchesDialog(carNum, matches);
            });
            element.querySelector(".video-title")?.prepend(badge);
            element.setAttribute("data-jhs115-state", "matched");
        } catch (error) {
            if (!this.isCurrent(scope) || !element.isConnected) return;
            element.setAttribute("data-jhs115-state", "failed");
            element.querySelector(".jhs-115-list-match")?.remove();
            const retry = this.document.createElement("button");
            retry.type = "button";
            retry.className = "jhs-btn jhs-btn--ghost jhs-115-list-match";
            retry.textContent = "失败·重试";
            retry.addEventListener("click", (/** @type {MouseEvent} */ event) => {
                event.preventDefault();
                event.stopPropagation();
                if (this.isCurrent(scope)) void this.matchCard(element, scope, true, null, retry);
            });
            element.querySelector(".video-title")?.prepend(retry);
            this.report("115 单卡匹配失败", error);
        } finally {
            release?.();
            if (restoreFocus && this.isCurrent(scope) && this.document.activeElement === this.document.body) {
                /** @type {HTMLButtonElement | null} */ (element.querySelector("button.jhs-115-list-match"))?.focus({ preventScroll: true });
            }
        }
    }

    /** @param {string} carNum @param {any[]} matches */
    openMatchesDialog(carNum, matches) {
        const links = matches.map((/** @type {any} */ match) => {
            const url = this.safePlayUrl(match);
            return url ? `<a class="jhs-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(match.name)}</a>` : `<span>${escapeHtml(match.name)} · 不可播放</span>`;
        }).join("<br>");
        this.dialog.open({ type: 1, title: `${carNum} ${PRODUCT_NAMES.one115} 匹配`, ui: { size: "md", body: "scroll" }, content: `<div class="jhs-dialog-content jhs-ui">${links}</div>` });
    }

    /** @param {any[]} matches @param {string} carNum @param {HTMLElement} trigger @param {LifecycleScope} parent */
    openRenamePreview(matches, carNum, trigger, parent) {
        if (this.renameScope || parent.disposed || !this.isCurrent(this.lifecycleScope)) return;
        const scope = this.renameScope = new LifecycleScope("115-rename-preview");
        scope.addCleanup(() => { this.renameScope = null; });
        const release = parent.addCleanup(() => scope.dispose());
        scope.addCleanup(release);
        const options = this.getRenameOptions(trigger);
        const view = create115RenamePreview({ document: this.document, records: matches.map(match => ({ ...match, nextName: preview115Rename(match.name, carNum, options) })) });
        let running = false;
        scope.listen(view.submit, "click", async () => {
            if (running) return;
            const selected = view.entries.filter(entry => entry.checkbox.checked && !entry.checkbox.disabled);
            if (!selected.length) { view.progress.textContent = "请勾选需要重命名的文件"; return; }
            running = true;
            view.submit.disabled = true;
            for (const entry of view.entries) entry.checkbox.disabled = true;
            let succeeded = 0, failed = 0;
            let accountId = selected[0].record.accountId;
            try {
                for (const entry of selected) {
                    if (scope.disposed) break;
                    const rename = this.match.reserveRename(entry.record, entry.record.nextName, scope, accountId);
                    if (!rename) {
                        failed++;
                        entry.status.textContent = "该文件正在重命名，请稍后重试";
                        continue;
                    }
                    entry.status.textContent = "处理中";
                    try {
                        const result = await rename.execute();
                        accountId = result.accountId;
                        if (scope.disposed) break;
                        entry.status.textContent = "成功";
                        entry.checkbox.dataset.done = "1";
                        succeeded++;
                        const original = matches.find(match => match.fileId === entry.record.fileId);
                        if (original) original.name = entry.record.nextName;
                        this.updateMatchedName(entry.record, entry.record.nextName);
                    } catch (error) {
                        if (scope.disposed) break;
                        failed++;
                        const code = /** @type {any} */ (error)?.code;
                        const authRequired = ["AUTH_REQUIRED", "LOGIN_REQUIRED"].includes(code);
                        entry.status.textContent = authRequired || code === "CONTENT_REJECTED" ? "请核对 115 账号后重新匹配" : "重命名失败，请重试";
                        this.report("115 批量重命名失败", error);
                        if (authRequired) break;
                    }
                }
            } finally {
                running = false;
                if (!scope.disposed) {
                    view.progress.textContent = `成功 ${succeeded} · 失败 ${failed} · 未开始 ${selected.length - succeeded - failed}`;
                    for (const entry of view.entries) entry.checkbox.disabled = !entry.eligible || entry.checkbox.dataset.done === "1";
                    view.sync();
                }
            }
        });
        scope.addCleanup(() => { if (trigger.isConnected) trigger.focus({ preventScroll: true }); });
        view.root.style.display = "none";
        this.document.body.append(view.root);
        try {
            openOwnedDialog(this.dialog, scope, { root: view.root, type: 1, title: `${carNum} 115 重命名预览`, content: this.ui.jquery(view.root), area: this.ui.getResponsiveArea(["70%", "76%"]), scrollbar: false, ui: { body: "scroll" },
            });
        } catch (error) { scope.dispose(); this.report("115 重命名预览失败", error); }
    }

    /** @param {string | null | undefined} raw */
    resolveDetailImageUrl(raw) {
        if (!raw) return "";
        try {
            const base = this.window.location?.href || this.document.baseURI || undefined;
            const resolved = base ? new URL(raw, base).href : new URL(raw).href;
            return assertArtworkUrl(resolved).href;
        } catch {
            return "";
        }
    }

    /** Non-invasively read metadata already rendered on the current detail surface. @param {HTMLElement} trigger */
    readDetailPageMetadata(trigger) {
        /** @type {Record<string, any>} */ const pageMetadata = {};
        const fc2 = trigger.closest(".jhs-fc2-workspace");
        if (fc2) {
            const title = fc2.querySelector(".jhs-fc2-title .current-title")?.textContent?.trim() || fc2.querySelector(".jhs-fc2-title")?.textContent?.trim() || "";
            const actors = [...fc2.querySelectorAll(".jhs-fc2-actor")].map(el => el.textContent?.trim() || "").filter(Boolean);
            const coverUrl = this.resolveDetailImageUrl(fc2.querySelector(".jhs-fc2-preview img")?.getAttribute("src"));
            const source = fc2.getAttribute("data-jhs-fc2-source");
            if (title) pageMetadata.title = title;
            if (actors.length) pageMetadata.actors = actors;
            if (coverUrl) pageMetadata.coverUrl = coverUrl;
            if (source && /^[\w-]+$/.test(source)) pageMetadata.providerId = source;
            return pageMetadata;
        }

        const info = this.host.readMovieInfo?.();
        const title = info?.title?.trim() || this.document.querySelector(".video-detail .current-title, h2.title .current-title, .column-video-info h1, .container > h3, .container > .row > h3")?.textContent?.trim() || "";
        const originalTitle = this.document.querySelector(".origin-title")?.textContent?.trim() || "";
        let releaseDate = info?.publishTime?.match(/\d{4}-\d{2}-\d{2}/)?.[0] || "";
        const hostActors = this.host.readMovieActors?.()?.actors?.map((/** @type {any} */ actor) => actor?.name?.trim()).filter(Boolean) || [];
        const fallbackActors = [info?.actress, info?.actors].filter(Boolean).flatMap(value => String(value).split(/\s+/).filter(Boolean));
        const actors = hostActors.length ? hostActors : fallbackActors;

        let studio = "", series = "";
        /** @type {number | null} */ let durationMinutes = null;
        /** @type {string[]} */ const genres = [];
        for (const block of this.document.querySelectorAll(".movie-panel-info .panel-block")) {
            const label = block.querySelector("strong, .label")?.textContent?.trim() || "";
            const valueEl = block.querySelector(".value");
            const value = valueEl?.textContent?.trim() || "";
            if (!releaseDate && /日期|發行|发行|Released/i.test(label)) releaseDate = value.match(/\d{4}-\d{2}-\d{2}/)?.[0] || "";
            else if (!studio && /片商|製作|制作|發行商|发行商|Studio|Maker/i.test(label)) studio = value;
            else if (!series && /系列|Series/i.test(label)) series = value;
            else if (!durationMinutes && /時長|时长|Duration/i.test(label)) {
                const parsed = parseInt(value, 10);
                if (Number.isSafeInteger(parsed) && parsed > 0) durationMinutes = parsed;
            } else if (/類別|类别|Genre|Tags/i.test(label) && valueEl) {
                genres.push(...[...valueEl.querySelectorAll("a, .tag")].map(el => el.textContent?.trim() || "").filter(Boolean));
            }
        }
        for (const row of this.document.querySelectorAll(".row.movie .info p")) {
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

        const coverEl = this.document.querySelector("img.video-cover, .column-video-cover img, .bigImage img, a.bigImage img");
        const coverUrl = this.resolveDetailImageUrl(coverEl?.getAttribute("src") || this.document.querySelector("a.bigImage[href]")?.getAttribute("href"));
        if (title) pageMetadata.title = title;
        if (originalTitle) pageMetadata.originalTitle = originalTitle;
        if (releaseDate) pageMetadata.releaseDate = releaseDate;
        if (durationMinutes) pageMetadata.durationMinutes = durationMinutes;
        if (actors.length) pageMetadata.actors = actors;
        if (studio) pageMetadata.studio = studio;
        if (series) pageMetadata.series = series;
        if (genres.length) pageMetadata.genres = [...new Set(genres)];
        if (coverUrl) pageMetadata.coverUrl = coverUrl;
        if (typeof this.host.site === "string" && /^[\w-]+$/.test(this.host.site)) pageMetadata.providerId = this.host.site;
        return pageMetadata;
    }

    /** @param {any} movie @param {HTMLElement} trigger @param {LifecycleScope} parent */
    openScrapeDialog(movie, trigger, parent) {
        if (!this.movieNfo && !this.movieArtwork) return;
        if (this.scrapeScope) {
            this.scrapeScope.dispose();
            this.scrapeScope = null;
        }
        if (parent.disposed || !this.isCurrent(this.lifecycleScope)) return;
        const scope = this.scrapeScope = new LifecycleScope("115-scrape-dialog");
        scope.addCleanup(() => { if (this.scrapeScope === scope) this.scrapeScope = null; });
        const release = parent.addCleanup(() => scope.dispose());
        scope.addCleanup(release);

        const pageMetadata = this.readDetailPageMetadata(trigger);
        const view = create115ScrapeDialog({
            document: this.document,
            scope,
            movie,
            pageMetadata,
            movieNfo: this.movieNfo,
            movieArtwork: this.movieArtwork,
            onError: (message, error) => this.report(message, error),
        });
        scope.addCleanup(() => { if (trigger.isConnected) trigger.focus({ preventScroll: true }); });
        view.root.style.display = "none";
        this.document.body.append(view.root);
        try {
            openOwnedDialog(this.dialog, scope, {
                root: view.root, type: 1, title: `${movie?.carNum || ""} 115 整理刮削`,
                content: this.ui.jquery(view.root), area: this.ui.getResponsiveArea(["72%", "82%"]),
                scrollbar: false, ui: { size: "lg", body: "scroll" },
            });
        } catch (error) { scope.dispose(); this.report("115 整理刮削弹窗打开失败", error); }
    }

    /** @param {any} match @param {string} nextName */
    updateMatchedName(match, nextName) {
        for (const row of this.document.querySelectorAll("[data-jhs115-file-id]")) {
            if (row.getAttribute("data-jhs115-file-id") !== match.fileId) continue;
            const label = row.querySelector(".jhs-115-match-filename");
            if (label) label.textContent = `${nextName}（${format115Size(match.size)}）${label.matches("a") ? "" : " · 不可播放"}`;
        }
    }

    /** @param {any} match @param {string} carNum @param {LifecycleScope} scope */
    createRenameButton(match, carNum, scope) {
        const button = this.document.createElement("button");
        button.type = "button";
        button.className = "jhs-btn jhs-btn--ghost jhs-115-rename";
        button.textContent = "重命名";
        button.addEventListener("click", () => this.renameWithPreview(button, match, carNum, scope));
        return button;
    }

    /** @param {HTMLElement} trigger */
    getRenameOptions(trigger) {
        const template = this.settings.snapshot().oneOneFiveRenameTemplate;
        if (!template || template === "${code}${suffix}") return {};
        const fc2 = trigger.closest(".jhs-fc2-workspace");
        if (fc2) return {
            template,
            title: fc2.querySelector(".jhs-fc2-title .current-title")?.textContent ?? "",
            actors: [...fc2.querySelectorAll(".jhs-fc2-actor")].map(actor => actor.textContent).join(" "),
        };
        const movie = this.host.readMovieInfo?.();
        return { template, title: movie?.title, actors: [movie?.actress, movie?.actors].filter(Boolean).join(" ") };
    }

    /** @param {HTMLElement} trigger @param {any} match @param {string} carNum @param {LifecycleScope} scope */
    renameWithPreview(trigger, match, carNum, scope) {
        const nextName = preview115Rename(match.name, carNum, this.getRenameOptions(trigger));
        if (nextName === match.name) return void this.notifications.info("名称已规范，无需修改");
        if (scope.disposed) return;
        const releaseButton = acquireButtonBusy(trigger);
        if (!releaseButton) return;
        const rename = this.match.reserveRename(match, nextName, scope);
        if (!rename) return releaseButton();
        const release = () => { rename.cancel(); releaseButton(); };
        let running = false;
        let closeOwned = () => {};
        try {
            const id = this.dialog.confirm(`重命名此文件？<br>${escapeHtml(match.name)}<br>→ ${escapeHtml(nextName)}`, {
                confirmText: "重命名", cancelText: "取消", end: () => closeOwned(),
            }, async (/** @type {number} */ index) => {
                running = true;
                try {
                    this.dialog.close(index);
                    if (scope.disposed || !trigger.isConnected) return;
                    await rename.execute();
                    if (!scope.disposed && trigger.isConnected) {
                        match.name = nextName;
                        this.updateMatchedName(match, nextName);
                        this.notifications.ok("已重命名");
                    }
                } catch (error) {
                    if (scope.disposed || !trigger.isConnected) return;
                    this.report("115 重命名失败", error);
                    const refreshMatch = ["AUTH_REQUIRED", "LOGIN_REQUIRED", "CONTENT_REJECTED"].includes(/** @type {any} */ (error)?.code);
                    this.notifications.error(refreshMatch ? "请核对 115 账号后重新匹配" : "重命名失败，请重试");
                } finally { release(); }
            });
            closeOwned = scope.addCleanup(() => {
                if (!running) release();
                if (scope.disposed) this.dialog.close(id);
            });
        } catch (error) {
            release();
            this.report("115 重命名确认打开失败", error);
            this.notifications.error("无法打开重命名确认，请重试");
        }
    }

    /** @param {() => Promise<void>} retry */
    createRetryButton(retry) {
        const button = this.document.createElement("button");
        button.type = "button";
        button.className = "jhs-btn jhs-btn--ghost";
        button.textContent = "重试";
        button.addEventListener("click", () => { this.match.clear(); void retry().catch(error => this.report("115 匹配重试失败", error)); });
        return button;
    }

    /** @param {any} match */
    safePlayUrl(match) {
        try {
            const url = new URL(this.offline.getPlayUrl("one115", match));
            return ["http:", "https:"].includes(url.protocol) ? url.href : null;
        } catch { return null; }
    }

    readConcurrency() {
        return Math.max(1, Math.min(10, Number(this.settings.snapshot().oneOneFiveConcurrency ?? 4) || 4));
    }

    readCacheMinutes() {
        return Math.max(1, Number(this.settings.snapshot().oneOneFiveCacheMinutes ?? 60) || 60);
    }

    /** @param {LifecycleScope | null} scope */
    isCurrent(scope) { return !this.disposed && !this.scope.disposed && !scope?.disposed && this.lifecycleScope === scope; }

    /** @param {string} message @param {unknown} error */
    report(message, error) {
        const text = error instanceof Error ? error.message : String(error);
        this.diagnostics?.recordError?.({ source: "one-one-five-match", featureId: "one-one-five", contributionId: "external-bridge.115-match", message: `${message}: ${text}` });
        this.notifications.debug(message, error);
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.matchGeneration += 1;
        this.stopMatching();
    }
}
