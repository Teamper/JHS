// @ts-check

import { calcMagnetScore, getMagnetQualitySignals, magnetGrade } from "../../core/magnet-quality.js";
import { formatInspectionSize } from "./magnet-inspection-dialog.js";
import { sync115FolderAction } from "../common/one115-folder-action.js";

/** @param {Record<string, any> | null | undefined} inspection */
function formatInspectionSummary(inspection) {
    if (!inspection || typeof inspection !== "object") return "";
    const parts = [];
    if (typeof inspection.sizeBytes === "number" && Number.isFinite(inspection.sizeBytes) && inspection.sizeBytes >= 0) {
        parts.push(formatInspectionSize(inspection.sizeBytes));
    }
    const rawCount = Number(inspection.count);
    if (Number.isFinite(rawCount) && rawCount >= 0) {
        parts.push(`${Math.trunc(rawCount)} 文件`);
    }
    const imageCount = Array.isArray(inspection.screenshots) ? inspection.screenshots.length : 0;
    if (imageCount > 0) {
        parts.push(`${imageCount} 图`);
    }
    return parts.join(" · ");
}

/** @param {unknown} value */
export function magnetSizeBytes(value) {
    if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
    const match = String(value || "").trim().match(/^(\d+(?:\.\d+)?)\s*([KMGTPE]?)(I?B|BYTES?)(?=\s*(?:[,，]|$))/i);
    if (!match) return null;
    const power = " KMGTPE".indexOf(match[2].toUpperCase());
    return Number(match[1]) * (/^I/i.test(match[3]) ? 1024 : 1000) ** Math.max(0, power);
}

/** @param {Record<string, any>[]} records @param {string} sort @param {string[]} filters */
export function selectMagnetResults(records, sort = "quality", filters = []) {
    const selected = records.filter(record => {
        const signals = getMagnetQualitySignals(`${record.title || ""} ${record.resolution || ""}`, Boolean(record.hasSubtitle || record.hasSubtitleTag));
        return (!filters.includes("subtitle") || signals.subtitle)
            && (!filters.includes("4k") || signals.resolution === "4k" || signals.resolution === "2160p")
            && (!filters.includes("uncensored") || signals.uncensored);
    });
    const metric = (/** @type {Record<string, any>} */ record) => {
        if (sort.startsWith("size")) return magnetSizeBytes(record.size);
        if (sort === "date") { const time = Date.parse(record.date || ""); return Number.isFinite(time) ? time : null; }
        if (sort === "seeders") {
            if (record.seeders == null || String(record.seeders).trim() === "") return null;
            const count = Number(record.seeders);
            return Number.isSafeInteger(count) && count >= 0 ? count : null;
        }
        return record._score.total;
    };
    return selected.sort((left, right) => {
        const a = metric(left), b = metric(right);
        if (a === null) return b === null ? 0 : 1;
        if (b === null) return -1;
        return sort === "size-asc" ? a - b : b - a;
    });
}

