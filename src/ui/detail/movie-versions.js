// @ts-check
import { createVersionComparison, receiptLabel, versionEvidence, versionText } from "../../core/movie-versions.js";
import { getMovieStateEligibility, normalizeCarNum } from "../../core/movie-identity.js";
import { JhsSelect } from "../../core/ui-primitives.js";
import { normalizeStateFlags } from "../../core/state-model.js";

export const VERSION_STYLES = `
    .jhs-version-overview { flex:1 0 100%; min-width:0; max-width:100%; font-size:var(--jhs-font-size-sm); overflow-wrap:anywhere; color:var(--jhs-text-muted); }
    .jhs-version-overview summary { cursor:pointer; color:var(--jhs-accent-text); padding-block:var(--jhs-space-2); }
    .jhs-version-overview label { display:flex; align-items:center; gap:var(--jhs-space-2); margin-block:var(--jhs-space-2); }
    .jhs-version-overview select { width:auto; }
    .jhs-version-note { color:var(--jhs-accent-text); font-weight:var(--jhs-font-weight-semibold); }
`;

const interests = new Map([["", "不关注"], ["any", "有资源"], ["4k", "4K"], ["subtitle", "字幕"]]);

/** @param {any} source @param {string} code */
function readWatch(source, code) {
    const values = source?.movieVersionWatches;
    return values && Object.hasOwn(values, code) && interests.has(values[code]) ? values[code] : "";
}

/** @typedef {{ state:any, events:any, settings:any, notifications:any, privacy?:any, media?:any, read115:()=>any }} VersionSources */
/** Only compare local records and evidence already returned for this movie.
 * @param {HTMLElement} host @param {any} movie @param {VersionSources} sources
 * @param {import("../../core/lifecycle-scope.js").LifecycleScope} scope
 * @param {{readNative?:()=>any[], onChange?:(compare:(record:any)=>string)=>void}} [options] */
