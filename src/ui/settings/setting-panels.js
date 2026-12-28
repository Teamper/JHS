// @ts-check
import { parseBooleanSetting } from "../../core/feature-helpers.js";
import { acquireButtonBusy } from "../../core/button-busy.js";
import { sanitizeCloudBackupImport } from "../../core/cloud-backup-policy.js";

import { getIcon } from "../../core/icons.js";
import { escapeHtml } from "../../core/constants.js";
import { disabledIdForPlugin, parseDisabledPlugins } from "../../core/legacy-plugin-contributions.js";
import { getPluginCategories } from "./setting-templates.js";
import { createJhsTable } from "../table/create-jhs-table.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { formatUiDateTime } from "../../core/ui-date-time.js";

/** @typedef {any} DiagnosticsHandle */
/** @typedef {any} DialogHandle */
/** @typedef {{ state?: string, cooldownMs?: number, openTime?: number, failCount?: number }} CircuitBreakerRecord */
/** @typedef {{ count: number, errors: number, lastUsed?: number }} DomainStatsRecord */
/** @typedef {{ message: string, count: number }} HealthIssue */
/** @typedef {{ jquery: (value: any) => any, backup: any, dialog: DialogHandle, previewBackupRestore: (backup: any, data: any, active: () => boolean, options?: {localSnapshot?: boolean}) => Promise<any>, settings: {snapshot: () => Record<string, any>}, utilities: any, notifications: any, logger: any, domUi: any, window: Window, root?: any, draftSettings?: any, scope?: LifecycleScope, isActive?: () => boolean }} SettingsUiDependencies */

/** Restrict panel selectors to the settings instance that requested them. @param {SettingsUiDependencies} dependencies */
function panelQuery(dependencies) {
    return (/** @type {any} */ value) => dependencies.root && typeof value === "string" && !value.trimStart().startsWith("<")
        ? dependencies.jquery(dependencies.root).find(value) : dependencies.jquery(value);
}
/** @type {WeakMap<HTMLElement, {generation: number, table: any}>} */
const snapshotPanels = new WeakMap();

/** Keep a completed restore or import distinct from notification and reload failures. */
/** @param {SettingsUiDependencies} dependencies @param {string} message */
export function finishCommittedDataChange(dependencies, message) {
    const { notifications: show, logger: clog, window } = dependencies;
    try { show.ok(message); }
    catch (error) { clog.warn("数据已写入，但完成提示失败", error); }
    try { window.setTimeout(() => window.location.reload(), 1e3); }
    catch (error) {
        clog.error("数据已写入，但自动刷新失败", error);
        try { show.info?.("操作已完成，请手动刷新页面"); } catch { /* committed data wins */ }
    }
}

