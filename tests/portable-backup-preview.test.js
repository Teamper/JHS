// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { PortableBackupService, previewBackupRestore } from "../src/services/portable-backup-service.js";
import { showDiffPreview } from "../src/ui/settings/setting-panels.js";
import { memoryAtomicStorage } from "./helpers/atomic-storage.js";

it.each(["omitted", "clear", "edit", "metadata"])("previews the actual activity entries and undo warning for %s", async mode => {
    const entries = Array.from({ length: 12 }, (_, i) => ({ id: "t" + i, changes: [], commitState: "committed" }));
    const log = { entries, trackingStartedAt: "2026-01-01", coverageStart: null, truncatedAt: null };
    const values = new Map([["data_version", 4], ["activity_log", structuredClone(log)]]);
    const storage = { ...memoryAtomicStorage(values), get: async key => structuredClone(values.get(key)) };
    const backup = new PortableBackupService({ storage, coordinator: { runExclusive: operation => operation() } });
    const incoming = { data_version: 4, setting: { themeMode: "dark" } };
    if (mode !== "omitted") incoming.activity_log = { ...log };
    if (mode === "clear") incoming.activity_log.entries = [];
    if (mode === "metadata") incoming.activity_log.coverageStart = "2026-02-01";
    if (mode === "edit") incoming.activity_log.entries = [{ ...entries[1], undoAttemptedAt: "2026-02-01" }, ...entries.slice(2)];
    const diff = await previewBackupRestore(backup, incoming, () => true);
    const result = diff.stores.activity_log;
    expect(result.oldCount).toBe(12);
    expect(result.removed.length).toBe(mode === "clear" ? 12 : mode === "edit" ? 1 : 0);
    expect(result.modified.map(item => item.key)).toEqual(mode === "edit" ? ["t1"] : []);
    expect(result.metadataChanged).toBe(mode === "metadata");
    expect(result.status).toBe(mode === "omitted" ? "unchanged" : "modified");
    const dialog = { open: vi.fn(() => 7) };
    showDiffPreview(diff, incoming, null, dialog, { utilities: { getResponsiveArea: value => value } });
    const content = dialog.open.mock.calls[0][0].content;
    expect(content.includes("将清空操作记录")).toBe(mode === "clear");
    expect(content.includes("无法在本机撤销")).toBe(mode !== "omitted");
    expect(content.includes("跟踪信息会更新")).toBe(mode === "metadata");
    await backup.importData(incoming, { baseline: diff.baseline });
    expect(values.get("activity_log").entries).toHaveLength(result.newCount);
});

it("shows added activity by transaction count rather than the number of log properties", () => {
    const backup = new PortableBackupService({});
    const entries = [{ id: "one" }, { id: "two" }];
    expect(backup.diffData({}, { activity_log: { entries } }).stores.activity_log)
        .toMatchObject({ oldCount: 0, newCount: 2, status: "added", added: entries });
    const legacy = [{ type: "first" }, { type: "second" }];
    expect(backup.diffData({ activity_log: { entries: legacy } }, { activity_log: { entries: [] } }).stores.activity_log)
        .toMatchObject({ oldCount: 2, newCount: 0, removed: legacy });
});

it.each([true, false])("previews the actual retained or cleared records, omitted=%s", async omitted => {
    const values = new Map([["data_version", 4], ["car_list", [{ carNum: "ABC-001" }]]]);
    const storage = { ...memoryAtomicStorage(values), get: async key => structuredClone(values.get(key)) };
    const backup = new PortableBackupService({ storage, coordinator: { runExclusive: operation => operation() } });
    const incoming = { data_version: 4, setting: { themeMode: "light" }, ...(!omitted && { car_list: [] }) };
    const diff = await previewBackupRestore(backup, incoming, () => true);
    expect(diff.preserved.includes("car_list")).toBe(omitted);
    expect(diff.stores.car_list.removed.length).toBe(omitted ? 0 : 1);
    await backup.importData(incoming, { baseline: diff.baseline });
    expect(values.get("car_list")).toHaveLength(diff.stores.car_list.newCount);
});

it.each(["local", "webdav", "cloud-overlay"])("rejects a stale %s preview from the confirmation dialog", async source => {
    const values = new Map([["data_version", 4], ["setting", { themeMode: "dark", webDavPassword: "local" }]]);
    const storage = { ...memoryAtomicStorage(values), get: async key => structuredClone(values.get(key)) };
    const coordinator = { runExclusive: operation => operation() };
    const backup = new PortableBackupService({ storage, coordinator });
    const incoming = { data_version: 4, setting: { themeMode: "light" } };
    const options = source === "cloud-overlay" ? { settingsMode: source } : {};
    const diff = await previewBackupRestore(backup, incoming, () => true, options);
    const dialog = { open: vi.fn(() => 7), close: vi.fn() };
    const error = vi.fn(), setTimeout = vi.fn(), close = vi.fn();
    const deps = {
        backup, utilities: { getResponsiveArea: value => value }, notifications: { error }, logger: { error: vi.fn() },
        domUi: { loading: () => ({ close }) }, window: { setTimeout },
    };
    showDiffPreview(diff, source === "webdav" ? null : incoming, source === "webdav" ? incoming : null, dialog, deps, null, options);
    values.set("setting", { themeMode: "system", webDavPassword: "local" });
    await dialog.open.mock.calls[0][0].btn2(7);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("重新生成差异预览"));
    expect(values.get("setting")).toEqual({ themeMode: "system", webDavPassword: "local" });
    expect(values.has("snapshots")).toBe(false);
    expect(dialog.close).toHaveBeenCalledWith(7);
    expect(close).toHaveBeenCalledOnce();
    expect(setTimeout).not.toHaveBeenCalled();
});