/** Reconcile result rows without replacing focused controls. */
export class MagnetResultsView {
    /** @param {any} panel @param {(value: any) => any} jquery @param {{sort: string, filters: string[]}} [preferences] @param {{getCachedInspection?: ((magnetUrl: string) => Record<string, any> | null) | null}} [options] */
    constructor(panel, jquery, preferences = { sort: "quality", filters: [] }, options = {}) {
        this.jquery = jquery;
        this.panel = panel;
        /** @type {Record<string, any>[]} */ this.records = [];
        /** @type {Map<string, any>} */ this.rows = new Map();
        /** @type {Map<string, Record<string, any>>} */ this.inspections = new Map();
        /** @type {((record:any)=>string)|undefined} */ this.compareVersion = panel.data("compareVersion");
        this.getCachedInspection = options.getCachedInspection ?? null;
        this.root = jquery('<div class="jhs-magnet-view"></div>').appendTo(panel);
        const controls = jquery('<div class="jhs-toolbar jhs-magnet-controls"></div>').appendTo(this.root);
        this.sort = preferences.sort;
        this.offlineEnabled = true;
        this.folderEnabled = false;
        const sorting = jquery('<div role="group" aria-label="磁力排序"></div>').appendTo(controls);
        for (const [value, label] of [["quality", "质量"], ["seeders", "做种数"], ["date", "最新"], ["size-desc", "大小降序"], ["size-asc", "大小升序"]]) {
            jquery('<button type="button" class="jhs-btn jhs-btn--secondary"></button>').attr({ "data-sort": value, "aria-pressed": String(value === this.sort) }).text(label).appendTo(sorting);
        }
        for (const [value, label] of [["subtitle", "字幕"], ["4k", "4K"], ["uncensored", "无码/破解"]]) {
            const field = jquery("<label></label>").appendTo(controls);
            jquery('<input type="checkbox" class="jhs-checkbox">').val(value).prop("checked", preferences.filters.includes(value)).appendTo(field);
            field.append(panel[0].ownerDocument.createTextNode(label));
        }
        this.summary = jquery('<div class="magnet-query-status" role="status"></div>').appendTo(this.root);
        this.list = jquery('<div class="jhs-magnet-items"></div>').appendTo(this.root);
        controls.on("change", "input", () => this.render());
        sorting.on("click", "button", (/** @type {MouseEvent} */ event) => {
            this.sort = jquery(event.currentTarget).attr("data-sort");
            sorting.find("button").attr("aria-pressed", "false");
            jquery(event.currentTarget).attr("aria-pressed", "true");
            this.render();
        });
    }

    /** @param {Record<string, any>[]} records @param {boolean} [offlineEnabled] @param {boolean} [folderEnabled] */
    update(records, offlineEnabled = true, folderEnabled = false) {
        this.offlineEnabled = offlineEnabled;
        this.folderEnabled = folderEnabled;
        this.records = records.map(record => {
            const signals = getMagnetQualitySignals(`${record.title || ""} ${record.resolution || ""}`, Boolean(record.hasSubtitle || record.hasSubtitleTag));
            const base = calcMagnetScore({ ...record, resolution: signals.resolution || record.resolution, hasSubtitle: signals.subtitle });
            return { ...record, _score: { ...base, total: Math.max(0, Math.min(100, base.total + (record.customTagWeight || 0) + (record.filterPenalty || 0))) } };
        });
        this.render();
    }

    /** @param {boolean} enabled @param {boolean} [folderEnabled] */
    setOfflineEnabled(enabled, folderEnabled = false) {
        this.offlineEnabled = enabled;
        this.folderEnabled = folderEnabled;
        for (const button of this.list.find(".jhs-offline-btn").prop("hidden", !enabled).toArray()) sync115FolderAction(button, folderEnabled);
    }

    preferences() {
        return { sort: this.sort, filters: this.root.find('input:checked').map((/** @type {number} */ index, /** @type {HTMLInputElement} */ element) => element.value).get() };
    }

    /** @param {string} magnetUrl @param {Record<string, any> | null} inspection */
    updateInspection(magnetUrl, inspection) {
        if (!magnetUrl || !inspection) return;
        this.inspections.set(magnetUrl, inspection);
        for (const row of this.rows.values()) {
            if (row.data("jhsMagnetUrl") === magnetUrl) {
                this.renderRowInspection(row, magnetUrl);
            }
        }
    }

    /** @param {any} row @param {string} magnetUrl */
    renderRowInspection(row, magnetUrl) {
        const info = row.find(".magnet-info");
        if (!info.length) return;
        const inspection = this.inspections.get(magnetUrl) ?? this.getCachedInspection?.(magnetUrl) ?? null;
        const summary = formatInspectionSummary(inspection);
        let pill = info.find(".jhs-magnet-inspection-pill");
        if (!summary) {
            pill.remove();
            return;
        }
        if (!pill.length) {
            pill = this.jquery('<button type="button" class="jhs-pill jhs-pill--info jhs-pill--action jhs-magnet-inspection-pill" data-jhs-magnet-inspect></button>')
                .attr("title", "点击查看验车详情与截图")
                .appendTo(info);
        }
        pill.attr("data-magnet", magnetUrl).data("magnet", magnetUrl).text(summary);
    }

