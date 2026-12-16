import { storageFromForage } from "./helpers/atomic-storage.js";
import { afterEach, expect, it, vi } from "vitest";
import { StateService } from "../src/core/state-service.js";
import { StorageMutationCoordinator } from "../src/core/storage-mutation-coordinator.js";
import { WebDavSyncStore, SYNC_STATE_KEY } from "../src/core/webdav-sync-store.js";
import { SYNC_PENDING_KEY } from "../src/core/sync-pending-ledger.js";

afterEach(() => vi.unstubAllGlobals());
async function fixture({ unavailable = false, fail = false } = {}) {
    vi.stubGlobal("utils", { getNowStr: () => "2026-11-05T00:00:00.000Z" });
    vi.stubGlobal("window", { location: { href: "https://javdb.com/" } });
    const values = new Map([["car_list", [{ carNum: "ABC-123", stateFlags: { favorite: false } }]]]);
    const forage = {
        getItem: async key => structuredClone(values.get(key) ?? null),
        setItem: vi.fn(async (key, value) => { values.set(key, structuredClone(value)); }),
        removeItem: async key => values.delete(key),
    };
    const coordinator = new StorageMutationCoordinator({ lockManager: null });
    const commitLockedBatch = vi.fn(async ({ puts }) => {
        if (unavailable) return false;
        const staged = structuredClone(puts);
        if (fail) throw new Error("injected native abort");
        for (const [key, value] of Object.entries(staged)) values.set(key, value);
        return true;
    });
    const storage = storageFromForage(forage, { commitLockedBatch });
    const sync = new WebDavSyncStore({ storage, coordinator });
    await sync.initialize(); sync.enabled = true;
    coordinator.observer = sync;
    storage.beforeWrite = key => sync.capture(key);
    const state = new StateService(storage, { emit: vi.fn() }, coordinator, { sync });
    forage.setItem.mockClear();
    return { state, storage, forage, commitLockedBatch, values, sync };
}
it("uses one locked ledger revision for the entire reconciliation snapshot", async () => {
    const f = await fixture();
    try {
        f.sync.releaseSnapshots();
        const reads = vi.spyOn(f.sync.ledger, "read");
        await f.sync.coordinator.runExclusive(() => f.sync.captureReconciliation(null));
        expect(reads).toHaveBeenCalledTimes(1);
    } finally { f.sync.dispose(); }
});
it("commits business data, activity, and sync receipt together", async () => {
    const f = await fixture();
    try {
        const result = await f.state.toggle("ABC-123", "favorite");
        expect(f.values.get("car_list")[0].stateFlags.favorite).toBe(true);
        expect(f.values.get("activity_log").entries[0].commitState).toBe("committed");
        expect(f.values.get(SYNC_PENDING_KEY).localUndoIds).toContain(result.transactionId);
        expect(f.forage.setItem.mock.calls.some(([key]) => key === "mutation_journal")).toBe(false);
        expect(f.commitLockedBatch).toHaveBeenCalledOnce();
        expect(f.sync.canUndo(result.transactionId)).toBe(true);
    } finally { f.sync.dispose(); }
});
it("aborts every prepared domain and receipt when the native transaction fails", async () => {
    const f = await fixture({ fail: true });
    const before = structuredClone([...f.values]);
    try {
        await expect(f.state.toggle("ABC-123", "favorite")).rejects.toThrow("native abort");
        expect([...f.values]).toEqual(before);
        expect(f.commitLockedBatch).toHaveBeenCalledOnce();
    } finally { f.sync.dispose(); }
});
it("reuses metadata only while all ledger revision fields match", async () => {
    const f = await fixture();
    try {
        await f.sync.read();
        const read = vi.spyOn(f.sync, "read");
        const cached = await f.sync.readMetadata();
        expect(read).not.toHaveBeenCalled();
        expect(cached.model).toBeUndefined();
        await f.state.toggle("ABC-123", "favorite");
        expect((await f.sync.readMetadata()).dirty).toBe(true);
        expect(read).toHaveBeenCalledOnce();
    } finally { f.sync.dispose(); }
});
it("reuses only database-owned round records and overlays fresh local receipts", async () => {
    const f = await fixture();
    try {
        await f.sync.readForRound();
        const read = vi.spyOn(f.sync, "read");
        const changed = await f.state.toggle("ABC-123", "favorite");
        const snapshot = await f.sync.readForRound();
        expect(snapshot.dirty).toBe(true);
        expect(f.sync.canUndo(changed.transactionId)).toBe(true);
        expect(read).not.toHaveBeenCalled();
        snapshot.model.records["test"] = {};
        expect((await f.sync.readForRound()).model.records.test).toBeUndefined();
    } finally { f.sync.dispose(); }
});
it("does not refill released snapshots from an in-flight database read", async () => {
    const f = await fixture();
    let release, entered;
    const gate = new Promise(resolve => { release = resolve; });
    const reading = new Promise(resolve => { entered = resolve; });
    const original = f.forage.getItem;
    vi.spyOn(f.forage, "getItem").mockImplementation(async key => {
        if (key === SYNC_STATE_KEY) { entered(); await gate; }
        return original(key);
    });
    try {
        const pending = f.sync.readForRound();
        await reading; f.sync.releaseSnapshots(); release(); await pending;
        const reads = vi.mocked(f.forage.getItem);
        reads.mockClear();
        await f.sync.readForRound();
        expect(reads).toHaveBeenCalledWith(SYNC_STATE_KEY);
        reads.mockClear();
        await f.sync.readForRound();
        expect(reads).not.toHaveBeenCalledWith(SYNC_STATE_KEY);
    } finally { f.sync.dispose(); }
});
it("waits for the sidecar commit before caching an advanced ledger revision", async () => {
    const f = await fixture();
    let release, entered;
    const gate = new Promise(resolve => { release = resolve; });
    const writing = new Promise(resolve => { entered = resolve; });
    const original = f.forage.setItem.getMockImplementation();
    vi.spyOn(f.forage, "setItem").mockImplementation(async (key, value) => {
        if (key === SYNC_STATE_KEY) { entered(); await gate; }
        return original(key, value);
    });
    try {
        const writer = f.sync.update(state => { state.counter = 99; });
        await writing;
        // An unlocked compatibility read may observe the previous graph, but
        // it must never publish it into a revision-validated reusable cache.
        expect((await f.sync.read()).counter).not.toBe(99);
        const round = f.sync.readForRound(), metadata = f.sync.readMetadata();
        release(); await writer;
        expect((await round).counter).toBe(99);
        expect((await metadata).counter).toBe(99);
        expect((await f.sync.readForRound()).counter).toBe(99);
    } finally { release(); f.sync.dispose(); }
});
it("records poll windows without rewriting model graphs and fences later errors", async () => {
    const f = await fixture();
    try {
        const before = await f.sync.ledger.read();
        await f.sync.recordCheck("profile", 100, 30100, async () => {});
        expect(f.forage.setItem.mock.calls.map(([key]) => key)).toEqual([SYNC_PENDING_KEY]);
        expect((await f.sync.ledger.read()).metadataRevision).toBe(before.metadataRevision);
        expect(await f.sync.readMetadata()).toMatchObject({ checkedRevision: "profile", lastCheckAt: 100, nextCheckAt: 30100, error: "", paused: false });
        await f.sync.update(state => { state.error = "later failure"; state.retryAt = 99999; state.paused = true; });
        expect(await f.sync.readMetadata()).toMatchObject({ error: "later failure", retryAt: 99999, paused: true });
    } finally { f.sync.dispose(); }
});
it("does not persist a late poll receipt after cancellation", async () => {
    const f = await fixture();
    let checks = 0;
    try {
        const before = structuredClone([...f.values]);
        await expect(f.sync.recordCheck("profile", 100, 30100, async () => {
            if (++checks === 2) throw new DOMException("cancelled", "AbortError");
        })).rejects.toHaveProperty("name", "AbortError");
        expect([...f.values]).toEqual(before);
    } finally { f.sync.dispose(); }
});
it("uses the existing journal when native capability is unavailable before writes", async () => {
    const f = await fixture({ unavailable: true });
    try {
        await f.state.toggle("ABC-123", "favorite");
        expect(f.forage.setItem.mock.calls.some(([key]) => key === "mutation_journal")).toBe(true);
        expect(f.values.get("car_list")[0].stateFlags.favorite).toBe(true);
        expect(f.values.has("mutation_journal")).toBe(false);
        expect(f.values.has(SYNC_STATE_KEY)).toBe(true);
    } finally { f.sync.dispose(); }
});
