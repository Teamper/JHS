import { describe, it, expect, vi } from "vitest";
import { EXTENSION_STATE_METHODS, encodeRequestData, pack, unpack, checkMessage, CHANNEL, unwrapResponse } from "../src/contracts/extension-protocol.js";
import { ExtensionHttpAdapter } from "../src/platform/http-adapter.js";
import { JhsError } from "../../../src/core/jhs-error.js";
import { StateService } from "../../../src/core/state-service.js";
import { RemoteSettings } from "../src/services/extension-settings-service.js";
import { SettingsService } from "../../../src/services/settings-service.js";
import { formatBlacklistScanFeedback } from "../src/app/workbench-views.js";
import { LifecycleScope } from "../../../src/core/lifecycle-scope.js";
import { memoryDav, syncReplica } from "../../../tests/helpers/webdav-sync-fixture.js";

describe("extension messaging", () => {
    it("preserves domain values through Chrome JSON serialization", () => {
        const input = { missing: undefined, reserved: { $jhs: "map", value: "ordinary user data" }, map: new Map([["ABC-123", { flags: new Set(["favorite"]) }]]), bytes: new Uint8Array([0, 255]).buffer };
        const result = unpack(JSON.parse(JSON.stringify(pack(input))));
        expect(result).toEqual(input);
    });
    it("keeps ordinary user objects with $jhs: form-data escaped safely", () => {
        const input = { $jhs: "form-data", entries: [["a", "b"]] };
        expect(unpack(JSON.parse(JSON.stringify(pack(input))))).toEqual(input);
    });
    it("round-trips FormData string fields and Blob/File bytes through JSON messaging", async () => {
        // 115 cleanup fields
        const cleanupForm = new FormData();
        cleanupForm.append("hash[0]", "DEAD0001");
        cleanupForm.append("hash[1]", "DEAD0002");
        const encodedCleanup = await encodeRequestData(cleanupForm);
        const restoredCleanup = unpack(JSON.parse(JSON.stringify(pack(encodedCleanup))));
        expect(restoredCleanup).toBeInstanceOf(FormData);
        expect(restoredCleanup.get("hash[0]")).toBe("DEAD0001");
        expect(restoredCleanup.get("hash[1]")).toBe("DEAD0002");

        // Image search binary Blob/File upload
        const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255, 42]);
        const imageForm = new FormData();
        imageForm.append("image", new Blob([imageBytes], { type: "image/png" }), "jhs-image");
        const encodedImage = await encodeRequestData(imageForm);
        const restoredImage = unpack(JSON.parse(JSON.stringify(pack(encodedImage))));
        expect(restoredImage).toBeInstanceOf(FormData);
        const restoredFile = restoredImage.get("image");
        expect(restoredFile).toBeInstanceOf(Blob);
        expect(restoredFile.type).toBe("image/png");
        expect(restoredFile.name).toBe("jhs-image");
        expect(Array.from(new Uint8Array(await restoredFile.arrayBuffer()))).toEqual(Array.from(imageBytes));
    });
    it("encodes FormData bodies inside ExtensionHttpAdapter before calling the transport client", async () => {
        let transmitted;
        const client = {
            call: vi.fn(async (_method, args) => {
                transmitted = unpack(JSON.parse(JSON.stringify(pack(args[0]))));
                return { status: 200, response: { state: true }, responseText: '{"state":true}', finalUrl: "https://webapi.115.com/rb/delete", responseHeaders: "" };
            }),
        };
        const adapter = new ExtensionHttpAdapter(client, /** @type {any} */ ({}), false);
        const form = new FormData();
        form.append("hash[0]", "HASH-999");
        await adapter.request({ url: "https://webapi.115.com/rb/delete", method: "POST", body: form, responseType: "json" });
        expect(transmitted.data).toBeInstanceOf(FormData);
        expect(transmitted.data.get("hash[0]")).toBe("HASH-999");
    });
    it("aligns EXTENSION_STATE_METHODS with StateService public write/read methods", () => {
        const localOnlyMethods = new Set([
            "getCommittedListSnapshot",
            "clearCommittedListSnapshot",
            "pruneNewVideoByTitleKeywordWithoutLock",
            "recoverPendingTransaction",
            "recoverPendingTransactionWithoutLock",
        ]);
        const stateMethods = Object.getOwnPropertyNames(StateService.prototype)
            .filter(name => name !== "constructor" && !name.startsWith("_"));
        const allow = new Set(EXTENSION_STATE_METHODS);
        const missing = stateMethods.filter(name => !allow.has(name) && !localOnlyMethods.has(name));
        const extra = EXTENSION_STATE_METHODS.filter(name => !stateMethods.includes(name));
        expect(missing).toEqual([]);
        expect(extra).toEqual([]);
        for (const required of ["updateOfflineVerification", "clearFinishedOfflineHistory", "removeBlacklistActors", "removeBlacklistedMovie"]) {
            expect(allow.has(required)).toBe(true);
        }
    });
    it("round-trips WebDAV recovery preview through extension pack -> JSON -> unpack and applies by previewId", async () => {
        const dav = memoryDav();
        const replica = await syncReplica(dav, { data: { setting: { themeMode: "dark" } } });
        await replica.service.check();
        const file = [...dav.files.keys()][0];
        await replica.settings.set("themeMode", "light");
        const scope = new LifecycleScope("ext-test:recovery");
        const rawPreview = await replica.service.createRecoveryPreview(file, false, scope, { preferences: true, data: false });
        const wirePreview = unpack(JSON.parse(JSON.stringify(pack(rawPreview))));
        expect(wirePreview.previewId).toBe(rawPreview.previewId);
        expect(wirePreview.diff).toBeTruthy();
        expect(typeof wirePreview.apply).toBe("undefined");

        const applyArgs = unpack(JSON.parse(JSON.stringify(pack([wirePreview.previewId]))));
        const serverScope = new LifecycleScope("ext-domain:apply");
        await replica.service.applyRecoveryPreview(applyArgs[0], serverScope);
        expect(replica.values.get("setting").themeMode).toBe("dark");
        serverScope.dispose();
        scope.dispose();
    });
    it("formats manual blacklist scan feedback for executed and skipped results", () => {
        expect(formatBlacklistScanFeedback({ attempted: false })).toContain("跳过");
        expect(formatBlacklistScanFeedback({ attempted: true, completed: true, success: 3, parseFailed: 0, networkFailed: 0, skippedStopped: 1, skippedInterval: 0, skippedHost: 0 })).toContain("成功 3");
    });
    it("checks the message boundary", () => {
        expect(() => checkMessage({ channel: CHANNEL, id: "request", method: "state.patch", args: [] })).not.toThrow();
        expect(() => checkMessage({ channel: CHANNEL, id: "request", method: "state.patch", args: {} })).toThrow();
    });
    it("preserves request error classification across the message boundary", () => {
        expect(() => unwrapResponse({ ok: false, error: { code: "HOST_PERMISSION_REQUIRED", message: "source needs permission" } })).toThrow(JhsError);
        expect(unwrapResponse({ ok: true, value: pack(new Set(["movie"])) })).toEqual(new Set(["movie"]));
    });
    it("saves only changed settings while preserving unrelated concurrent edits", async () => {
        const data = new Map([["setting", { a: 1, b: 1 }]]);
        const settings = new SettingsService({ get: async key => data.get(key), set: async (key, value) => { data.set(key, value); } });
        const client = { call: async (method, args) => {
            if (method === "settings.read") return structuredClone(await settings.load());
            return settings.update(draft => {
                for (const [key, change] of Object.entries(args[0])) {
                    expect(draft[key]).toEqual(change.before);
                    if (change.exists) draft[key] = change.value;
                    else delete draft[key];
                }
            });
        } };
        const remote = new RemoteSettings(client);
        await remote.load();
        await settings.set("b", 2);
        await remote.set("a", 3);
        expect(data.get("setting")).toEqual({ a: 3, b: 2 });
        expect(remote.snapshot()).toEqual({ a: 3, b: 2 });
    });
});