/** Render the network/external requests panel: circuit breaker status, domain stats. */
/** @param {DiagnosticsHandle} diagnostics @param {SettingsUiDependencies} dependencies */
export async function renderNetworkPanel(diagnostics, dependencies) {
    const { settings, notifications: show } = dependencies, $ = panelQuery(dependencies);
    const { circuitBreakerThreshold = 3, circuitBreakerCooldown = 6e4 } = settings.snapshot();
    const network = diagnostics.getNetworkDiagnostics(), e = /** @type {Record<string, CircuitBreakerRecord>} */ (network.circuitBreakers), t = /** @type {Record<string, DomainStatsRecord>} */ (network.domainStats), n = Number(circuitBreakerThreshold), a = Number(circuitBreakerCooldown);
    if (dependencies.isActive?.() === false) return;
    // 仅首次水合：切换面板后重渲染不得覆盖用户尚未保存的编辑
    $("#circuitBreakerThreshold").each(((/** @type {number} */ _i, /** @type {HTMLInputElement} */ element) => {
        element.dataset.jhsHydrated || (element.value = String(n), element.dataset.jhsHydrated = "1");
    })), $("#circuitBreakerCooldownSec").each(((/** @type {number} */ _i, /** @type {HTMLInputElement} */ element) => {
        element.dataset.jhsHydrated || (element.value = String(Math.round(a / 1e3)), element.dataset.jhsHydrated = "1");
    }));
    const i = Object.entries(e);
    if (i.length) {
        let t = '<div class="jhs-table-scroll"><table class="jhs-data-table"><tr><th>域名</th><th class="is-center">状态</th><th class="is-center">失败次数</th><th class="is-center">操作</th></tr>';
        for (const [n, a] of i) {
            const i = "open" === a.state ? "熔断" : "half-open" === a.state ? "半开" : "正常", s = "open" === a.state ? `剩余${Math.ceil((Number(a.cooldownMs) - (Date.now() - Number(a.openTime))) / 1e3)}秒` : "";
            t += `<tr><td>${escapeHtml(n)}</td><td class="is-center">${i} ${s}</td><td class="is-center">${Number(a.failCount) || 0}</td><td class="is-center"><button type="button" class="jhs-btn jhs-btn--danger reset-breaker" data-domain="${escapeHtml(n)}">重置</button></td></tr>`;
        }
        t += '</table></div>', $("#site-health-table").html(t);
    } else $("#site-health-table").html('<p class="jhs-empty-note">暂无熔断记录</p>');
    const s = Object.entries(t).sort(((e, t) => t[1].count - e[1].count));
    if (s.length) {
        let e = '<div class="jhs-table-scroll"><table class="jhs-data-table"><tr><th>域名</th><th class="is-right">请求数</th><th class="is-right">错误数</th><th class="is-center">最后使用</th></tr>';
        for (const [t, n] of s) {
            const a = formatUiDateTime(n.lastUsed);
            e += `<tr><td>${escapeHtml(t)}</td><td class="is-right">${n.count}</td><td class="is-right ${n.errors > 0 ? "is-danger" : ""}">${n.errors}</td><td class="is-center">${a}</td></tr>`;
        }
        e += '</table></div>', e += `<p class="jhs-caption">共 ${s.length} 个域名</p>`, $("#domain-stats-table").html(e);
    } else $("#domain-stats-table").html('<p class="jhs-empty-note">暂无统计数据</p>');
    $(".reset-breaker").off("click").on("click", ((/** @type {MouseEvent} */ e) => {
        const t = $(e.target).data("domain");
        diagnostics.resetCircuitBreaker(t), show.ok(`已重置 ${t} 的熔断状态`), renderNetworkPanel(diagnostics, dependencies);
    })), $("#resetAllBreakersBtn").off("click").on("click", (() => {
        diagnostics.resetAllCircuitBreakers(), show.ok("已重置全部熔断状态"), renderNetworkPanel(diagnostics, dependencies);
    })), $("#clearDomainStatsBtn").off("click").on("click", (() => {
        diagnostics.clearDomainStats(), show.ok("已清空域名统计"), renderNetworkPanel(diagnostics, dependencies);
    }));
}

