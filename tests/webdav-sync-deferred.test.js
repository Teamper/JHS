import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryDav, syncReplica } from "./helpers/webdav-sync-fixture.js";
import { SYNC_STATE_KEY } from "../src/core/webdav-sync-store.js";
import { SYNC_PENDING_KEY } from "../src/core/sync-pending-ledger.js";
import { ComputationBudget } from "../src/core/cooperative-work.js";
import { historyRank } from "../src/core/webdav-sync-model.js";
import { previewBackupRestore } from "../src/services/portable-backup-service.js";

afterEach(() => vi.unstubAllGlobals());

describe("durable deferred sync bookkeeping", () => {
    it("keeps undo when sync reordered fields before and after a settings-only preview", async () => {
        const dav = memoryDav(), a = await syncReplica(dav, { data: { data_version: 4, setting: { themeMode: "light" } } });
        await a.state.patch("SYNC-2", { watched: true }, { record: { names: "Other" } });
        const original = await a.state.patch("SYNC-1", { favorite: true }, { record: { names: "Alice" } });
        const snapshot = await a.backup.createSnapshot();
        await a.service.check();
        const b = await syncReplica(dav, { data: { data_version: 4 } });
        await b.service.check();
        await b.settings.set("themeMode", "dark");
        await b.service.check(); await a.service.check();
        expect(a.values.get("setting").themeMode).toBe("dark");
        const preview = await previewBackupRestore(a.backup, snapshot.data, () => true, { localSnapshot: true });
        expect(preview.resetUndo).toBe(false);
        a.values.set("car_list", a.values.get("car_list").map(car => Object.fromEntries(Object.entries(car).reverse())));
        await a.backup.importData(snapshot.data, { baseline: preview.baseline, localSnapshot: true });
        expect(a.values.get("setting").themeMode).toBe("light");
        expect((await a.state.undoTransaction(original.transactionId)).reverted).toEqual(["SYNC-1"]);
    });

    it.each([false, true])("invalidates old undo rights on partial replacements without a log, localSnapshot=%s", async localSnapshot => {
        const a = await syncReplica(memoryDav(), { data: { data_version: 4 } });
        const original = await a.state.patch("SYNC-1", { favorite: true });
        const saved = structuredClone(a.values.get("car_list"));
        const unchanged = await previewBackupRestore(a.backup, { data_version: 4, car_list: saved }, () => true, { localSnapshot });
        expect(unchanged.resetUndo).toBe(false);
        for (const car_list of [[], saved]) {
            const incoming = { data_version: 4, car_list };
            const preview = await previewBackupRestore(a.backup, incoming, () => true, { localSnapshot });
            expect(preview.resetUndo).toBe(true);
            await a.backup.importData(incoming, { baseline: preview.baseline, localSnapshot });
            expect(a.store.canUndo(original.transactionId)).toBe(false);
        }
        await expect(a.state.undoTransaction(original.transactionId)).rejects.toThrow("不能在本机撤销");
        expect(a.values.get("car_list")).toEqual(saved);
    });

    it("refuses a stale partial import when a new operation would unexpectedly lose undo", async () => {
        const a = await syncReplica(memoryDav(), { data: { data_version: 4 } });
        const incoming = { data_version: 4, personal_ratings: { "SYNC-1": { rating: 3, updatedAt: new Date().toISOString() } } };
        const preview = await previewBackupRestore(a.backup, incoming, () => true);
        const fresh = await a.state.patch("SYNC-2", { watched: true });
        await expect(a.backup.importData(incoming, { baseline: preview.baseline })).rejects.toMatchObject({ code: "ATOMIC_IMPORT_CONFLICT" });
        expect(a.store.canUndo(fresh.transactionId)).toBe(true);
    });

    it.each([null, {}, { entries: [] }])("normalizes an empty portable log and syncs it (%j)", async activity_log => {
        const a = await syncReplica(memoryDav(), { data: { data_version: 4 } });
        const incoming = { data_version: 4, activity_log };
        const preview = await previewBackupRestore(a.backup, incoming, () => true);
        await a.backup.importData(incoming, { baseline: preview.baseline });
        expect(a.values.get("activity_log")).toEqual({ entries: [] });
        await a.store.flushPending({ full: true });
        expect(a.store.error).toBe("");
    });

    it("syncs a previously stored empty log without an entries property", async () => {
        const a = await syncReplica(memoryDav(), { data: { data_version: 4, activity_log: {} } });
        await a.store.flushPending({ full: true });
        expect((await a.store.readData()).activity_log).toEqual({ entries: [] });
    });

    it.each([null, {}, "bad"])("rejects malformed activity entries before preview and import (%j)", async entries => {
        const a = await syncReplica(memoryDav(), { data: { data_version: 4 } });
        const incoming = { data_version: 4, activity_log: { entries } };
        await expect(previewBackupRestore(a.backup, incoming, () => true)).rejects.toThrow("activity_log.entries");
        await expect(a.backup.importData(incoming)).rejects.toThrow("activity_log.entries");
        expect(a.values.has("activity_log")).toBe(false);
    });

    it.each([false, true])("preserves existing undo rights on a settings-only local restore, flushed=%s", async flushed => {
        const a = await syncReplica(memoryDav(), { data: { data_version: 4, setting: { themeMode: "light" } } });
        const result = await a.state.patch("SYNC-1", { favorite: true });
        if (flushed) await a.store.flushPending();
        const snapshot = await a.backup.createSnapshot();
        await a.settings.set("themeMode", "dark");
        const preview = await previewBackupRestore(a.backup, snapshot.data, () => true, { localSnapshot: true });
        expect(preview.resetUndo).toBe(false);
        await a.backup.restoreSnapshot(snapshot.id);
        expect(a.values.get("setting").themeMode).toBe("light");
        expect(a.store.canUndo(result.transactionId)).toBe(true);
        expect((await a.state.undoTransaction(result.transactionId)).reverted).toEqual(["SYNC-1"]);
    });

    it("resets undo rights when a local snapshot replaces activity or a referenced domain", async () => {
        const a = await syncReplica(memoryDav(), { data: { data_version: 4 } });
        const result = await a.state.patch("SYNC-1", { favorite: true });
        const snapshot = await a.backup.createSnapshot();
        a.values.set("car_list", []);
        const preview = await previewBackupRestore(a.backup, snapshot.data, () => true, { localSnapshot: true });
        expect(preview.resetUndo).toBe(true);
        await a.backup.restoreSnapshot(snapshot.id);
        expect(a.store.canUndo(result.transactionId)).toBe(false);
    });

    it("keeps intervening activity and its undo rights if local snapshot confirmation is stale", async () => {
        const a = await syncReplica(memoryDav(), { data: { data_version: 4, setting: { themeMode: "light" } } });
        const first = await a.state.patch("SYNC-1", { favorite: true });
        const snapshot = await a.backup.createSnapshot();
        await a.settings.set("themeMode", "dark");
        const options = { localSnapshot: true, snapshotSource: "auto-restore" };
        const { baseline } = await previewBackupRestore(a.backup, snapshot.data, () => true, options);
        const later = await a.state.patch("SYNC-1", { watched: true });
        await expect(a.backup.importData(snapshot.data, { ...options, baseline })).rejects.toMatchObject({ code: "ATOMIC_IMPORT_CONFLICT" });
        expect(a.values.get("setting").themeMode).toBe("dark");
        expect(a.values.get("snapshots")).toHaveLength(1);
        expect(a.store.canUndo(first.transactionId)).toBe(true);
        expect(a.store.canUndo(later.transactionId)).toBe(true);
    });

    it("fails closed and repairs a reset interrupted between the ledger epoch and sidecar write", async () => {
        const a = await syncReplica(memoryDav()); await a.service.check();
        const result = await a.state.patch("SYNC-1", { downloaded: true }); await a.store.flushPending();
        const pending = a.values.get(SYNC_PENDING_KEY);
        a.values.set(SYNC_PENDING_KEY, { ...pending, epoch: "interrupted-reset", localUndoIds: [] });
        expect((await a.store.read()).undoEligible).toEqual([]);
        expect(a.store.canUndo(result.transactionId)).toBe(false);
        await a.store.initialize();
        expect(a.values.get(SYNC_STATE_KEY).undoEpoch).toBe("interrupted-reset");
        expect(a.values.get(SYNC_STATE_KEY).undoEligible).toEqual([]);
    });
    it("cannot install an old undo baseline using the epoch of a later import", async () => {
        const dav = memoryDav(), a = await syncReplica(dav); await a.service.check();
        const result = await a.state.patch("SYNC-1", { downloaded: true }); await a.store.flushPending();
        const b = await syncReplica(dav, { values: a.values, locks: a.locks });
        const get = b.forage.getItem.getMockImplementation();
        let resume, enter, armed = true;
        const entered = new Promise(resolve => { enter = resolve; });
        b.forage.getItem.mockImplementation(async key => {
            const value = await get(key);
            if (key === SYNC_STATE_KEY && armed) { armed = false; enter(); await new Promise(resolve => { resume = resolve; }); }
            return value;
        });
        const delayed = b.store.read(); await entered;
        const data = await a.backup.exportPortableData(); await a.backup.importData(data);
        resume(); await delayed;
        const log = await b.state.getActivityLog();
        expect(log.entries.find(entry => entry.id === result.transactionId).undoAvailable).toBe(false);
        await expect(b.state.undoTransaction(result.transactionId)).rejects.toThrow("不能在本机撤销");
    });
    it("keeps a different tab's newly committed operation undoable after its bookkeeping is flushed", async () => {
        const dav = memoryDav(), a = await syncReplica(dav); await a.service.check();
        const b = await syncReplica(dav, { values: a.values, locks: a.locks });
        const result = await a.state.patch("SYNC-1", { downloaded: true });
        await a.store.flushPending();
        const log = await b.state.getActivityLog();
        expect(log.entries.find(entry => entry.id === result.transactionId).undoAvailable).toBe(true);
        await b.state.undoTransaction(result.transactionId);
        expect((await b.state.getState("SYNC-1"))?.stateFlags.downloaded ?? false).toBe(false);
    });

    it("retries when another tab changes only synchronization metadata during calculation", async () => {
        const a = await syncReplica(memoryDav()); await a.service.check();
        await a.state.patch("SYNC-1", { downloaded: true });
        let resume, enter;
        const entered = new Promise(resolve => { enter = resolve; }), calculate = a.store.computeReconciliation.bind(a.store);
        const computation = vi.spyOn(a.store, "computeReconciliation").mockImplementationOnce(async (...args) => { enter(); await new Promise(resolve => { resume = resolve; }); return calculate(...args); });
        const running = a.store.flushPending(); await entered;
        await a.store.update(state => { state.cleanupError = "retain concurrent metadata"; });
        resume(); await running;
        expect(computation.mock.calls.length).toBeGreaterThanOrEqual(2);
        expect((await a.store.read()).cleanupError).toBe("retain concurrent metadata");
    });
    it("pauses a background CPU continuation while a business mutation owns the shared lock", async () => {
        const a = await syncReplica(memoryDav());
        let release, entered;
        const started = new Promise(resolve => { entered = resolve; });
        const business = a.coordinator.runExclusive(async () => { entered(); await new Promise(resolve => { release = resolve; }); });
        await started;
        let resumed = false;
        const work = a.store.idleBudget(new ComputationBudget({ yieldTask: async () => {} }));
        const continuation = work.yieldTask().then(() => { resumed = true; });
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(resumed).toBe(false);
        release(); await business; await continuation;
        expect(resumed).toBe(true);
    });
    it("retains the intent when sidecar persistence fails and repairs it after restart", async () => {
        const a = await syncReplica(memoryDav()); await a.service.check();
        const save = a.forage.setItem.getMockImplementation();
        await a.state.patch("SYNC-1", { downloaded: true });
        a.forage.setItem.mockImplementation(async (key, value) => { if (key === SYNC_STATE_KEY) throw new Error("sidecar unavailable"); return save(key, value); });
        await expect(a.store.flushPending()).rejects.toThrow("sidecar unavailable");
        expect(a.values.get(SYNC_PENDING_KEY).domains.car_list).toBeGreaterThan(0);
        a.forage.setItem.mockImplementation(save);
        const b = await a.restart(); await b.store.flushPending();
        expect((await b.store.read()).model.records["car_list/SYNC-1"].fields["flag:downloaded"].value).toBe(true);
        expect(b.values.get(SYNC_PENDING_KEY).domains).toEqual({});
    });

    it("keeps committed journal evidence when local undo handoff fails", async () => {
        const a = await syncReplica(memoryDav()); await a.service.check();
        const save = a.forage.setItem.getMockImplementation(); let failed = false;
        a.forage.setItem.mockImplementation(async (key, value) => {
            if (key === SYNC_PENDING_KEY && value.localUndoIds.length && !failed) { failed = true; throw new Error("handoff interrupted"); }
            return save(key, value);
        });
        const result = await a.state.patch("SYNC-1", { downloaded: true });
        expect(a.values.get("mutation_journal").id).toBe(result.transactionId);
        a.forage.setItem.mockImplementation(save);
        await a.state.recoverPendingTransaction();
        expect(a.store.canUndo(result.transactionId)).toBe(true);
        expect(a.values.get("mutation_journal")).toBeUndefined();
    });

    it("refuses a future ledger before a business write", async () => {
        const a = await syncReplica(memoryDav()); await a.service.check();
        a.values.set(SYNC_PENDING_KEY, { schema: 2 });
        await expect(a.state.patch("SYNC-1", { downloaded: true })).rejects.toThrow("未来版本");
        expect(a.values.get("car_list")).toEqual([]);
    });

    it("never applies a prepared pruning floor to surviving durable history", async () => {
        const old = { id: "old", createdAt: "2020-01-01T00:00:00.000Z", carNum: "SYNC-1" };
        const a = await syncReplica(memoryDav(), { data: { offline_history: [old] } }); await a.service.check();
        await a.coordinator.runExclusive(async () => { a.store.notePruned("offline_history", [old]); await a.store.capture("offline_history"); });
        await a.store.flushPending();
        const state = await a.store.read();
        expect((state.model.frontiers.offline_history || "") < historyRank(old)).toBe(true);
        expect(state.model.records["offline_history/old"]).toBeTruthy();
    });

    it("does not regrant restored local activity IDs after pending bookkeeping", async () => {
        const a = await syncReplica(memoryDav()); await a.service.check();
        const result = await a.state.patch("SYNC-1", { downloaded: true });
        const data = await a.backup.exportPortableData();
        expect(data).not.toHaveProperty(SYNC_PENDING_KEY);
        await a.backup.importData(data);
        await a.store.flushPending({ full: true });
        expect(a.store.canUndo(result.transactionId)).toBe(false);
        await expect(a.state.undoTransaction(result.transactionId)).rejects.toThrow("不能在本机撤销");
    });

    it("keeps pending work when computation is cancelled", async () => {
        const a = await syncReplica(memoryDav()); await a.service.check();
        await a.state.patch("SYNC-1", { downloaded: true });
        const abort = new AbortController(); abort.abort();
        await expect(a.store.flushPending({ work: new ComputationBudget({ signal: abort.signal }) })).rejects.toMatchObject({ name: "AbortError" });
        expect(a.values.get(SYNC_PENDING_KEY).domains.car_list).toBeGreaterThan(0);
        await a.store.flushPending();
        expect(a.values.get(SYNC_PENDING_KEY).domains).toEqual({});
    });
    it("returns a durable downloaded mark without reading or rewriting the full sync sidecar", async () => {
        const a = await syncReplica(memoryDav()); await a.service.check();
        a.forage.getItem.mockClear(); a.forage.setItem.mockClear();
        const marked = await a.state.patch("SYNC-1", { downloaded: true });
        expect(a.values.get("car_list")[0].stateFlags.downloaded).toBe(true);
        expect(a.forage.getItem.mock.calls.some(([key]) => key === SYNC_STATE_KEY)).toBe(false);
        expect(a.forage.setItem.mock.calls.some(([key]) => key === SYNC_STATE_KEY)).toBe(false);
        expect(a.store.canUndo(marked.transactionId)).toBe(true);
        await a.store.flushPending();
        expect((await a.store.read()).model.records["car_list/SYNC-1"].fields["flag:downloaded"].value).toBe(true);
    });

    it("allows a second mutation while reconciliation is computing outside the lock and retries its stale result", async () => {
        const a = await syncReplica(memoryDav()); await a.service.check();
        await a.state.patch("SYNC-1", { favorite: true });
        let resume, computing;
        const entered = new Promise(resolve => { computing = resolve; });
        const compute = a.store.computeReconciliation.bind(a.store);
        vi.spyOn(a.store, "computeReconciliation").mockImplementationOnce(async (...args) => {
            computing(); await new Promise(resolve => { resume = resolve; }); return compute(...args);
        });
        const drain = a.store.flushPending(); await entered;
        await a.state.patch("SYNC-1", { downloaded: true });
        resume(); await drain;
        const record = (await a.store.read()).model.records["car_list/SYNC-1"];
        expect(record.fields["flag:favorite"].value).toBe(true);
        expect(record.fields["flag:downloaded"].value).toBe(true);
    });

    it("recovers queued changes and local undo eligibility after the detail runtime is destroyed", async () => {
        const dav = memoryDav(), a = await syncReplica(dav); await a.service.check();
        const result = await a.state.patch("SYNC-1", { downloaded: true });
        const b = await a.restart();
        expect((await b.state.getActivityLog()).entries.find(entry => entry.id === result.transactionId).undoAvailable).toBe(true);
        await b.service.check();
        expect((await b.store.read()).model.records["car_list/SYNC-1"].fields["flag:downloaded"].value).toBe(true);
    });
});
