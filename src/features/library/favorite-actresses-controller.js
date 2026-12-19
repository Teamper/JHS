// @ts-check

import { cleanActressName, readCleanActorElementText } from "../../core/actress-measurements.js";
import { _ } from "../../core/constants.js";
import { resolveFavoriteActressHighlightStyle } from "../../core/favorite-actress-highlight.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { isAbortError } from "../../core/jhs-error.js";

const CONFIRM_SELECTOR = 'a[href*="/actors/"][href*="/uncollect"]';
const ACTOR_ACTION = /\/actors\/(\w+)\/(collect|uncollect)/u;
const HIGHLIGHT_TITLE = "已收藏演员，前往设置调整高亮";
const HIGHLIGHT_CLASS = "jhs-favorite-actress-highlight";

/** Own JavDB actress decoration and collection events while preserving the 6.5.1 storage contract. */
export class FavoriteActressesController {
    /** @param {{document: Document, location: {href: string, pathname: string}, hostAdapter: any, jquery: any, state: any, settings: any, styles: any, events?: any, scope: LifecycleScope, diagnostics: any, logger?: Pick<Console, "error" | "log">, isDetailPage: boolean, actressInfo?: Pick<import("../../services/actress-info-service.js").ActressInfoService, "collect" | "uncollect">, notifications?: {error: (message: string) => unknown}}} options */
    constructor(options) {
        this.document = options.document;
        this.location = options.location;
        this.hostAdapter = options.hostAdapter;
        this.$ = options.jquery;
        this.state = options.state;
        this.settings = options.settings;
        this.styles = options.styles;
        this.events = options.events ?? null;
        this.actressInfo = options.actressInfo;
        this.notifications = options.notifications;
        /** @type {LifecycleScope | null} */ this.inlineScope = null;
        this.releaseHighlightStyle = () => {};
        this.highlightGeneration = 0;
        this.scope = options.scope;
        this.diagnostics = options.diagnostics;
        this.logger = options.logger ?? console;
        this.isDetailPage = options.isDetailPage;
        this.highlightedAnchors = new Map();
        this.avatarStyles = new Map();
        this.avatarGeneration = 0;
        this.createdAvatar = null;
        this.disposed = false;
    }

    start() {
        this.scope.assertActive();
        this.bindConfirmationEvent();
        this.bindActorButtons();
        this.scope.listen(this.settings, "settings.changed", this.handleSettingsChanged);
        this.scheduleDecoration();
        this.scope.addCleanup(() => this.dispose());
    }

    bindConfirmationEvent() {
        if (typeof this.$ !== "function") return;
        const target = this.$(this.document);
        target.on("confirm:complete.jhsFavoriteActresses", CONFIRM_SELECTOR, (/** @type {any} */ event) => {
            const detail = event.detail ?? event.originalEvent?.detail;
            if (!detail?.[0]) return;
            const actorId = event.currentTarget?.getAttribute("href")?.match(ACTOR_ACTION)?.[1];
            if (actorId) void this.removeActorFromStorage(actorId).catch((error) => this.reportError(error));
        });
        this.scope.addCleanup(() => target.off(".jhsFavoriteActresses"));
    }

    bindActorButtons() {
        const collect = this.document.querySelector("#button-collect-actor");
        if (collect) this.scope.listen(collect, "click", () => { void this.collectActor(collect).catch((error) => this.reportError(error)); });
    }

    scheduleDecoration() {
        let active = true;
        const run = () => {
            if (!active || this.scope.disposed) return;
            void this.refreshDecoration().catch((error) => this.reportError(error));
        };
        const cancel = typeof globalThis.requestIdleCallback === "function"
            ? (() => { const id = globalThis.requestIdleCallback(run, { timeout: 1500 }); return () => globalThis.cancelIdleCallback?.(id); })()
            : (() => { const id = setTimeout(run, 100); return () => clearTimeout(id); })();
        this.scope.addCleanup(() => { active = false; cancel(); });
    }

    async refreshDecoration() {
        this.scope.assertActive();
        await this.highlightActress();
        if (!this.scope.disposed) await this.replaceActressAvatar();
    }