/** Render the snapshot list as a Tabulator table with restore/download/delete actions. */
/** @param {SettingsUiDependencies} dependencies */
export async function renderSnapshotPanel(dependencies) {
    const { backup, utilities: utils, notifications: show, logger: clog, domUi, window } = dependencies, $ = panelQuery(dependencies);
    const loading = () => {
        const handle = domUi.loading(), release = dependencies.scope?.addCleanup(() => handle.close());
        return { close: () => release ? release() : handle.close() };
    };
    const host = $("#snapshot-list")[0];
    if (!host || dependencies.isActive?.() === false) return;
    let state = snapshotPanels.get(host);
    if (!state) {
        state = { generation: 0, table: null };
        snapshotPanels.set(host, state);
        const ownedState = state;
        dependencies.scope?.addCleanup(() => { ownedState.generation++; ownedState.table?.destroy?.(); snapshotPanels.delete(host); });
    }
    const generation = ++state.generation;
    const currentState = state;
    const active = () => dependencies.isActive?.() !== false && host.isConnected && currentState.generation === generation;
    const e = (await backup.getSnapshotList()).sort((/** @type {any} */ left, /** @type {any} */ right) => String(right.createdAt || right.time || "").localeCompare(String(left.createdAt || left.time || ""))), t = {
        "manual": "手动创建",
        "auto-import": "导入前自动",
        "auto-repair": "修复前自动",
        "auto-restore": "恢复前自动",
        "migration": "升级前自动",
        "sync-join": "同步接入前",
        "sync-repair": "同步整理前"
    };
    if (dependencies.isActive?.() === false || !host.isConnected || state.generation !== generation) return;
    state.table?.destroy?.(); state.table = null;
    if (0 === e.length) return void $("#snapshot-list").html(`<div class="jhs-empty-note">${getIcon("inbox")}<span>暂无恢复点</span></div>`);
    $("#snapshot-list").find(".tabulator").length && $("#snapshot-list").empty();
    const n = createJhsTable(domUi.tableConstructor, host, {
        pagination: !1,
        layout: "fitColumns",
        placeholder: "暂无数据",
        data: e,
        columnDefaults: { headerHozAlign: "center", hozAlign: "center" },
        columns: [
            { title: "名称", field: "name", minWidth: 124, widthGrow: 1, headerSort: !1 },
            { title: "来源", field: "source", width: 92, headerSort: !1, formatter: (/** @type {any} */ e) => t[/** @type {keyof typeof t} */ (e.getValue())] || e.getValue() },
            { title: "时间", field: "time", width: 154, headerSort: !1 },
            { title: "数据量", field: "itemCount", width: 72, headerSort: !1 },
            {
                title: "操作", width: 172, headerSort: !1, formatter: (/** @type {any} */ e, /** @type {any} */ t, /** @type {(callback: () => void) => void} */ a) => {
                    const i = e.getData();
                    return a((() => {
                        const t = e.getElement().querySelector(".snap-restore"), a = e.getElement().querySelector(".snap-download"), s = e.getElement().querySelector(".snap-delete");
                        t && t.addEventListener("click", (async () => {
                            const release = acquireButtonBusy(t);
                            if (!release) return;
                            const handle = loading();
                            try {
                                const snapshot = await backup.getSnapshot(i.id);
                                if (!active()) return;
                                if (!snapshot?.data) throw new Error("恢复点不可用");
                                const diff = await dependencies.previewBackupRestore(backup, snapshot.data, active, { localSnapshot: true });
                                if (!active() || !diff) return;
                                showDiffPreview(diff, null, null, dependencies.dialog, dependencies, scope =>
                                    backup.importData(snapshot.data, { baseline: diff.baseline, signal: scope.signal,
                                        assertActive: () => scope.assertActive(), snapshotSource: "auto-restore", localSnapshot: true }));
                            } catch (error) {
                                if (active()) { clog.error(error); show.error("恢复点预览失败，请重试"); }
                            } finally { release(); handle.close(); }
                        })), a && a.addEventListener("click", (async () => {
                            if (!active()) return;
                            const release = acquireButtonBusy(a);
                            if (!release) return;
                            const handle = loading();
                            try {
                                const e = await backup.getSnapshot(i.id);
                                if (!active()) return;
                                if (!e) throw new Error("恢复点不存在");
                                utils.download(JSON.stringify(e.data), `snapshot_${String(i.name || "snapshot").replace(/[\\/:*?"<>|]/g, "_")}.json`), show.ok("已下载恢复点");
                            } catch (n) { if (active()) { clog.error("快照下载失败", n); show.error("恢复点下载失败，请重试"); } }
                            finally { release(); handle.close(); }
                        })), s && s.addEventListener("click", ((/** @type {MouseEvent} */ e) => {
                            const release = acquireButtonBusy(s);
                            if (!release) return;
                            utils.q(e, `删除恢复点“${escapeHtml(i.name)}”？此操作无法撤销`, (async () => {
                                if (!active()) { release(); return; }
                                try { await backup.deleteSnapshot(i.id); }
                                catch (t) {
                                    clog.error(t);
                                    try { show.error("恢复点删除失败，请重试"); } catch { /* preserve the deletion error */ }
                                    return;
                                } finally { release(); }
                                if (!active()) return;
                                try { show.ok("已删除恢复点"); }
                                catch (t) { clog.warn("快照已删除，但完成提示失败", t); }
                                try { await renderSnapshotPanel(dependencies); }
                                catch (t) {
                                    clog.error("快照已删除，但列表刷新失败", t);
                                    try { show.error("已删除恢复点，请重新打开设置"); } catch { /* committed deletion wins */ }
                                }
                            }), release, { confirmText: "删除", cancelText: "取消", tone: "danger" });
                        }));
                    })), '<button type="button" class="jhs-btn jhs-btn--secondary jhs-btn--sm snap-restore">恢复</button> <button type="button" class="jhs-btn jhs-btn--secondary jhs-btn--sm snap-download">下载</button> <button type="button" class="jhs-btn jhs-btn--danger-soft jhs-btn--sm snap-delete">删除</button>';
                }
            }
        ]
    });
    state.table = n;
}