    /** @param {(record:any)=>string} compare */
    updateVersionNotes(compare) {
        this.compareVersion = compare;
        for (const row of this.rows.values()) this.versionNote(row, row.data("jhsVersionRecord"));
    }

    /** @param {any} row @param {any} record */
    versionNote(row, record) {
        if (!this.compareVersion || !record) return;
        const text = this.compareVersion(record);
        let note = row.find(".jhs-version-note");
        if (!text) return void note.remove();
        if (!note.length) note = this.jquery('<span class="jhs-version-note"></span>').appendTo(row.find(".magnet-info"));
        note.text(text);
    }

    render() {
        const { sort, filters } = this.preferences();
        const selected = selectMagnetResults(this.records, sort, filters);
        const keys = new Set();
        const focused = this.panel[0].ownerDocument.activeElement;
        const scrollTop = this.panel[0].scrollTop;
        for (const record of selected) {
            const key = record.infoHash || record.magnet;
            keys.add(key);
            let row = this.rows.get(key);
            if (!row) {
                row = this.jquery('<div class="magnet-result"><div class="magnet-title"><span class="magnet-score"></span> <a></a></div><div class="magnet-info"><span class="jhs-magnet-info-text"></span></div><div class="magnet-tags"></div><div class="magnet-copy"><button type="button" class="jhs-btn jhs-btn--secondary magnet-hub-btn copy-btn">复制链接</button><button type="button" class="jhs-btn jhs-btn--secondary magnet-hub-btn jhs-offline-btn">离线</button><button type="button" class="jhs-btn jhs-btn--secondary magnet-hub-btn jhs-magnet-inspect-btn" data-jhs-magnet-inspect>验车</button></div></div>');
                this.rows.set(key, row);
            }
            const score = record._score.total;
            row.data("jhsMagnetUrl", record.magnet);
            row.find(".magnet-score").text(`${magnetGrade(score)} ${score}`)
                .attr("title", `做种 ${record._score.seeders}/35 · 分辨率 ${record._score.resolution}/25 · 字幕 ${record._score.subtitle}/20 · 新鲜度 ${record._score.freshness}/15 · 完整性 ${record._score.completeness}/5`);
            row.find(".magnet-title a").attr({href: record.magnet, title: record.title}).text(record.title);
            row.find(".jhs-magnet-info-text").text(`大小 ${record.size || "未知"} · 做种 ${record.seeders ?? "—"} · 日期 ${record.date || "未知"}`);
            row.data("jhsVersionRecord", record);
            this.versionNote(row, record);
            this.renderRowInspection(row, record.magnet);
            row.find(".magnet-tags").text([...(record.sources || [record.source]), ...(record.tags || [])].filter(Boolean).join(" · "));
            row.find(".copy-btn").attr("data-magnet", record.magnet).data("magnet", record.magnet);
            const submit = row.find(".jhs-offline-btn").attr("data-resource", record.magnet).prop("hidden", !this.offlineEnabled);
            sync115FolderAction(submit[0], this.folderEnabled);
            row.find("[data-jhs-magnet-inspect]").attr("data-magnet", record.magnet).data("magnet", record.magnet);
            this.list.append(row);
        }
        for (const [key, row] of this.rows) if (!keys.has(key)) { row.remove(); this.rows.delete(key); }
        this.summary.text(selected.length ? `显示 ${selected.length} 条资源` : "当前筛选无匹配资源");
        if (focused?.isConnected && this.panel[0].ownerDocument.activeElement !== focused) focused.focus({ preventScroll: true });
        this.panel[0].scrollTop = scrollTop;
    }
}
