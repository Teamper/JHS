import { describe, expect, it } from "vitest";
import fixture from "./fixtures/sync-v1-interop.json";
import { decryptPortableBackup } from "../src/core/credential-crypto.js";
import { joinSyncModels, materializeSyncData, parseSyncFileName, syncHash, validateSyncEnvelope } from "../src/core/webdav-sync-model.js";

describe("115 sync v1 Android and userscript golden snapshots", () => {
    it("authenticates both writers and converges independent fields of the same work", async () => {
        const [android, web] = await Promise.all([fixture.android, fixture.web].map(async ({ content, name }) => {
            const file = parseSyncFileName(name);
            expect(file.hash).toBe(await syncHash(content));
            const envelope = validateSyncEnvelope(JSON.parse(await decryptPortableBackup(content)));
            expect(envelope).toMatchObject({ schema: 1, dataVersion: 4, replicaId: file.replicaId, createdAt: file.createdAt, seq: file.seq });
            expect(JSON.stringify(envelope)).not.toMatch(/password|excluded|cookie|token/i);
            return envelope.state;
        }));
        const merged = joinSyncModels(android, web);
        expect(merged).toEqual(joinSyncModels(web, android));
        expect(materializeSyncData(merged, {}).car_list[0]).toMatchObject({ carNum: "JHS-115", title: "Android", note: "Web" });
    });
});