/** Show a data diff preview dialog before importing data. */
/** @param {any} e @param {any} t @param {any} n @param {DialogHandle} dialog @param {SettingsUiDependencies} dependencies @param {((scope: LifecycleScope) => any) | null} [apply] @param {{ settingsMode?: "cloud-overlay" } | null} [previewOptions] */
export function showDiffPreview(e, t, n = null, dialog, dependencies, apply = null, previewOptions = null) {
    if (dependencies.isActive?.() === false) return;
    const { backup, utilities: utils, notifications: show, logger: clog, domUi, window } = dependencies;
    const loading = () => domUi.loading();
    /** @type {Record<string, string>} */
    const dataNames = { setting: "设置", car_list: "鉴定记录", favorite_actresses: "收藏演员", blacklist: "黑名单演员", blacklist_car_list: "屏蔽影片", filter_keyword_title: "影片屏蔽词", filter_keyword_review: "评论屏蔽词", highlighted_tags: "高亮标签", activity_log: "操作记录", offline_history: "离线任务", new_video_decisions: "新作品决策", personal_ratings: "个人评分", data_version: "数据版本" };
    const a = e.summary, i = [];
    for (const [s, o] of Object.entries(e.stores)) {
        if ("unchanged" === o.status) continue;
        const e = { store: s, status: o.status, oldCount: o.oldCount, newCount: o.newCount, added: o.added.length, removed: o.removed.length, modified: Array.isArray(o.modified) ? o.modified.length : Object.keys(o.modified ?? {}).length };
        i.push(e);
    }
    let s = '<div class="jhs-dialog-content">';
    s += '<div class="jhs-summary-grid">';
    s += `<div class="jhs-summary-card jhs-summary-card--success"><strong>${a.added}</strong><span>新增数据源</span></div>`;
    s += `<div class="jhs-summary-card jhs-summary-card--danger"><strong>${a.removed}</strong><span>缺失数据源</span></div>`;
    s += `<div class="jhs-summary-card jhs-summary-card--warning"><strong>${a.modified}</strong><span>有变更</span></div>`;
    s += `<div class="jhs-summary-card"><strong>${a.unchanged}</strong><span>无变化</span></div>`;
    s += '</div>';
    if (i.length > 0) {
        s += '<div class="jhs-scroll-frame jhs-table-scroll"><table class="jhs-data-table"><thead><tr><th>数据源</th><th>状态</th><th class="is-center">当前</th><th class="is-center">导入</th><th class="is-center">新增</th><th class="is-center">删除</th><th class="is-center">修改</th></tr></thead><tbody>';
        const o = { added: "新增", removed: "缺失", modified: "变更", unchanged: "无变化" };
        for (const r of i) s += `<tr><td>${escapeHtml(dataNames[r.store] || "其他数据")}</td><td>${o[/** @type {keyof typeof o} */ (r.status)] || r.status}</td><td class="is-center">${r.oldCount}</td><td class="is-center">${r.newCount}</td><td class="is-center is-success">${r.added || "-"}</td><td class="is-center is-danger">${r.removed || "-"}</td><td class="is-center is-warning">${r.modified || "-"}</td></tr>`;
        s += '</tbody></table></div>';
    } else {
        s += '<div class="jhs-empty-note">数据完全一致，无需导入</div>';
    }
    if (e.preserved?.length) s += `<p>备份未包含，保留本机数据（${e.preserved.map((/** @type {string} */ key) => escapeHtml(dataNames[key] || "其他数据")).join("、")}）</p>`;
    const cleared = i.filter(row => row.oldCount > 0 && row.newCount === 0);
    if (cleared.length) s += `<p class="jhs-warning-note">将清空${cleared.map(row => escapeHtml(dataNames[row.store] || "其他数据")).join("、")}</p>`;
    if (e.stores.activity_log?.metadataChanged) s += "<p>操作记录的跟踪信息会更新。</p>";
    if (i.length && e.resetUndo) s += '<p class="jhs-warning-note">恢复后，已有操作记录将无法在本机撤销。</p>';
    const isCloudOverlay = previewOptions?.settingsMode === "cloud-overlay";
    if (i.length) s += `<div class="jhs-warning-note">${isCloudOverlay ? "云端备份采用合并策略：恢复通用基础设置并保留当前设备独有的 115/离线等本地设置，其他数据按差异更新" : "仅更新上表中的数据。已有数据会在写入前自动备份。"}</div>`;
    s += '</div>';
    const hasChanges = i.length > 0;
    const scope = new LifecycleScope("backup-diff-preview");
    let busy = false;
    /** @type {HTMLElement | null} */ let applyButton = null;
    /** @type {number | null} */ let index = null;
    const releaseParent = dependencies.scope?.addCleanup(() => { if (index != null) dialog.close(index); scope.dispose(); });
    scope.addCleanup(() => releaseParent?.());
    const r = dialog.open({
        type: 1,
        title: "数据差异预览",
        content: s,
        area: utils.getResponsiveArea(["700px", "auto"]),
        scrollbar: false,
        skin: "jhs-confirm-actions",
        ui: { body: "scroll" },
        btn: hasChanges ? ["取消", apply ? "恢复" : "导入"] : ["关闭"],
        anim: -1,
        success(/** @type {HTMLElement | {0: HTMLElement}} */ element) {
            const root = "nodeType" in element ? element : element[0];
            applyButton = root.querySelector(".layui-layer-btn1");
        },
        end: () => { index = null; scope.dispose(); },
        ...(hasChanges ? { btn2: async (/** @type {number} */ s) => {
            if (!hasChanges) return void dialog.close(s);
            if (busy || scope.disposed || dependencies.isActive?.() === false) return;
            const release = acquireButtonBusy(applyButton);
            if (applyButton && !release) return;
            busy = true;
            let o = loading();
            const releaseLoading = scope.addCleanup(() => o.close());
            try {
                if (scope.disposed || dependencies.isActive?.() === false) return;
                if (apply) await apply(scope);
                else if (n || t) {
                    const importPayload = isCloudOverlay ? sanitizeCloudBackupImport(n || t) : (n || t);
                    await backup.importData(importPayload, {
                        ...(isCloudOverlay ? { settingsMode: "cloud-overlay" } : {}),
                        baseline: e.baseline,
                        signal: scope.signal,
                        assertActive: () => {
                            scope.assertActive();
                            if (dependencies.isActive?.() === false) throw new DOMException("导入已取消", "AbortError");
                        },
                    });
                }
            } catch (r) {
                if (scope.disposed || dependencies.isActive?.() === false) return;
                clog.error(r);
                const conflict = /** @type {any} */ (r)?.code === "ATOMIC_IMPORT_CONFLICT";
                try { show.error(conflict ? "本地数据已变化，请重新生成差异预览后再导入" : apply && r instanceof Error ? r.message : "数据导入失败，请检查文件"); } catch { /* preserve the import error */ }
                if (conflict) dialog.close(s);
                return;
            } finally { busy = false; release?.(); try { releaseLoading(); } catch (r) { clog.warn("导入操作加载层关闭失败", r); } }
            if (scope.disposed || dependencies.isActive?.() === false) return;
            finishCommittedDataChange(dependencies, apply ? "已恢复，页面即将刷新" : "已导入，页面即将刷新");
        } } : {})
    });
    index = r;
}

