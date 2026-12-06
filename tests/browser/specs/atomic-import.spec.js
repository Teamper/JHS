import { expect, test } from "@playwright/test";
import { build } from "../../../node_modules/esbuild/lib/main.js";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CURRENT_DATA_VERSION } from "../../../src/core/constants.js";
import { fulfillHostFixtures, injectUserscriptRuntime } from "../harness/runtime.js";

const foragePath = fileURLToPath(new URL("../node_modules/localforage/dist/localforage.min.js", import.meta.url));
const bundled = await build({
    stdin: {
        contents: `
            import { IndexedDbStorageAdapter } from "./src/platform/userscript/indexeddb-storage-adapter.js";
            import { CacheService } from "./src/services/cache-service.js";
            const adapt = forage => new IndexedDbStorageAdapter(forage, localStorage, () => {}, () => {});
            window.atomic = {
                readAtomicSnapshot: (forage, keys) => adapt(forage).readAtomicSnapshot(keys),
                commitAtomicBatch: (forage, batch) => adapt(forage).commitAtomicBatch(batch),
                IndexedDbStorageAdapter, CacheService,
            };
        `,
        loader: "js",
        resolveDir: fileURLToPath(new URL("../../../", import.meta.url)),
    },
    bundle: true, write: false, format: "iife",
});

async function prepare(context, page) {
    await fulfillHostFixtures(context); await page.goto("https://javdb.com/");
    await page.addScriptTag({ path: foragePath });
    await page.addScriptTag({ content: bundled.outputFiles[0].text });
    await page.evaluate(async () => {
        window.forage = localforage.createInstance({ name: "JAV-JHS", storeName: "appData", driver: localforage.INDEXEDDB });
        await forage.setItem("car_list", ["old"]); await forage.setItem("setting", { old: true }); await forage.setItem("data_version", 3);
        window.expected = await atomic.readAtomicSnapshot(forage, ["car_list", "setting", "data_version"]);
    });
}
test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop-wide", "native IDB transaction owns one browser project"));

test("one native transaction commits all domains and survives a legacy localforage reopen", async ({ context, page }) => {
    await prepare(context, page);
    await page.evaluate(() => atomic.commitAtomicBatch(forage, { expected, puts: { car_list: ["new"], setting: { new: true } }, deletes: [] }));
    await page.reload(); await page.addScriptTag({ path: foragePath });
    expect(await page.evaluate(async () => {
        const legacy = localforage.createInstance({ name: "JAV-JHS", storeName: "appData" });
        return Promise.all([legacy.getItem("car_list"), legacy.getItem("setting"), legacy.getItem("data_version")]);
    })).toEqual([["new"], { new: true }, 3]);
});

for (const failAt of [1, 2, 3]) test(`abort queued write ${failAt} leaves the complete old database`, async ({ context, page }) => {
    await prepare(context, page);
    const result = await page.evaluate(async failAt => {
        const put = IDBObjectStore.prototype.put; let writes = 0;
        IDBObjectStore.prototype.put = function (...args) { if (++writes === failAt) throw new DOMException("injected quota failure", "QuotaExceededError"); return put.apply(this, args); };
        try { await atomic.commitAtomicBatch(forage, { expected, puts: { car_list: ["new"], setting: { new: true }, data_version: 3 }, deletes: [] }); return "unexpected"; }
        catch (error) { return error.name; }
        finally { IDBObjectStore.prototype.put = put; }
    }, failAt);
    expect(result).toBe("QuotaExceededError");
    expect(await page.evaluate(() => atomic.readAtomicSnapshot(forage, Object.keys(expected)))).toEqual({ car_list: { exists: true, value: ["old"] }, setting: { exists: true, value: { old: true } }, data_version: { exists: true, value: 3 } });
});

test("another tab changing the baseline aborts without publishing imported domains", async ({ context, page }) => {
    await prepare(context, page);
    const other = await context.newPage(); await other.goto("https://javdb.com/"); await other.addScriptTag({ path: foragePath });
    await other.evaluate(() => localforage.createInstance({ name: "JAV-JHS", storeName: "appData" }).setItem("setting", { otherTab: true }));
    expect(await page.evaluate(async () => { try { await atomic.commitAtomicBatch(forage, { expected, puts: { car_list: ["new"] }, deletes: [] }); } catch (error) { return error.code; } })).toBe("ATOMIC_IMPORT_CONFLICT");
    expect(await page.evaluate(() => forage.getItem("car_list"))).toEqual(["old"]);
});

