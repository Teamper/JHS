import { afterEach, expect, it, vi } from "vitest";
import { memoryDav, syncReplica } from "./helpers/webdav-sync-fixture.js";
import { ONE115_SYNC_CONFIG, ONE115_SYNC_KEYS } from "../src/services/one115-sync-service.js";
import { offlineForSettings } from "../src/services/offline-service.js";
import { SYNC_STATE_KEY } from "../src/core/webdav-sync-store.js";
import { SYNC_PENDING_KEY } from "../src/core/sync-pending-ledger.js";
import { decryptPortableBackup } from "../src/core/credential-crypto.js";
import golden from "./fixtures/sync-v1-interop.json";

afterEach(() => vi.unstubAllGlobals());
async function replica() {
    const a = await syncReplica(memoryDav(), { data: { data_version: 4, car_list: [{ carNum: "ABC-101" }] } });
    const files = new Map([[golden.android.name, golden.android.content]]);
    const offline = {
        uid: "12345",
        getAccountIdentity: vi.fn(async () => ({ accountId: offline.uid })),
        syncDirectory: vi.fn(async () => "55"),
        syncEntries: vi.fn(async () => [...files.keys()].map(name => ({ folderId: "55", name, fileId: name }))),
        uploadSmallFile: vi.fn(async (_, upload, options) => {
            await options.beforeDispatch();
            expect(upload.purpose).toBe("sync");
            files.set(upload.filename, new TextDecoder().decode(upload.bytes));
            return { success: true, fileId: upload.filename };
        }),
        downloadSnapshot: vi.fn(async row => files.get(row.name)),
        pruneSnapshot: vi.fn(async row => files.delete(row.name)),
    };
    a.storage.port.getValue = async key => a.values.get(key);
    a.storage.port.setValue = async (key, value) => a.values.set(key, value);
    offlineForSettings.set(a.settings, offline);
    a.service.attachOne115();
    const sync = a.service.one115;
    sync.store.enabled = true;
    await sync.enable();
    return { ...a, files, offline, sync };
}

it("joins Android after a recovery point and preserves independent DAV records, credentials and pending bytes", async () => {
    const a = await replica();
    await a.settings.patch({ webDavPassword: "excluded", webDavUsername: "excluded" });
    const dav = a.values.get(SYNC_STATE_KEY);
    dav.pending = { name: "unchanged", content: "still here" };
    await a.sync.syncNow();
    expect((await a.sync.status()).message).toBe("");
    expect(a.values.get("snapshots")[0].data.car_list).toEqual([{ carNum: "ABC-101" }]);
    expect(a.values.get("car_list").map(item => item.carNum).sort()).toEqual(["ABC-101", "JHS-115"]);
    const state = a.values.get(ONE115_SYNC_KEYS.stateKey);
    expect(state.replicaId).not.toBe(dav.replicaId);
    expect(a.values.get(SYNC_STATE_KEY)).toEqual(dav);
    expect(a.values.get(ONE115_SYNC_KEYS.pendingKey).replicaId).not.toEqual(a.values.get(SYNC_PENDING_KEY).replicaId);
    const content = await decryptPortableBackup([...a.files.values()].at(-1));
    expect(JSON.parse(content)).toMatchObject({ schema: 1, dataVersion: 4 });
    expect(content).not.toMatch(/excluded|webDavPassword|one115_sync_config|cookie|token/i);
    await a.sync.disable();
    const calls = a.offline.getAccountIdentity.mock.calls.length;
    await a.sync.runAutomatic();
    expect(a.offline.getAccountIdentity).toHaveBeenCalledTimes(calls);
});
it("aborts before merging on an account switch during a download", async () => {
    const a = await replica();
    a.offline.downloadSnapshot.mockImplementationOnce(async () => { a.offline.uid = "999"; return golden.android.content; });
    await a.sync.syncNow();
    expect(a.values.get(ONE115_SYNC_CONFIG).binding).toBe("");
    expect(a.values.get("car_list")).toEqual([{ carNum: "ABC-101" }]);
    expect(a.offline.uploadSmallFile).not.toHaveBeenCalled();
});
it.each(["future", "corrupt"])("preserves local records on %s snapshots", async kind => {
    const a = await replica();
    a.files.clear();
    a.files.set(kind === "future" ? golden.android.name.replace("v1", "v2") : golden.android.name, "broken");
    await a.sync.syncNow();
    expect(a.values.get("car_list")).toEqual([{ carNum: "ABC-101" }]);
    expect(a.offline.uploadSmallFile).not.toHaveBeenCalled();
    expect(a.offline.pruneSnapshot).not.toHaveBeenCalled();
    expect((await a.sync.status()).paused).toBe(kind === "future");
});
it("reuses pending bytes on retry and only prunes locally published history", async () => {
    const a = await replica();
    a.offline.uploadSmallFile.mockRejectedValueOnce(new Error("offline"));
    await a.sync.syncNow();
    const pending = a.values.get(ONE115_SYNC_KEYS.stateKey).pending;
    expect(pending.content).toBeTruthy();
    await a.sync.syncNow();
    expect(a.files.get(pending.name)).toBe(pending.content);
    await a.settings.patch({ webDavSyncKeepCount: 3, webDavSyncHistoryDays: 0 });
    for (let n = 1; n <= 4; n++) {
        await a.state.patch("XYZ-" + n, { favorite: true });
        a.advance(6000);
        await a.sync.syncNow();
    }
    expect(a.files.size).toBe(4);
    expect(a.files.has(golden.android.name)).toBe(true);
    expect(a.offline.pruneSnapshot).toHaveBeenCalledTimes(2);
});

