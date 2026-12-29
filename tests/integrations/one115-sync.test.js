import { expect, it, vi } from "vitest";
import { createOne115Adapter } from "../../src/integrations/one115/manifest.js";
import fixture from "../fixtures/one115-sync/responses.json";
import snapshots from "../fixtures/sync-v1-interop.json";

const guard = { accountId: "12345", assertCurrent: async () => {} };
const ok = data => ({ status: 200, data });
function client(responses = {}) {
    let created = false;
    const request = vi.fn(async options => {
        const url = new URL(options.url);
        expect(options.requestOptions.redirect).toBe("error");
        expect(options.urlPolicy.expectedUrl).toBe(url.href);
        if (url.pathname === "/offine/downpath") return ok(responses.account || fixture.account);
        if (url.pathname === "/files/add") {
            expect(options.method).toBe("POST");
            expect(Object.fromEntries(new URLSearchParams(options.body))).toEqual({ pid: "0", cname: "JHS-同步" });
            created = true;
            return ok(fixture.created);
        }
        if (url.pathname === "/files") {
            if (url.searchParams.get("cid") === "0") return ok(created ? fixture.root : fixture.empty);
            const offset = Number(url.searchParams.get("offset"));
            return ok(responses.listing || { ...fixture.listing, offset, data: [fixture.listing.data[offset]] });
        }
        if (url.pathname === "/rb/delete") {
            expect(Object.fromEntries(options.body)).toEqual({ "fid[0]": "88", pid: "55", ignore_warn: "1" });
            return ok({ state: true });
        }
        if (url.pathname === "/files/download") {
            expect(url.searchParams.get("pickcode")).toBe("fixture123");
            return ok(responses.download || fixture.download);
        }
        if (url.href === fixture.download.file_url) {
            expect(options.requestOptions.anonymous).toBe(true);
            expect(options.maxResponseBytes).toBe(snapshots.android.content.length);
            return ok(new TextEncoder().encode(responses.content || snapshots.android.content).buffer);
        }
        throw new Error("unexpected request");
    });
    return { adapter: createOne115Adapter({ request }), request };
}

it("creates under root, re-lists, paginates, skips unknown files and verifies both hashes", async () => {
    const { adapter } = client();
    const id = await adapter.syncDirectory(guard);
    expect(id).toBe("55");
    const rows = await adapter.syncEntries(id, guard);
    expect(rows).toHaveLength(1);
    expect(await adapter.downloadSnapshot(rows[0], guard)).toBe(snapshots.android.content);
    await expect(adapter.pruneSnapshot(rows[0], snapshots.android.name.slice(8, 44), guard)).rejects.toThrow();
});
it.each(["http://download.115.com/a", "https://115cdn.com.attacker.invalid/a", "https://u@download.115.com/a",
    "https://download.115.com:444/a", "https://127.0.0.1/a"])("refuses unsafe download target %s", async file_url => {
    const { adapter } = client({ download: { ...fixture.download, file_url } });
    const [row] = await adapter.syncEntries("55", guard);
    await expect(adapter.downloadSnapshot(row, guard)).rejects.toThrow();
});
it("rejects corrupt bytes and a displaced sync folder", async () => {
    const { adapter } = client({ content: "X".repeat(snapshots.android.content.length) });
    const [row] = await adapter.syncEntries("55", guard);
    await expect(adapter.downloadSnapshot(row, guard)).rejects.toThrow(/哈希/);
    const other = client({ listing: { ...fixture.listing, path: [{ cid: "55", pid: "9", name: "JHS-同步" }] } });
    await expect(other.adapter.syncEntries("55", guard)).rejects.toThrow();
});
it("never creates for a switched account", async () => {
    const { adapter, request } = client();
    await expect(adapter.syncDirectory({ ...guard, accountId: "777" })).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
});

it("uploads only a hash-bound snapshot to an anonymous signed OSS endpoint", async () => {
    const request = vi.fn(async options => {
        if (options.url.includes("/offine/downpath")) return ok(fixture.account);
        if (options.url.includes("sampleinitupload.php")) {
            expect(new URLSearchParams(options.body).get("target")).toBe("U_1_55");
            return ok({ host: "https://fixture.oss-cn-shenzhen.aliyuncs.com/", object: "synthetic",
                policy: "sample", accessid: "fixture", callback: "fixture", signature: "fixture" });
        }
        expect(options.url).toBe("https://fixture.oss-cn-shenzhen.aliyuncs.com/");
        expect(options.requestOptions).toMatchObject({ anonymous: true, redirect: "error" });
        expect(new TextDecoder().decode(options.body)).toContain(snapshots.android.content);
        return ok({ state: true, fid: "88" });
    });
    const adapter = createOne115Adapter({ request });
    const upload = { purpose: "sync", folderId: "55", filename: snapshots.android.name, accountId: "12345",
        bytes: new TextEncoder().encode(snapshots.android.content).buffer };
    await expect(adapter.uploadSmallFile({ ...upload, filename: "unrelated.json" })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    await expect(adapter.uploadSmallFile(upload)).resolves.toMatchObject({ success: true, fileId: "88" });
});

it("rechecks the file id, replica, three retained versions and account before cleanup", async () => {
    const original = fixture.listing.data[1];
    const data = [1, 2, 3, 4].map(seq => ({ ...original, fid: String(87 + seq),
        n: original.n.replace("_0000000000000001_", "_000000000000000" + seq + "_") }));
    const { adapter, request } = client({ listing: { ...fixture.listing, count: data.length, data } });
    const [row] = await adapter.syncEntries("55", guard);
    const replica = row.name.slice(8, 44);
    await expect(adapter.pruneSnapshot({ ...row, fileId: "999" }, replica, guard)).rejects.toThrow();
    await expect(adapter.pruneSnapshot(row, "another", guard)).rejects.toThrow();
    await expect(adapter.pruneSnapshot(row, replica, { ...guard, accountId: "777" })).rejects.toThrow();
    await adapter.pruneSnapshot(row, replica, guard);
    expect(request.mock.calls.filter(([call]) => call.method === "POST")).toHaveLength(1);
});