test("automatic cache cleanup keeps a concurrent refresh visible to a third tab", async ({ context, page }) => {
    await prepare(context, page);
    const openCacheTab = async () => {
        const tab = await context.newPage();
        await tab.goto("https://javdb.com/");
        await tab.addScriptTag({ path: foragePath });
        await tab.addScriptTag({ content: bundled.outputFiles[0].text });
        return tab;
    };
    await page.evaluate(async () => {
        const storage = new atomic.IndexedDbStorageAdapter(forage, localStorage, () => {}, () => {});
        const cache = new atomic.CacheService({ storage });
        const commit = storage.commitAtomicBatch.bind(storage);
        storage.commitAtomicBatch = async batch => {
            await new Promise(resolve => { window.releaseCacheCommit = resolve; });
            return commit(batch);
        };
        await cache.set("race", "old", { scope: "public", ttlMs: 1000 });
        window.cachePrune = (async () => {
            // Advance only this tab's clock, leaving the writer and reader on real time.
            const now = Date.now;
            Date.now = () => now() + 2000;
            try { await cache.prunePublic(); }
            finally { Date.now = now; }
        })();
    });
    await page.waitForFunction(() => typeof window.releaseCacheCommit === "function");
    const writer = await openCacheTab();
    await writer.evaluate(async () => {
        const store = localforage.createInstance({ name: "JAV-JHS", storeName: "appData" });
        const storage = new atomic.IndexedDbStorageAdapter(store, localStorage, () => {}, () => {});
        await new atomic.CacheService({ storage }).set("race", "new", { scope: "public", ttlMs: 60_000 });
    });
    await page.evaluate(async () => {
        window.releaseCacheCommit();
        await window.cachePrune;
    });
    const reader = await openCacheTab();
    const result = await reader.evaluate(() => {
        const store = localforage.createInstance({ name: "JAV-JHS", storeName: "appData" });
        const storage = new atomic.IndexedDbStorageAdapter(store, localStorage, () => {}, () => {});
        return new atomic.CacheService({ storage }).get("race", { scope: "public" });
    });
    expect(result).toMatchObject({ hit: true, value: "new" });
});

test("real browser quota failure leaves every business domain unchanged", async ({ context, page }) => {
    const cdp = await context.newCDPSession(page);
    // Set the quota before opening IDB so an earlier transaction cannot reuse
    // a previously granted backend space reservation.
    await cdp.send("Storage.overrideQuotaForOrigin", { origin: "https://javdb.com", quotaSize: 1024 * 1024 });
    try {
        await prepare(context, page);
        expect(await page.evaluate(async () => {
            const bytes = new Uint8Array(4 * 1024 * 1024);
            for (let offset = 0; offset < bytes.length; offset += 65536) crypto.getRandomValues(bytes.subarray(offset, offset + 65536));
            try { await atomic.commitAtomicBatch(forage, { expected, puts: { setting: { new: true }, car_list: [{ bytes }] }, deletes: [] }); return "unexpected"; }
            catch (error) { return error.name; }
        })).toBe("QuotaExceededError");
        expect(await page.evaluate(() => Promise.all([forage.getItem("car_list"), forage.getItem("setting")]))).toEqual([["old"], { old: true }]);
    } finally { await cdp.send("Storage.overrideQuotaForOrigin", { origin: "https://javdb.com" }); }
});

test("unsupported drivers and an already cancelled import never queue business writes", async ({ context, page }) => {
    await prepare(context, page);
    expect(await page.evaluate(async () => {
        try { await atomic.commitAtomicBatch({ ready: async () => {}, driver: () => "localStorageWrapper" }, { expected, puts: { car_list: ["new"] }, deletes: [] }); }
        catch (error) { return error.code; }
    })).toBe("ATOMIC_IMPORT_UNAVAILABLE");
    expect(await page.evaluate(async () => {
        const cancel = new AbortController(); cancel.abort();
        try { await atomic.commitAtomicBatch(forage, { expected, puts: { car_list: ["new"] }, deletes: [], signal: cancel.signal }); }
        catch (error) { return error.name; }
    })).toBe("AbortError");
    expect(await page.evaluate(() => forage.getItem("car_list"))).toEqual(["old"]);
});