it("cancels a late download on disable without committing a journal or upload", async () => {
    const a = await replica();
    a.offline.downloadSnapshot.mockImplementationOnce(async () => {
        await a.sync.disable();
        return golden.android.content;
    });
    await a.sync.syncNow();
    expect(a.values.get(ONE115_SYNC_CONFIG).binding).toBe("");
    expect(a.values.has(ONE115_SYNC_KEYS.journalKey)).toBe(false);
    expect(a.values.get("car_list")).toEqual([{ carNum: "ABC-101" }]);
    expect(a.offline.uploadSmallFile).not.toHaveBeenCalled();
});

it("joins automatically at startup and stops scheduling after logout", async () => {
    const { LifecycleScope } = await import("../src/core/lifecycle-scope.js");
    const a = await replica();
    const doc = Object.assign(new EventTarget(), { hidden: false });
    const scope = new LifecycleScope("test-one115");
    a.sync.engine.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
    a.offline.accountEvents = new EventTarget();
    try {
        a.sync.start(scope, doc);
        await vi.waitFor(() => expect(a.values.get(ONE115_SYNC_KEYS.stateKey).lastSuccessAt).toBeGreaterThan(0), { timeout: 10000 });
        a.offline.accountEvents.dispatchEvent(new Event("changed"));
        await vi.waitFor(() => expect(a.values.get(ONE115_SYNC_CONFIG).binding).toBe(""));
        expect(a.sync.engine.timer).toBe(0);
    } finally { scope.dispose(); }
}, 15000);

it("keeps 115 consent in the full settings draft until the shared save and supports discard", async () => {
    const { JSDOM } = await import("jsdom");
    const { default: jquery } = await import("jquery");
    const { LifecycleScope } = await import("../src/core/lifecycle-scope.js");
    const { FullSettingsSession } = await import("../src/ui/settings/full-settings-session.js");
    const { mountOne115SyncPanel } = await import("../src/features/settings/one115-sync-panel.js");
    const dom = new JSDOM('<div id="root"><div id="cloud-backup-panel"></div></div>');
    const $ = jquery(dom.window);
    const settings = Object.assign(new EventTarget(), { snapshot: () => ({}) });
    const session = new FullSettingsSession(settings);
    const scope = new LifecycleScope("panel");
    let enabled = false;
    const service = Object.assign(new EventTarget(), {
        status: async () => ({ enabled }), enable: vi.fn(async () => { enabled = true; }), disable: vi.fn(),
    });
    try {
        mountOne115SyncPanel($("#root"), { jquery: $, one115Sync: service, draftSettings: session, scope });
        await vi.waitFor(() => expect($("#one115SyncEnabled").prop("disabled")).toBe(false));
        const toggle = $("#one115SyncEnabled")[0];
        toggle.click();
        expect(session.extraDirtyCount()).toBe(1);
        expect(service.enable).not.toHaveBeenCalled();
        session.discard();
        expect(toggle.checked).toBe(false);
        toggle.click();
        expect(await session.saveEditors(session.captureEditors())).toEqual([]);
        expect(service.enable).toHaveBeenCalledOnce();
        expect(session.snapshot()).toEqual({});
        expect(session.extraDirtyCount()).toBe(0);
    } finally { scope.dispose(); session.dispose(); dom.window.close(); }
}, 20000);

it("does not re-enable when a login check returns after disable", async () => {
    const a = await replica();
    a.offline.getAccountIdentity.mockImplementationOnce(async () => {
        await a.sync.disable();
        return { accountId: a.offline.uid };
    });
    await expect(a.sync.enable()).rejects.toMatchObject({ name: "AbortError" });
    expect((await a.sync.status()).enabled).toBe(false);
});