/** Render the plugin management panel: categorized plugin list, timing, errors, cache stats. */
/** @param {DiagnosticsHandle} diagnostics @param {any} settings @param {SettingsUiDependencies} dependencies */
export async function renderPluginMgmtPanel(diagnostics, settings, dependencies) {
    const { notifications: show, logger: clog } = dependencies, $ = panelQuery(dependencies);
    const diagnosticSnapshot = diagnostics.exportSnapshot();
    const disabled = parseDisabledPlugins(settings.snapshot().disabledPlugins ?? "[]");
    if (dependencies.isActive?.() === false) return;
    const featureEntries = diagnosticSnapshot.featureDescriptors || [];
    const featureById = new Map(featureEntries.map((/** @type {any} */ entry) => [entry.id, entry]));
    const { categories: categoryDefaults, pluginMeta } = getPluginCategories();
    const contributions = new Map(diagnosticSnapshot.contributionDescriptors.map((/** @type {{id: string, disableable: boolean}} */ item) => [item.id, item]));
    const allNames = [...featureById.keys(), ...Object.keys(pluginMeta).filter(name => contributions.has(disabledIdForPlugin(name)))];
    const effectiveDisabledNames = (/** @type {string[]} */ values) => {
        const disabledSet = new Set(values);
        return allNames.filter((/** @type {string} */ name) => {
            const key = featureById.get(name)?.settingKey;
            return key ? !parseBooleanSetting(settings.snapshot()[key], true) : disabledSet.has(name) || disabledSet.has(disabledIdForPlugin(name));
        });
    };
    const categories = /** @type {Record<string, {label:string,plugins:string[]}>} */ (categoryDefaults);
    for (const item of featureEntries) {
        const key = `feature-${item.group}`;
        categories[key] ??= {label:item.group, plugins:[]};
        categories[key].plugins.push(item.id);
        pluginMeta[item.id] = [item.name, key];
    }
    const registeredSet = new Set(allNames);
    let html = "";
    for (const [catKey, cat] of Object.entries(categories)) {
        const visiblePlugins = cat.plugins.filter(p => registeredSet.has(p));
        if (!visiblePlugins.length) continue;
        html += '<section class="jhs-plugin-group">';
        html += `<h4 class="jhs-plugin-group__title">${escapeHtml(cat.label)}</h4>`;
        for (const pName of visiblePlugins) {
            const isCore = contributions.get(disabledIdForPlugin(pName))?.disableable === false;
            const descriptor = featureById.get(pName);
            const isDisabled = descriptor?.settingKey ? !parseBooleanSetting(settings.snapshot()[descriptor.settingKey], true) : disabled.includes(pName) || disabled.includes(disabledIdForPlugin(pName));
            const productName = pluginMeta[pName]?.[0] || pName;
            html += '<div class="jhs-plugin-row">';
            html += `<span class="jhs-plugin-copy"><strong>${escapeHtml(productName)}</strong>${descriptor ? `<small>${escapeHtml(descriptor.group)} · ${escapeHtml(descriptor.status)}</small>` : ""}</span>`;
            if (isCore) {
                html += '<span class="jhs-badge jhs-badge--neutral">核心</span>';
            } else {
                html += `<input type="checkbox" class="jhs-switch pm-toggle" role="switch" aria-label="启用 ${escapeHtml(productName)}" data-plugin="${escapeHtml(pName)}" ${isDisabled ? "" : "checked"}>`;
            }
            html += `</div>`;
        }
        html += `</section>`;
    }
    const focusedPlugin = $(".pm-toggle:focus").data("plugin");
    $("#plugin-mgmt-list").html(html);
    if (focusedPlugin) {
        const focused = $(".pm-toggle").toArray().find((/** @type {HTMLElement} */ node) => node.dataset.plugin === focusedPlugin);
        focused?.focus({ preventScroll: true });
    }
    const effectiveDisabled = effectiveDisabledNames(disabled), enabledCount = allNames.length - effectiveDisabled.length;
    $("#pm-total").text(allNames.length);
    $("#pm-enabled").text(enabledCount);
    $("#pm-disabled").text(effectiveDisabled.length);
    $(".pm-toggle").off("change").on("change", async (/** @type {Event} */ e) => {
        const target = $(e.target);
        const name = target.data("plugin");
        const nextEnabled = target.is(":checked");
        const disabledId = disabledIdForPlugin(name);
        const renderState = (/** @type {string[]} */ disabledList) => {
            const currentDisabled = effectiveDisabledNames(disabledList);
            $("#pm-total").text(allNames.length);
            $("#pm-enabled").text(allNames.length - currentDisabled.length);
            $("#pm-disabled").text(currentDisabled.length);
        };
        // Draft edits are synchronous and must keep the keyboard focus on the switch.
        if (!dependencies.draftSettings) target.prop("disabled", true);
        target.attr("aria-busy", "true");
        try {
            if (!settings?.update) throw new Error("SettingsService is unavailable");
            const snapshot = await settings.update((/** @type {Record<string, unknown>} */ draft) => {
                const key = featureById.get(name)?.settingKey;
                if (key) { draft[key] = nextEnabled; return; }
                let list = parseDisabledPlugins(draft.disabledPlugins);
                if (nextEnabled) list = list.filter(id => id !== name && id !== disabledId);
                else if (!list.includes(disabledId)) list.push(disabledId);
                draft.disabledPlugins = JSON.stringify(list);
            });
            if (dependencies.isActive?.() === false) return;
            renderState(parseDisabledPlugins(snapshot.disabledPlugins));
        } catch (error) {
            if (dependencies.isActive?.() === false) return;
            const rollbackList = parseDisabledPlugins(settings?.snapshot?.().disabledPlugins ?? disabled);
            const key = featureById.get(name)?.settingKey;
            target.prop("checked", key ? parseBooleanSetting(settings.snapshot()[key], true) : !rollbackList.includes(name) && !rollbackList.includes(disabledId));
            renderState(rollbackList);
            clog.error("功能状态保存失败，已恢复", error), show.error("功能设置保存失败，已恢复");
            return;
        } finally { target.prop("disabled", false).removeAttr("aria-busy"); }
        try {
            if (!dependencies.draftSettings) show.ok(`功能已${nextEnabled ? "开启" : "关闭"}，保存后立即生效`);
        } catch (error) {
            clog.error("插件状态已保存，但通知显示失败", error);
        }
    });
    const featureTimings = Object.entries(diagnosticSnapshot.startupTimings || {});
    const formatMs = (/** @type {number} */ value) => Number.isFinite(value) ? value.toFixed(1) : "0.0";
    if (featureTimings.length) {
        const activeFeatures = new Set(diagnosticSnapshot.activeFeatures);
        const sorted = featureTimings.sort((a, b) => Number(b[1]) - Number(a[1]));
        let tHtml = '<div class="jhs-table-scroll"><table class="jhs-data-table"><tr><th>功能</th><th class="is-right">激活耗时(ms)</th><th class="is-center">状态</th></tr>';
        for (const [id, duration] of sorted) {
            const elapsed = Number(duration);
            const stateClass = elapsed > 500 ? "is-slow" : elapsed > 200 ? "is-warning" : "";
            tHtml += `<tr><td class="${stateClass}">${escapeHtml(id)}</td><td class="is-right ${stateClass}">${formatMs(elapsed)}</td><td class="is-center">${activeFeatures.has(id) ? "已激活" : "未激活"}</td></tr>`;
        }
        tHtml += '</table></div><p class="jhs-caption">激活耗时包含异步依赖等待，不代表主线程执行时间。</p>';
        $("#plugin-timing-table").html(tHtml);
    } else {
        $("#plugin-timing-table").html('<p class="jhs-empty-note">暂无数据，刷新页面后自动采集。</p>');
    }
    const errorLog = diagnosticSnapshot.errors;
    if (errorLog.length) {
        let eHtml = '<div class="jhs-table-scroll"><table class="jhs-data-table"><tr><th>时间</th><th>来源</th><th>阶段</th><th>错误信息</th></tr>';
        for (const err of [...errorLog].reverse()) {
            eHtml += `<tr><td class="is-muted">${escapeHtml(String(err.timestamp || "").substring(11, 19))}</td><td>${escapeHtml(String(err.plugin || err.featureId || err.source || ""))}</td><td>${escapeHtml(String(err.phase || ""))}</td><td class="is-danger">${escapeHtml(String(err.message || ""))}</td></tr>`;
        }
        eHtml += '</table></div>';
        $("#plugin-error-log").html(eHtml);
    } else {
        $("#plugin-error-log").text("暂无错误记录");
    }
    const { cacheHits: hits, cacheMisses: misses } = diagnosticSnapshot;
    const total = hits + misses, rate = total ? (hits / total * 100).toFixed(1) + "%" : "N/A";
    $("#cache-hit-stats").html(`<div class="jhs-inline-metrics"><span>命中: <strong>${hits}</strong></span><span>未命中: <strong>${misses}</strong></span><span>总计: <strong>${total}</strong></span><span>命中率: <strong>${rate}</strong></span></div>`);
}