export function mountMovieVersions(host, movie, sources, scope, options = {}) {
    const code = normalizeCarNum(movie?.carNum);
    if (!code || !getMovieStateEligibility(movie).eligible || scope.disposed) return;
    const { state, events, media, settings, privacy, notifications } = sources;
    const doc = host.ownerDocument;
    const root = doc.createElement("details"), summary = doc.createElement("summary"), rows = doc.createElement("div");
    root.className = "jhs-version-overview jhs-ui";
    root.hidden = true;
    const label = doc.createElement("label"), select = doc.createElement("select");
    select.className = "jhs-field";
    label.append("本机关注 ", select);
    for (const [value, name] of interests) {
        const option = doc.createElement("option");
        option.value = value;
        option.textContent = name;
        select.append(option);
    }
    const help = doc.createElement("div");
    help.className = "jhs-setting-help";
    help.textContent = "仅在浏览或查询时按文件名和标签提示，不会自动搜索或替换文件。";
    root.append(summary, rows, label, help);
    host.append(root);
    // A resource dialog owns its entire DOM. Its closed snapshot must stay untouched.
    if (options.readNative) scope.addCleanup(() => root.remove());

    /** @type {any[]} */ let records = [];
    /** @type {any[]} */ let receipts = [];
    /** @type {any} */ let local;
    let revision = 0, ready = false;
    const render = () => {
        if (scope.disposed) return;
        if (privacy?.masked) {
            root.hidden = true;
            rows.replaceChildren();
            summary.textContent = "";
            options.onChange?.(() => "");
            return;
        }
        const watch = readWatch(settings.snapshot(), code);
        if (!select.disabled && select.value !== watch) {
            select.value = watch;
            JhsSelect.instances.get(select)?.refresh();
        }
        const flags = normalizeStateFlags(local?.stateFlags);
        const cloud = sources.read115()?.peekVersions?.(code);
        const library = media?.peek?.(code);
        /** @type {(import("../../core/movie-versions.js").Quality|null)[]} */
        const versions = [...(cloud?.versions || [])];
        const parts = [], notes = [];
        const states = [flags.downloaded && "已下载", flags.watched && "已看", flags.favorite && "收藏", flags.blocked && "屏蔽"].filter(Boolean);
        if (states.length) parts.push(states.join(" / "));
        notes.push("本地鉴定　" + (states.join("、") || (ready ? "无标记" : "未知")));
        if (cloud) {
            const text = cloud.versions.length ? cloud.versions.length + " 部视频" : cloud.complete ? "未匹配视频" : "未知";
            notes.push("115　" + text + (cloud.complete ? "" : "（查询不完整）"));
            if (cloud.versions.length) parts.push("115 已匹配");
            if (!cloud.complete) versions.push(null);
        }
        if (library?.servers?.length) {
            for (const server of library.servers) {
                const hits = server.hits ?? library.hits.filter((/** @type {any} */ item) => item.serverId === server.id);
                notes.push((server.name || "媒体库") + "　" + (hits.length ? hits.length + " 个匹配" : server.status === "absent" ? "未入库" : "未知"));
                if (server.status !== "present" && server.status !== "absent") versions.push(null);
            }
            for (const hit of library.hits) {
                const names = hit.versionNames?.length ? hit.versionNames : [String(hit.path || hit.name || "").split(/[\\/]/).pop() || ""];
                for (const name of names) versions.push(versionEvidence(name, code));
            }
            if (library.hits.length) parts.push("已入库");
        }
        const known = [...new Set(versions.map(item => item && versionText(item)).filter(Boolean))];
        if (known.length) notes.push("已有版本　" + known.join("、"));
        const latest = receipts[0];
        const receipt = latest && (["115", "123"].includes(latest.providerId) ? latest.providerId + " " : "") + receiptLabel(latest);
        notes.push("最近离线　" + (receipt || (ready ? "无记录" : "未知")));
        if (receipt) parts.push(receipt);
        const compare = createVersionComparison(code, versions, receipts, watch);
        options.onChange?.(compare);
        const found = [...new Set(records.map(compare).filter(Boolean))];
        if (watch) notes.push("关注条件　" + interests.get(watch));
        if (found.length) notes.push("本次匹配　" + found.join("、"));
        summary.textContent = ["版本对照", ...found, ...parts, watch && !found.length ? "关注" + interests.get(watch) : ""].filter(Boolean).join(" · ");
        rows.replaceChildren(...notes.map(text => { const row = doc.createElement("div"); row.textContent = text; return row; }));
        // Leave native pages without prior evidence untouched.
        root.hidden = !!options.readNative && !parts.length && !watch && !found.length;
    };
    const refresh = async () => {
        const id = ++revision;
        const [item, history] = await Promise.allSettled([state.getState(code), state.getOfflineHistory()]);
        if (scope.disposed || id !== revision) return;
        ready = item.status === "fulfilled" && history.status === "fulfilled";
        local = item.status === "fulfilled" ? item.value : null;
        receipts = history.status === "fulfilled" ? history.value.filter((/** @type {any} */ entry) => normalizeCarNum(entry.carNum) === code)
            .sort((/** @type {any} */ a, /** @type {any} */ b) => String(b.createdAt).localeCompare(String(a.createdAt))) : [];
        render();
    };
    scope.listen(select, "change", async () => {
        const value = select.value;
        if (select.disabled || !interests.has(value)) return;
        select.disabled = true;
        try {
            await settings.update((/** @type {any} */ draft) => {
                if (scope.disposed) return;
                const next = { ...draft.movieVersionWatches };
                if (value) next[code] = value; else delete next[code];
                if (Object.keys(next).length) draft.movieVersionWatches = next;
                else delete draft.movieVersionWatches;
            });
        } catch { if (!scope.disposed) notifications.error("关注条件保存失败"); }
        finally {
            if (!scope.disposed) {
                select.disabled = false;
                render();
                JhsSelect.instances.get(select)?.refresh();
            }
        }
    });
    const updateNative = () => { records = options.readNative?.() ?? []; render(); };
    if (options.readNative) {
        records = options.readNative();
        scope.addCleanup(events.on("magnet-items-updated", updateNative));
    }
    for (const type of ["car-state-changed", "car-records-removed", "offline-history-changed"]) {
        scope.addCleanup(events.on(type, (/** @type {any} */ payload) => {
            if (!payload?.carNums || payload.carNums.includes(code)) void refresh();
        }));
    }
    scope.addCleanup(events.on("115-versions-changed", (/** @type {any} */ payload) => {
        if (!payload?.carNum || payload.carNum === code) render();
    }));
    if (media) {
        scope.listen(media, "media.changed", render);
        scope.listen(media, "media.result", (/** @type {any} */ event) => { if (event.detail?.carNum === code) render(); });
    }
    if (privacy) scope.listen(privacy, "privacy.changed", render);
    scope.listen(settings, "settings.changed", render);
    void refresh();
    return { update(/** @type {any[]} */ values) { records = values; render(); } };
}
