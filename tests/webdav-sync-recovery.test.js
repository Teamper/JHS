import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryDav, syncReplica } from "./helpers/webdav-sync-fixture.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { ACTRESS_PROFILE_BACKFILL_KEY, createActressProfileBackfillState } from "../src/core/actress-profile-backfill-state.js";

afterEach(() => vi.unstubAllGlobals());

describe("selected WebDAV recovery", () => {
    it.each([true, false])("both recovery previews report loss of undo only when restoring data=%s", async data => {
        const dav = memoryDav(), a = await syncReplica(dav, { data: { data_version: 4, setting: { themeMode: "light" } } });
        const first = await a.state.patch("SYNC-1", { favorite: true });
        await a.service.check();
        const file = [...dav.files.keys()][0];
        await a.state.patch("SYNC-2", { watched: true });
        await a.settings.set("themeMode", "dark");
        const selection = { data, preferences: !data };
        const inline = await a.service.previewRecovery(file, false, undefined, selection);
        const session = await a.service.createRecoveryPreview(file, false, undefined, selection);
        for (const { diff } of [inline, session]) {
            expect(diff.resetUndo).toBe(data);
            expect(diff.stores.activity_log).toMatchObject({ oldCount: 2, newCount: data ? 1 : 2 });
        }
        await a.service.applyRecoveryPreview(session.previewId);
        expect(a.store.canUndo(first.transactionId)).toBe(!data);
    });

    it("preserves a new local operation committed after the import releases its lock", async () => {
        const dav = memoryDav(), a = await syncReplica(dav); await a.service.check();
        const file = [...dav.files.keys()][0], importData = a.backup.importDataWithGuard.bind(a.backup);
        let fresh;
        vi.spyOn(a.backup, "importDataWithGuard").mockImplementationOnce(async (...args) => {
            await importData(...args);
            fresh = await a.state.patch("AFTER-201", { downloaded: true });
        });
        await a.service.restore(file, false, undefined, { data: true, preferences: false });
        expect(a.store.canUndo(fresh.transactionId)).toBe(true);
        await expect(a.state.undoTransaction(fresh.transactionId)).resolves.toBeTruthy();
    });
    it.each([
        ["preferences", { preferences: true, data: false }, false],
        ["data", { preferences: false, data: true }, false],
        ["layout", { preferences: false, data: false }, true],
    ])("preserves unselected concurrent changes when restoring %s", async (_name, selection, layout) => {
        const dav = memoryDav(), a = await syncReplica(dav, { data: { setting: { themeMode: "dark", containerColumns: 7 }, filter_keyword_title: ["before"] } });
        await a.service.check();
        const file = [...dav.files.keys()][0];
        const checkpoint = { ...createActressProfileBackfillState("before"), initialized: true, entries: { actor: 1000 } };
        a.values.set(ACTRESS_PROFILE_BACKFILL_KEY, checkpoint);
        await a.settings.patch({ themeMode: "light", containerColumns: 2 });
        const original = a.backup.importDataWithGuard.bind(a.backup);
        vi.spyOn(a.backup, "importDataWithGuard").mockImplementationOnce(async (...args) => {
            // Another writer commits after restore starts, before it acquires the lock.
            await a.state.patch(["CONCURRENT-1"], { favorite: true });
            await a.settings.patch({ themeMode: "system", containerColumns: 4 });
            await a.coordinator.runExclusive(() => a.storage.set("filter_keyword_title", ["before", "concurrent-new"]));
            return original(...args);
        });
        await a.service.restore(file, layout, undefined, selection);
        expect(a.values.get("setting")).toMatchObject({ themeMode: selection.preferences ? "dark" : "system", containerColumns: layout ? 7 : 4 });
        expect(a.values.get("filter_keyword_title")).toEqual(selection.data ? ["before"] : ["before", "concurrent-new"]);
        expect(a.values.get("car_list").map(car => car.carNum)).toEqual(selection.data ? [] : ["CONCURRENT-1"]);
        const backfill = a.values.get(ACTRESS_PROFILE_BACKFILL_KEY);
        if (selection.data) {
            expect(backfill).toEqual(createActressProfileBackfillState(expect.any(String)));
            expect(backfill.generation).not.toBe(checkpoint.generation);
        } else expect(backfill).toEqual(checkpoint);
        const snapshot = a.values.get("snapshots").find(item => item.source === "auto-restore");
        expect(snapshot).toBeTruthy();
    });

    it("allows explicit recovery while paused without publishing until resumed", async () => {
        const dav = memoryDav(), a = await syncReplica(dav, { data: { setting: { themeMode: "dark" } } });
        await a.service.check(); const file = [...dav.files.keys()][0];
        await a.settings.set("themeMode", "light"); await a.service.check();
        await a.service.pause(true);
        const writes = dav.client.writeSyncFile.mock.calls.length, scope = new LifecycleScope("recovery");
        expect((await a.service.listRecoveryFiles(scope)).some(item => item.name === file)).toBe(true);
        await a.service.restore(file, false, scope, { preferences: true, data: false });
        expect(a.values.get("setting").themeMode).toBe("dark");
        expect(await a.shared.paused()).toBe(true);
        await a.service.check(); expect(dav.client.writeSyncFile).toHaveBeenCalledTimes(writes);
        await a.service.pause(false); expect(dav.client.writeSyncFile).toHaveBeenCalledTimes(writes + 1);
        scope.dispose();
    });

    it.each(["connection", "lifecycle"])("still cancels recovery when its %s changes before commit", async cause => {
        const dav = memoryDav(), a = await syncReplica(dav, { data: { setting: { themeMode: "dark" } } });
        await a.service.check(); const file = [...dav.files.keys()][0];
        await a.settings.set("themeMode", "light"); await a.service.pause(true);
        const scope = new LifecycleScope("recovery"), original = a.backup.importDataWithGuard.bind(a.backup);
        vi.spyOn(a.backup, "importDataWithGuard").mockImplementationOnce(async (...args) => {
            if (cause === "connection") a.shared.revision = "new-connection";
            else scope.dispose();
            return original(...args);
        });
        await expect(a.service.restore(file, false, scope, { preferences: true, data: false })).rejects.toMatchObject({ name: "AbortError" });
        expect(a.values.get("setting").themeMode).toBe("light");
        scope.dispose();
    });

    it("supports serializable three-step recovery preview sessions across JSON boundaries", async () => {
        const dav = memoryDav(), a = await syncReplica(dav, { data: { setting: { themeMode: "dark" } } });
        await a.service.check();
        const file = [...dav.files.keys()][0];
        await a.settings.set("themeMode", "light");
        const scope = new LifecycleScope("recovery-session");

        const rawSession = await a.service.createRecoveryPreview(file, false, scope, { preferences: true, data: false });
        const serialized = JSON.parse(JSON.stringify(rawSession));
        expect(serialized.previewId).toEqual(expect.any(String));
        expect(serialized.diff).toBeTruthy();
        expect("apply" in serialized).toBe(false);

        await a.service.applyRecoveryPreview(serialized.previewId, scope);
        expect(a.values.get("setting").themeMode).toBe("dark");
        await expect(a.service.applyRecoveryPreview(serialized.previewId, scope)).rejects.toThrow("过期或已取消");

        await a.settings.set("themeMode", "light");
        const cancelled = await a.service.createRecoveryPreview(file, false, scope, { preferences: true, data: false });
        expect(a.service.cancelRecoveryPreview(cancelled.previewId)).toBe(true);
        expect(a.service.cancelRecoveryPreview(cancelled.previewId)).toBe(false);
        await expect(a.service.applyRecoveryPreview(cancelled.previewId, scope)).rejects.toThrow("过期或已取消");
        scope.dispose();
    });
});