/** Render the data health check panel with totals and issue breakdown. */
/** @param {SettingsUiDependencies} dependencies */
export async function renderDataHealthPanel(dependencies) {
    const { backup, logger: clog } = dependencies, $ = panelQuery(dependencies);
    const e = $("#health-data-display");
    if (!e.length) return;
    const repairButton = $("#repairHealthBtn").prop("disabled", true);
    e.text("体检中…");
    try {
        const t = await backup.inspectDataHealth(), n = t.fixable.reduce(((/** @type {number} */ e, /** @type {HealthIssue} */ t) => e + t.count), 0), a = t.readonly.reduce(((/** @type {number} */ e, /** @type {HealthIssue} */ t) => e + t.count), 0), i = (/** @type {HealthIssue[]} */ t) => t.length ? t.map((e => `<li><strong>${escapeHtml(e.message)}</strong>：${e.count}</li>`)).join("") : "<li>无</li>";
        if (dependencies.isActive?.() === false || !e[0]?.isConnected) return;
        repairButton.prop("disabled", n === 0);
        e.html(`
                <div class="jhs-summary-grid">
                    <div class="jhs-summary-card">番号记录：<strong>${t.totals.carList}</strong></div>
                    <div class="jhs-summary-card">收藏演员：<strong>${t.totals.favoriteActresses}</strong></div>
                    <div class="jhs-summary-card">黑名单演员：<strong>${t.totals.blacklist}</strong></div>
                    <div class="jhs-summary-card">屏蔽影片：<strong>${t.totals.blacklistCarList}</strong></div>
                </div>
                <div class="jhs-health-summary">体检时间：${escapeHtml(t.checkedAt)}；可修复问题 <strong>${n}</strong> 项，只读问题 <strong>${a}</strong> 项。</div>
                <div class="jhs-health-columns">
                    <div><h4>可安全修复</h4><ul>${i(t.fixable)}</ul></div>
                    <div><h4>仅报告</h4><ul>${i(t.readonly)}</ul></div>
                </div>
            `);
    } catch (t) {
        clog.error(t);
        if (dependencies.isActive?.() !== false && e[0]?.isConnected) e.text("数据体检失败，请重试");
    }
}

/** Repair data health issues after auto-backing up current data. */
/** @param {SettingsUiDependencies} dependencies */
export async function repairDataHealthWithBackup(dependencies) {
    const { backup, notifications, logger, domUi } = dependencies;
    if (dependencies.isActive?.() === false) return;
    const release = acquireButtonBusy(panelQuery(dependencies)("#repairHealthBtn")[0]);
    if (!release) return;
    const loading = domUi.loading();
    try {
        const result = await backup.repairDataHealth({ snapshot: true });
        if (dependencies.isActive?.() === false) return;
        notifications.ok(result.fixedGroups ? "已修复 " + result.fixedGroups + " 组，已保存恢复点" : "暂无可修复问题");
    } catch (error) {
        logger.error("数据修复失败", error);
        if (dependencies.isActive?.() !== false) notifications.error("数据修复失败，请重试");
    } finally {
        release();
        loading.close();
        if (dependencies.isActive?.() !== false) {
            try { await renderDataHealthPanel(dependencies); }
            catch (error) { logger.error("数据健康刷新失败", error); notifications.error("刷新数据健康结果失败，请重试"); }
        }
    }
}
