// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { createVersionComparison, receiptLabel, versionEvidence, versionText } from "../src/core/movie-versions.js";
import { mergePortableSettings, selectPortableSettings } from "../src/core/migration.js";
import { mountMovieVersions } from "../src/ui/detail/movie-versions.js";
import { bindStateUndo } from "../src/features/library/state-undo.js";

const code = "ABC-123", magnet = "magnet:?xt=urn:btih:" + "ab".repeat(20);
const candidate = { title: "ABC-123.2160p.中字.mkv", magnet };
const older = versionEvidence("ABC-123.1080p.无字幕.mp4", code);
const compare = (versions, receipts = [], watch = "") => createVersionComparison(code, versions, receipts, watch);

afterEach(() => { document.body.replaceChildren(); });

it.each(["1PONDO-010123-001", "T28-123"])("compares the entire %s identifier including the last segment", carNum => {
    const name = carNum.replaceAll("-", "_") + ".2160p.中字.mkv";
    expect(versionEvidence(name, carNum)).toMatchObject({ pixels: 2160, subtitle: true });
    expect(versionEvidence(name, carNum.slice(0, -1) + "9")).toBeNull();
    expect(versionEvidence(name + " ABC-123", carNum)).toBeNull();
});

it("does not export local search presets or watches or accept replacements from a backup", () => {
    const local = { historyFilterPresets: [{ query: code }], listFilterPresets: ["favorite"], movieVersionWatches: { [code]: "subtitle" } };
    expect(selectPortableSettings({ ...local, themeMode: "dark" })).toEqual({ themeMode: "dark" });
    expect(mergePortableSettings(local, { movieVersionWatches: {}, listFilterPresets: [], historyFilterPresets: [] })).toEqual(local);
});

describe("version evidence", () => {
    it.each(["_no_subs_", ".without_chinese_subs.", ".没有字幕.", ".沒有中文字幕."])("recognizes explicit negative subtitle evidence %s", tag => {
        const existing = versionEvidence("ABC-123" + tag + "1080p.mkv", code, true);
        expect(versionText(existing)).toBe("1080p 无字幕");
        expect(compare([existing])({ title: "ABC-123.1080p.中字.mkv" })).toBe("字幕升级候选");
        expect(compare([existing])({ title: "ABC-123.1080p.mkv" })).toBe("");
    });

    it("requires an unambiguous identity, rejects previews and treats untagged files as unknown", () => {
        expect(versionText(older)).toBe("1080p 无字幕");
        expect(compare([older])(candidate)).toBe("4K 升级候选 · 字幕升级候选");
        for (const title of ["ABC-1234.4k", "ABC-123 trailer 4K", "ABC-123 DEF-456 4K", "4K 中文字幕"]) {
            expect(compare([older], [], "any")({ title })).toBe("");
        }
        expect(compare([older, null])(candidate)).toBe("");
        expect(compare([versionEvidence("ABC-123.mkv", code)])(candidate)).toBe("");
        expect(compare([versionEvidence("ABC-123.4K.mkv", code)])(candidate)).toBe("");
        expect(compare([older])({ title: "ABC-123 720p 无字幕", hasSubtitle: true })).toBe("");
        expect(compare([], [], "4k")(candidate)).toBe("符合关注条件");
        expect(compare([], [], "subtitle")({ title: "ABC-123 4K" })).toBe("");
    });

    it("gives the matching info hash priority over title hints, without treating a timeout as completion", () => {
        const pending = { resource: magnet + "&dn=a", status: "failed", errorCode: "TIMEOUT" };
        const done = { resource: magnet, status: "submitted", verification: { status: "verified" } };
        expect(compare([older], [pending])(candidate)).toBe("同资源待核实");
        expect(compare([older], [pending, done])(candidate)).toBe("同资源已完成");
        expect(compare([older], [{ resource: magnet, status: "failed" }])(candidate)).toContain("升级候选");
        expect(receiptLabel({ status: "submitted", verification: { status: "failed" } })).toBe("失败");
    });
});

function harness() {
    const scope = new LifecycleScope("workflow");
    const listeners = new Map();
    const events = { originId: "this", pageOrigin: 123, on(type, listener) {
        listeners.set(type, listener);
        return () => listeners.delete(type);
    } };
    const media = Object.assign(new EventTarget(), { peek: vi.fn(() => ({ servers: [], hits: [] })), query: vi.fn() });
    const privacy = Object.assign(new EventTarget(), { masked: false });
    const settings = Object.assign(new EventTarget(), { snapshot: () => ({}), update: vi.fn() });
    const state = { getState: vi.fn().mockResolvedValue({ stateFlags: { downloaded: true } }),
        getOfflineHistory: vi.fn().mockResolvedValue([]), undoTransaction: vi.fn() };
    const read115 = () => ({ peekVersions: () => ({ complete: true, versions: [older] }) });
    const notifications = { ok: vi.fn(), info: vi.fn(), error: vi.fn() };
    return { scope, listeners, sources: { state, events, settings, privacy, media, notifications, read115 } };
}

