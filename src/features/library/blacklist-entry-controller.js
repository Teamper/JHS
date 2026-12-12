// @ts-check
import { ACTRESS_SCAN_LOCK } from "../../core/site-context.js";

import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { buildFallbackCarUrl } from "../../core/feature-helpers.js";
import { escapeHtml } from "../../core/constants.js";
import { requestHostPage } from "../../core/host-page-request.js";

/** Own actor/tag blacklist entry, first-page capture and bounded pagination. */
export class BlacklistEntryController {
    /** @param {{document: Document, window: Window, location: Location, jquery: (value: any) => any, site: string, state: any, http: any, settings: any, dialog: any, ui: any, notifications: any, logger: any, scope: any, getSubjectInfo: () => any, parsePage: (page: any, name: string, starId: string, site: string) => any}} options */
    constructor(options) {
        this.document = options.document;
        this.window = options.window;
        this.location = options.location;
        this.$ = options.jquery;
        this.site = options.site;
        this.state = options.state;
        this.http = options.http;
        this.settings = options.settings;
        this.dialog = options.dialog;
        this.ui = options.ui;
        this.notifications = options.notifications;
        this.logger = options.logger;
        this.scope = options.scope;
        this.getSubjectInfo = options.getSubjectInfo;
        this.parsePage = options.parsePage;
        /** @type {LifecycleScope | null} */ this.scan = null;
        this.active = true;
    }

    /** @param {any} event */
    async addBlacklist(event) {
        this.assertActive();
        const position = { clientX: Number(event?.clientX) || 0, clientY: (Number(event?.clientY) || 0) + 80 };
        const info = this.getSubjectInfo();
        const added = (await this.state.getBlacklistMap()).has(info.starId);
        this.assertActive();
        const isTag = info.role === "虚拟演员";
        const subject = `${isTag ? "分类" : "该演员"} <span class="jhs-task-emphasis">${escapeHtml(isTag ? info.movieType : info.name)}</span>`;
        const url = new URL(this.location.href);
        const page = this.site === "javbus" ? url.pathname.split("/").filter(Boolean).at(-1) : url.searchParams.get("page");
        const message = added
            ? `${subject} 已在黑名单中，从当前页开始逐页补齐屏蔽？`
            : `屏蔽${subject}？<br/>仅处理当前页${!isTag && this.site === "javdb" ? "和已索引的作品" : ""}，可稍后补齐历史作品。`;
        this.ui.confirm(position, message + (Number(page) > 1 ? "<br/>当前不是第一页，将跳过之前的页面。" : ""), async () => {
            try {
                if (added) await this.filterActorVideo(info.name, info.starId, this.$(this.document));
                else await this.addCurrentPage(info);
            } catch (error) {
                if (!this.active || this.scope.disposed) return;
                this.logger.error("黑名单操作失败", error);
                this.notifications.error(added ? "补齐失败，已保存的屏蔽记录保留" : "屏蔽未完成，请重试");
            }
        }, { confirmText: added ? "补齐" : "屏蔽", tone: "danger" });
    }

    async addCurrentPage(info = this.getSubjectInfo()) {
        this.assertActive();
        const { starId, name, allName, role, movieType, blacklistUrl: url } = info;
        await this.state.addBlacklistItem({ starId, name, allName, role, movieType, url });
        this.assertActive();
        this.$("#addBlacklistBtn").addClass("jhs-btn--muted").removeClass("jhs-btn--filter")
            .attr("data-tip", "从当前页开始补齐历史作品").find("span").text("已加入黑名单");
        const { records } = this.parsePage(this.$(this.document), name, starId, this.site);
        if (this.site === "javdb" && role !== "虚拟演员") {
            const index = await this.state.getActressWorkIndex();
            this.assertActive();
            const current = new Set(records.map((/** @type {any} */ record) => record.carNum));
            for (const carNum of index?.actors[starId]?.works ?? []) {
                if (!current.has(carNum)) records.push({ carNum, url: buildFallbackCarUrl(carNum, this.location.origin), names: name, starId, actionType: "filter" });
            }
        }
        const { changed } = await this.state.batchSaveBlacklistCarList(records);
        this.assertActive();
        this.notifications.ok(`已加入黑名单，新增屏蔽 ${changed.length} 个番号。再次点击可补齐历史作品。`);
    }