    async highlightActress() {
        if (!this.isDetailPage || this.disposed || this.scope.disposed) return;
        const generation = ++this.highlightGeneration;
        this.releaseHighlightStyle();
        this.releaseHighlightStyle = () => {};
        const { enabled, width, color } = resolveFavoriteActressHighlightStyle(this.settings.snapshot());
        if (!enabled) return this.clearHighlights();
        const inline = this.hostAdapter.site === "javdb" && Boolean(this.actressInfo);
        this.releaseHighlightStyle = this.styles.register("jhs-favorite-actresses-feature", `
            :root a.${HIGHLIGHT_CLASS}.highlighted {
                display:inline-block; box-sizing:border-box; max-width:100%; vertical-align:middle;
                padding:0 var(--jhs-space-1); border:${width}px solid ${color}; border-radius:var(--jhs-radius-sm);
                line-height:var(--jhs-line-height-tight); overflow-wrap:anywhere;
            }
            :root a.${HIGHLIGHT_CLASS}.highlighted:hover { text-decoration:underline; }
            :root a.${HIGHLIGHT_CLASS}.highlighted:focus-visible { outline:2px solid var(--jhs-focus); outline-offset:2px; }
            .jhs-actor-collect-btn{min-width:24px;min-height:24px;margin-inline:3px 5px;padding:0;color:var(--jhs-text-muted);background:var(--jhs-surface);border:1px solid var(--jhs-border);border-radius:var(--jhs-radius-sm);cursor:pointer;vertical-align:middle}
            .jhs-actor-collect-btn[aria-pressed=true]{color:var(--jhs-accent-text);background:var(--jhs-accent-tint)}
            .jhs-actor-collect-btn[aria-busy=true]{cursor:wait}
            .jhs-actor-collect-btn:focus-visible{outline:2px solid var(--jhs-accent-text);outline-offset:2px}`);
        const actresses = await this.state.getFavoriteActressList();
        if (this.disposed || this.scope.disposed || generation !== this.highlightGeneration) return;
        const names = new Set(actresses.flatMap((/** @type {any} */ actress) => [actress.name, ...(Array.isArray(actress.allName) ? actress.allName : [])]).filter(Boolean));
        const starIds = new Set(actresses.map((/** @type {{starId?: unknown}} */ actress) => String(actress.starId || "").trim()).filter(Boolean));
        const view = this.document.defaultView;
        if (!view) return;
        this.clearHighlights();
        const scope = inline ? this.inlineScope = new LifecycleScope("detail-actress-buttons") : null;
        for (const actor of this.hostAdapter.readMovieActors().actors) {
            if (actor.role !== "actress") continue;
            const anchor = actor.link;
            if (!(anchor instanceof view.HTMLAnchorElement)) continue;
            const starId = actor.starId;
            const collected = this.hostAdapter.site === "javbus" ? names.has(actor.name) : Boolean(starId && starIds.has(starId));
            this.setAnchorHighlight(anchor, collected);
            if (scope && starId && actor.name) this.addInlineToggle(anchor, { starId, name: actor.name }, collected, scope);
        }
    }

    /** @param {HTMLAnchorElement} anchor @param {boolean} collected */
    setAnchorHighlight(anchor, collected) {
        if (collected) {
            if (!this.highlightedAnchors.has(anchor)) this.highlightedAnchors.set(anchor, anchor.getAttribute("title"));
            anchor.classList.add("highlighted", HIGHLIGHT_CLASS);
            anchor.setAttribute("title", HIGHLIGHT_TITLE);
        } else if (this.highlightedAnchors.has(anchor)) {
            const title = this.highlightedAnchors.get(anchor);
            anchor.classList.remove("highlighted", HIGHLIGHT_CLASS);
            if (anchor.getAttribute("title") === HIGHLIGHT_TITLE) {
                if (title === null) anchor.removeAttribute("title");
                else anchor.setAttribute("title", title);
            }
            this.highlightedAnchors.delete(anchor);
        }
    }