it("repairs the summary from cache events, hides it in privacy mode and detaches every consumer", async () => {
    const { scope, listeners, sources } = harness(), onChange = vi.fn();
    mountMovieVersions(document.body, { carNum: code }, sources, scope, { readNative: () => [candidate], onChange });
    const summary = document.querySelector("summary");
    await vi.waitFor(() => expect(summary.textContent).toContain("4K 升级候选"));
    expect(document.body.textContent).toContain("已下载");
    sources.media.peek.mockReturnValue({ servers: [{ name: "<img>", status: "present", hits: [{}] }],
        hits: [{ path: "/private/ABC-123.4K.中字.mp4" }] });
    sources.media.dispatchEvent(new CustomEvent("media.result", { detail: { carNum: code } }));
    expect(summary.textContent).toContain("已入库");
    expect(summary.textContent).not.toContain("升级候选");
    expect(document.body.textContent).not.toContain("/private");
    expect(document.querySelector("img")).toBeNull();
    sources.privacy.masked = true;
    sources.privacy.dispatchEvent(new Event("privacy.changed"));
    expect(document.querySelector("details").hidden).toBe(true);
    expect(summary.textContent).toBe("");
    expect(onChange.mock.lastCall[0](candidate)).toBe("");
    expect(sources.media.query).not.toHaveBeenCalled();
    scope.dispose();
    expect(listeners.size).toBe(0);
    expect(document.querySelector("details")).toBeNull();
});

it.each([true, false])("checks every source of one media item, 4K first = %s", async highFirst => {
    const { scope, sources } = harness();
    const versionNames = ["ABC-123.1080p.无字幕.mkv", "ABC-123.2160p.中字.mkv"];
    if (highFirst) versionNames.reverse();
    const hits = [{ path: "/films/ABC-123.1080p.无字幕.mkv", versionNames }];
    sources.media.peek.mockReturnValue({ servers: [{ name: "Emby", status: "present", hits }], hits });
    mountMovieVersions(document.body, { carNum: code }, sources, scope, { readNative: () => [candidate] });
    await vi.waitFor(() => expect(document.body.textContent).toContain("4K 字幕"));
    expect(document.body.textContent).not.toContain("升级候选");
    expect(document.body.textContent).toContain("1 个匹配");
    scope.dispose();
});

it("rejects stale reads after later state events and after closure", async () => {
    const { scope, listeners, sources } = harness(), onChange = vi.fn();
    let release;
    sources.state.getState.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    mountMovieVersions(document.body, { carNum: code }, sources, scope, { onChange });
    listeners.get("car-state-changed")({ carNums: [code] });
    await vi.waitFor(() => expect(document.querySelector("summary").textContent).toContain("已下载"));
    release(null);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(onChange).toHaveBeenCalledTimes(1);
    listeners.get("offline-history-changed")({});
    scope.dispose();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(onChange).toHaveBeenCalledTimes(1);
});

it("allows one-click undo only for the newest owned local change, preserving conflicts", async () => {
    const { scope, listeners, sources: { events, state, notifications } } = harness();
    notifications.ok.mockImplementation((text, options) => {
        document.body.append(options.node);
        return { closeShow: vi.fn() };
    });
    state.undoTransaction.mockResolvedValue({ reverted: [code], conflicts: ["DEF-456"] });
    bindStateUndo(document, events, state, notifications, scope);
    const change = { transactionId: "first", activityType: "list-card-state", carNums: [code], flagChanges: { favorite: true } };
    const publish = listeners.get("car-state-changed");
    publish(change, { originId: "other-tab", pageOrigin: 456 });
    publish({ ...change, activityType: "offline" }, { originId: "this" });
    expect(notifications.ok).not.toHaveBeenCalled();
    publish(change, { originId: "this" });
    expect(document.body.textContent).toContain("收藏");
    const first = document.querySelector("button");
    publish({ ...change, transactionId: "next", activityType: "detail-state" }, { originId: "frame", pageOrigin: 123 });
    first.click();
    const latest = document.querySelectorAll("button")[1];
    latest.click(); latest.click();
    expect(state.undoTransaction).toHaveBeenCalledExactlyOnceWith("next");
    await vi.waitFor(() => expect(notifications.info).toHaveBeenCalledWith("已撤销 1 项，保留 1 项后续更改"));
    scope.dispose();
    expect(listeners.size).toBe(0);
});