    /** @param {string} name @param {string} starId @param {any} page @param {string} [site] */
    async filterActorVideo(name, starId, page, site = this.site) {
        this.assertActive();
        const locks = this.window.navigator?.locks;
        if (!locks?.request) return this.notifications.error("当前浏览器不支持后台任务互斥");
        return locks.request(ACTRESS_SCAN_LOCK, { ifAvailable: true }, async (lock) => {
            this.assertActive();
            if (!lock) return this.notifications.error("后台任务运行中，请稍后再试");
            const scan = new LifecycleScope("blacklist-history");
            this.scan = scan;
            const content = this.$('<div class="jhs-form-dialog"><div class="jhs-toolbar jhs-toolbar--between"><span role="status">正在补齐…</span><button type="button" class="jhs-btn jhs-btn--secondary">取消</button></div></div>');
            content.find("button").on("click", () => scan.dispose());
            let closed = false;
            const id = this.dialog.open({ type: 1, title: "补齐历史屏蔽", content, ui: { size: "form", body: "scroll" },
                end: () => { closed = true; scan.dispose(); } });
            try {
                const result = await this.scanPages(name, starId, page || this.$(this.document), site, scan, content.find("span"));
                scan.assertActive();
                this.notifications.ok(`${result.truncated ? "已达页数上限" : "补齐完成"} · ${result.pages} 页 · 新增屏蔽 ${result.processed} 个番号`);
                return result;
            } catch (error) {
                if (!scan.disposed) throw error;
                if (this.active && !this.scope.disposed) this.notifications.info("已取消补齐，已保存的屏蔽记录保留");
                return { cancelled: true };
            } finally {
                scan.dispose();
                this.scan = null;
                if (!closed) this.dialog.close(id);
                content.remove();
            }
        });
    }

    /** @param {string} name @param {string} starId @param {any} page @param {string} site @param {LifecycleScope} scan @param {any} progress */
    async scanPages(name, starId, page, site, scan, progress) {
        const delay = this.settings.snapshot().checkRequestSleep ?? 1000;
        let lastPageLink = this.location.href, processed = 0;
        const visited = new Set([lastPageLink]);
        for (let pages = 1; ; pages++) {
            scan.assertActive();
            const parsed = this.parsePage(page, name, starId, site);
            const { changed } = await this.state.batchSaveBlacklistCarList(parsed.records);
            scan.assertActive();
            processed += changed.length;
            progress.text(`已处理 ${pages} 页 · 新增屏蔽 ${processed} 个番号`);
            const next = parsed.nextPageLink && new URL(parsed.nextPageLink, lastPageLink).href;
            if (!next || visited.has(next)) return { pages, processed, lastPageLink };
            if (pages === 200) return { pages, processed, lastPageLink, truncated: true };
            visited.add(next);
            await new Promise(resolve => {
                const timer = setTimeout(() => release(), delay);
                const release = scan.addCleanup(() => { clearTimeout(timer); resolve(undefined); });
            });
            scan.assertActive();
            const html = await requestHostPage(this.http, next, scan);
            scan.assertActive();
            lastPageLink = next;
            page = this.$(this.parseDocument(html));
        }
    }

    /** Parse fetched markup into a detached document so the current page remains untouched. @param {string} html */
    parseDocument(html) {
        const Parser = /** @type {any} */ (this.window).DOMParser;
        if (!Parser) throw new Error("当前浏览器不支持演员列表页面解析");
        return new Parser().parseFromString(html, "text/html");
    }

    /** @param {string} name @param {string} starId @param {any} page @param {string} site */
    parseBlacklistFilterInfo(name, starId, page, site) {
        this.assertActive();
        return this.parsePage(page, name, starId, site);
    }

    assertActive() {
        if (!this.active || this.scope?.disposed) throw Object.assign(new Error("Blacklist entry is closed"), { name: "AbortError" });
    }

    dispose() { this.active = false; this.scan?.dispose(); }
}