    /** @param {HTMLAnchorElement} anchor @param {{starId: string, name: string}} actor @param {boolean} collected @param {LifecycleScope} scope */
    addInlineToggle(anchor, actor, collected, scope) {
        const service = this.actressInfo;
        const button = this.document.createElement("button");
        button.type = "button";
        button.className = "jhs-actor-collect-btn";
        button.setAttribute("aria-label", `收藏 ${actor.name}`);
        const render = () => {
            button.setAttribute("aria-pressed", String(collected));
            button.title = `${collected ? "取消收藏" : "收藏"} ${actor.name}`;
            button.textContent = collected ? "★" : "☆";
        };
        render();
        const marker = anchor.nextElementSibling;
        (marker?.matches(".female") ? marker : anchor).after(button);
        scope.addCleanup(() => button.remove());
        const active = () => !this.disposed && !this.scope.disposed && !scope.disposed;
        scope.listen(button, "click", async () => {
            if (!active() || !service || button.hasAttribute("aria-busy")) return;
            const csrfToken = this.document.querySelector('meta[name="csrf-token"]')?.getAttribute("content")?.trim();
            if (!csrfToken) { this.notifications?.error("请先登录 JavDB 网页"); return; }
            const ref = { actorId: actor.starId, baseUrl: new URL(this.location.href).origin, csrfToken };
            button.setAttribute("aria-busy", "true");
            try {
                const result = await service[collected ? "uncollect" : "collect"]("javdb", ref, { scope });
                if (!active()) return;
                if (!result.success) throw new Error("JavDB 未确认收藏操作");
                if (collected) await this.state.removeFavoriteActress(actor.starId);
                else await this.state.addFavoriteActressList([actor]);
                if (!active()) return;
                collected = !collected;
                this.setAnchorHighlight(anchor, collected);
                render();
                this.dispatchActressStateChanged(actor.starId);
            } catch (error) {
                if (active() && !isAbortError(error)) {
                    this.notifications?.error(/** @type {any} */ (error)?.code === "AUTH_REQUIRED" ? "请先登录 JavDB 网页" : "演员收藏操作失败，请重试");
                    this.reportError(error);
                }
            } finally {
                if (active()) button.removeAttribute("aria-busy");
            }
        });
    }

    clearHighlights() {
        this.inlineScope?.dispose();
        this.inlineScope = null;
        for (const anchor of this.highlightedAnchors.keys()) this.setAnchorHighlight(anchor, false);
    }

    async replaceActressAvatar() {
        const generation = ++this.avatarGeneration;
        const actorId = this.getActressId();
        if (!actorId) return this.restoreActressAvatar();
        const actress = (await this.state.getFavoriteActressList()).find((/** @type {{starId?: string}} */ item) => item.starId === actorId);
        if (this.disposed || this.scope.disposed || generation !== this.avatarGeneration) return;
        const avatarUrl = actress?.avatar && this.normalizeAvatarUrl(actress.avatar);
        if (!avatarUrl) return this.restoreActressAvatar();
        /** @type {HTMLElement | null} */ let avatar = this.document.querySelector(".avatar");
        if (!avatar) {
            const columns = this.document.querySelector(".section-columns");
            if (!columns) return;
            const wrapper = this.document.createElement("div");
            wrapper.className = "column actor-avatar jhs-favorite-actress-avatar";
            const image = this.document.createElement("div");
            image.className = "image";
            avatar = this.document.createElement("span");
            avatar.className = "avatar";
            image.append(avatar);
            wrapper.append(image);
            columns.prepend(wrapper);
            this.createdAvatar = wrapper;
        }
        const view = this.document.defaultView;
        if (!view) return;
        if (!this.avatarStyles.has(avatar)) {
            this.avatarStyles.set(avatar, {
                backgroundImage: avatar.style.backgroundImage,
                backgroundSize: avatar.style.backgroundSize,
                backgroundPosition: avatar.style.backgroundPosition,
                backgroundRepeat: avatar.style.backgroundRepeat,
            });
        }
        const nextBackground = `url("${avatarUrl}")`;
        if (view.getComputedStyle(avatar).backgroundImage.trim().toLowerCase() === nextBackground.trim().toLowerCase()) return;
        avatar.style.backgroundImage = nextBackground;
        avatar.style.backgroundSize = "cover";
        avatar.style.backgroundPosition = "top center";
        avatar.style.backgroundRepeat = "no-repeat";
    }

    /** @param {string} value */
    normalizeAvatarUrl(value) {
        try {
            const url = new URL(value, this.location.href);
            return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
        } catch {
            return null;
        }
    }

    getActressId() {
        return this.location.pathname.match(/\/actors\/([^/?]+)/u)?.[1] || null;
    }