test("closing a page during pending writes rolls back for an old-reader tab", async ({ context, page }) => {
    await prepare(context, page);
    await page.evaluate(() => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...args) {
            const request = put.apply(this, args), store = this;
            request.addEventListener("success", () => { window.writeStarted = true; const hold = () => store.get("car_list").addEventListener("success", hold); hold(); });
            return request;
        };
        void atomic.commitAtomicBatch(forage, { expected, puts: { car_list: ["new"], setting: { new: true } }, deletes: [] }).catch(() => {});
    });
    await expect.poll(() => page.evaluate(() => window.writeStarted)).toBe(true);
    await page.close();
    const reader = await context.newPage(); await reader.goto("https://javdb.com/"); await reader.addScriptTag({ path: foragePath });
    expect(await reader.evaluate(async () => {
        const old = localforage.createInstance({ name: "JAV-JHS", storeName: "appData" });
        return Promise.all([old.getItem("car_list"), old.getItem("setting")]);
    })).toEqual([["old"], { old: true }]);
});

test("partial import produces exactly one pre-import snapshot and rejects a future backup", async ({ context, page }) => {
    await fulfillHostFixtures(context); await page.goto("https://javdb.com/"); await injectUserscriptRuntime(page);
    const result = await page.evaluate(async () => {
        const { storage, backup } = window.__jhsBrowserDiagnostics.detailServices;
        const exported = await backup.exportData();
        await storage.set("car_list", [{ carNum: "OLD-123", url: "/v/old" }]);
        await backup.importData({ data_version: 3, car_list: [] });
        const snapshots = await storage.get("snapshots");
        let future;
        try { await backup.importData({ ...exported, data_version: 9999 }); } catch (error) { future = error.message; }
        return { snapshots, future };
    });
    expect(result.snapshots.filter(item => item.type === "auto-import" || item.source === "auto-import")).toHaveLength(1);
    expect(result.future).toBeTruthy();
});

test("an older destination migrates in memory and commits the partial import as one database", async ({ context, page }) => {
    await fulfillHostFixtures(context); await page.goto("https://javdb.com/"); await injectUserscriptRuntime(page);
    const result = await page.evaluate(async () => {
        const { storage, backup } = window.__jhsBrowserDiagnostics.detailServices;
        await storage.set("data_version", 1);
        await storage.set("car_list", [{ carNum: "OLD-123", url: "/v/old", status: "favorite" }]);
        await backup.importData({ data_version: 1, blacklist: ["Keep actor"] });
        const legacy = localforage.createInstance({ name: "JAV-JHS", storeName: "appData" });
        return { version: await legacy.getItem("data_version"), cars: await legacy.getItem("car_list"), blacklist: await legacy.getItem("blacklist") };
    });
    expect(result.version).toBe(CURRENT_DATA_VERSION);
    expect(result.cars).toHaveLength(1); expect(result.cars[0].carNum).toBe("OLD-123");
    expect(result.blacklist).toEqual(["Keep actor"]);
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
    const legacySource = execFileSync("git", ["show", "8e2e9b8baefe99b13125f559e83ac98dd08cd02d:JHS.user.js"], {
        cwd: repoRoot, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    });
    const legacyPage = await context.newPage(); await legacyPage.goto("https://javdb.com/");
    await injectUserscriptRuntime(legacyPage, { userscriptSource: legacySource, version: "6.5.1", preserveStorage: true, realFeedback: true, expectBootstrapError: "更新版本" });
    await expect(legacyPage.locator(".toastify,#jhs-bootstrap-error")).toContainText("更新版本");
    expect(await legacyPage.evaluate(async () => {
        const store = window.localforage.createInstance({name:"JAV-JHS",storeName:"appData"});
        return {version:await store.getItem("data_version"),cars:await store.getItem("car_list"),blacklist:await store.getItem("blacklist")};
    })).toEqual(result);
});