    readFallbackActorProfile() {
        /** @type {string[]} */
        const names = [];
        const seen = new Set();
        let isUncensored = /uncensored/u.test(this.location?.pathname || "");
        const addFromText = (/** @type {string} */ raw) => {
            for (const part of raw.split(/[,，、]/u)) {
                const cleaned = cleanActressName(part);
                if (cleaned && !seen.has(cleaned)) {
                    seen.add(cleaned);
                    names.push(cleaned);
                }
            }
        };
        const actorName = this.document.querySelector(".actor-section-name");
        if (actorName) {
            const text = readCleanActorElementText(actorName);
            if (/無碼|无码/u.test(text)) isUncensored = true;
            addFromText(text);
        }
        for (const element of this.document.querySelectorAll(".section-meta")) {
            const text = readCleanActorElementText(element);
            if (text && !text.includes("影片")) {
                if (/無碼|无码/u.test(text)) isUncensored = true;
                addFromText(text);
            }
        }
        return names.length ? { starId: this.getActressId(), name: names[0], names, actressType: isUncensored ? "uncensored" : "censored" } : null;
    }

    /** @param {Element} button */
    async collectActor(button) {
        const profile = typeof this.hostAdapter?.readActorProfile === "function"
            ? this.hostAdapter.readActorProfile(this.document, this.location.href)
            : this.readFallbackActorProfile();
        const actorId = button.getAttribute("href")?.match(ACTOR_ACTION)?.[1] || profile?.starId || null;
        const allName = profile?.names?.length ? [...profile.names] : [];
        if (!allName.length) return this.logError("获取演员名称失败");
        if (!actorId) return this.logError("无法获取演员ID进行收藏操作。");
        const view = this.document.defaultView;
        if (!view) return;
        const backgroundImage = view.getComputedStyle(this.document.querySelector(".avatar") || this.document.body).backgroundImage;
        const avatar = backgroundImage.match(/^url\(["']?(.*?)["']?\)$/u)?.[1] || "";
        const name = allName[0];
        const actressType = profile?.actressType;
        const result = await this.state.addFavoriteActressList([{ starId: actorId, name, allName, avatar, ...(actressType ? { actressType } : {}) }]);
        if (result === 1) {
            this.log("log", `收藏演员成功: ${name} (ID: ${actorId})`);
            this.dispatchActressStateChanged(actorId);
            if (!this.scope.disposed) await this.refreshDecoration();
        } else this.log("log", `收藏演员失败: ${name} (ID: ${actorId})`);
    }

    /** @param {string} actorId */
    async removeActorFromStorage(actorId) {
        const removed = await this.state.removeFavoriteActress(actorId);
        if (!removed) return;
        this.log("log", "移除演员成功");
        this.dispatchActressStateChanged(actorId);
        if (!this.scope.disposed) await this.refreshDecoration();
    }

    /** @param {string} actorId */
    dispatchActressStateChanged(actorId) {
        if (this.scope.disposed) return;
        const normalizedId = String(actorId);
        void Promise.resolve(this.events?.emit?.("actress-changed", { starId: normalizedId })).catch(error => this.diagnostics?.recordError?.({ source: "favorite-actresses", message: "演员资料更新通知失败", error }));
        const CustomEventConstructor = this.document.defaultView?.CustomEvent;
        if (!CustomEventConstructor) return;
        this.document.dispatchEvent(new CustomEventConstructor("actress-state-changed", { detail: { starId: normalizedId } }));
    }

    /** @param {any} event */
    handleSettingsChanged = (event) => {
        if (!event.detail?.names?.some((/** @type {string} */ name) => ["enableFavoriteActresses", "highlightedTagNumber", "highlightedTagColor"].includes(name))) return;
        void this.highlightActress().catch((error) => this.reportError(error));
    };

    /** @param {unknown} error */
    reportError(error) {
        this.diagnostics?.recordError?.({ source: "favorite-actresses-feature", featureId: "library", contributionId: "library.favorite-actresses", message: error instanceof Error ? error.message : String(error) });
    }

    /** @param {string} message */
    logError(message) { this.log("error", message); }

    /** @param {"log"|"error"} level @param {string} message */
    log(level, message) {
        this.logger[level](message);
    }

    restoreActressAvatar() {
        for (const [avatar, styles] of this.avatarStyles) {
            avatar.style.backgroundImage = styles.backgroundImage;
            avatar.style.backgroundSize = styles.backgroundSize;
            avatar.style.backgroundPosition = styles.backgroundPosition;
            avatar.style.backgroundRepeat = styles.backgroundRepeat;
        }
        this.avatarStyles.clear();
        this.createdAvatar?.remove();
        this.createdAvatar = null;
    }
    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.highlightGeneration += 1;
        this.releaseHighlightStyle();
        this.clearHighlights();
        this.restoreActressAvatar();
    }
}
