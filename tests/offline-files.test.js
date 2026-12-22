import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { OfflineService } from "../src/services/offline-service.js";
import { createOne115Adapter } from "../src/integrations/one115/manifest.js";
import { matches115FileName, preview115Rename, has115DiscMarker } from "../src/core/one-one-five-file-identity.js";
import { MAX_TORRENT_BYTES } from "../src/core/torrent-files.js";

const bytes = readFileSync(new URL("./fixtures/integrations/one115/files.torrent", import.meta.url));
const hash = "8DF7EFD861943BAC351A2D740D3671672288C0EA";
const magnet = "magnet:?xt=urn:btih:" + hash;
const file = new File([bytes], "files.torrent");
const local = new OfflineService({ getAdapter() { throw Error("unexpected network"); } });

it.each(["", ".mp4", ".MKV"])("strips only a leading watermark before detecting extension %s", ext => {
    const name = "4k688.com@MNGS-095-LTX" + ext;
    expect(matches115FileName(name, "MNGS-095")).toBe(true);
    expect(preview115Rename(name, "MNGS-095")).toBe("MNGS-095-LTX" + ext);
    expect(preview115Rename(name, "MNGS-095", { keepSuffix: false })).toBe("MNGS-095" + ext);
});
it("preserves discs, templates, FC2 and rejects conflicting identities", () => {
    const name = "4k688.com@MNGS-095-CD2-LTX-U.mp4";
    expect(has115DiscMarker(name)).toBe(true);
    expect(preview115Rename(name, "MNGS-095", { template: "${title} ${code}${suffix}", title: "T" })).toBe("T MNGS-095-CD2-LTX-U.mp4");
    expect(matches115FileName("4k688.com@FC2-PPV-1234567.mp4", "FC2-1234567")).toBe(true);
    for (const prefix of ["ABC-123.com@", "ABC123.net@", "FC2-123456.com@", "4k688.com@ABC-123 ", "ABC-123 4k688.com@"]) {
        expect(matches115FileName(prefix + "MNGS-095-LTX.mp4", "MNGS-095")).toBe(false);
    }
});

it("preserves source indices for local and remote torrents", async () => {
    const files = await local.load115OfflineFiles(magnet, { file });
    expect(files.map(f => f.index)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(files.filter(f => f.recommended).map(f => f.index)).toEqual([1, 3, 4]);
    expect(files[4]).toEqual({ index: 4, name: "subs/中文.srt", size: 10, recommended: true });
    const loadTorrent = vi.fn(() => file.arrayBuffer()), scope = {};
    const remote = new OfflineService({ getAdapter: id => id === "torrent-sources" && { loadTorrent } });
    await expect(remote.load115OfflineFiles(magnet, { scope })).resolves.toEqual(files);
    expect(loadTorrent).toHaveBeenCalledWith(hash, { scope });
    const pending = remote.load115OfflineFiles(magnet, { scope });
    scope.disposed = true;
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});

function loadInfo(info) {
    const digest = createHash("sha1").update(info).digest("hex");
    return local.load115OfflineFiles("magnet:?xt=urn:btih:" + digest, { file: new File(["d4:info", info, "e"], "x.torrent") });
}
const single = "d6:lengthi1e4:name5:a.mp412:piece lengthi4e6:pieces20:01234567890123456789e";
it("reads a single-file torrent", async () => {
    await expect(loadInfo(single)).resolves.toEqual([{ index: 0, name: "a.mp4", size: 1, recommended: true }]);
});
it("rejects mismatch, ambiguous hashes, oversized input and trailing data", async () => {
    await expect(local.load115OfflineFiles(magnet.slice(0, -1) + "0", { file })).rejects.toThrow(/BTIH/);
    await expect(local.load115OfflineFiles(magnet + "&xt=urn:btih:" + hash, { file })).rejects.toThrow(/BTIH/);
    await expect(local.load115OfflineFiles(magnet, { file: { size: MAX_TORRENT_BYTES + 1 } })).rejects.toThrow(/大小/);
    await expect(local.load115OfflineFiles(magnet, { file: new File([bytes, "e"], "bad.torrent") })).rejects.toThrow();
});
it("hashes binary pieces without decoding or re-encoding them", async () => {
    const raw = Buffer.from(single);
    raw[raw.length - 2] = 255;
    await expect(loadInfo(raw)).resolves.toHaveLength(1);
});
it.each([
    single.replace("6:lengthi1e4:name5:a.mp4", "4:name5:a.mp46:lengthi1e"),
    ...["1:a", "1:a1:b"].map(path => "d5:filesld6:lengthi1e4:pathl1:aeed6:lengthi1e4:pathl" + path + "eee4:name1:x12:piece lengthi4e6:pieces20:01234567890123456789e"),
    single.replace("i1e", "i01e"), single.replace("i1e", "i-1e"), single.replace("i1e", "i9007199254740992e"),
    single.replace("i1e", "i1e6:lengthi1e"), single.replace("i1e", "i1e5:filesle"),
    single.replace("a.mp4", "../ab"), single.replace("i4e", "i0e"), single.replace("20:", "19:"),
    "l".repeat(30) + "e".repeat(30), "l" + "0:".repeat(60000) + "e", "d5:filesl" + "de".repeat(4097) + "e4:name1:xe",
    "d4:name999999:x", "d4:name1:xee",
].map((value, i) => [i, value]))("rejects malformed or excessive info %i", async (_, value) => {
    await expect(loadInfo(value)).rejects.toThrow();
});

function provider(receipt = { state: true, task_id: "T" }) {
    const request = vi.fn(async ({ url, onDispatch }) => {
        if (url.includes("ac=space")) return { data: { uid: "12", sign: "S", time: 42 } };
        if (url.includes("downpath")) return { data: { state: true, data: [{ user_id: "12", file_id: "88" }] } };
        onDispatch?.();
        return { data: JSON.stringify(receipt) };
    });
    return { request, adapter: createOne115Adapter({ request }) };
}
const selection = { infoHash: hash.toLowerCase(), files: [0, 1, 2].map(index => ({ index })), indices: [0, 2] };
it("submits only selected zero-based indices using the signed account", async () => {
    const { request, adapter } = provider(), onMutationDispatch = vi.fn();
    await expect(adapter.submit(magnet, { selection, folderId: "007", expectedAccountId: "12", onMutationDispatch })).resolves.toEqual({ success: true, accountId: "12", taskId: "T" });
    expect(onMutationDispatch).toHaveBeenCalledTimes(1);
    const [post] = request.mock.calls.at(-1);
    expect(post.url).toBe("https://115.com/web/lixian/?ct=lixian&ac=add_task_bt");
    expect(Object.fromEntries(new URLSearchParams(post.body))).toEqual({ info_hash: hash, wanted: "0,2", uid: "12", sign: "S", time: "42", wp_path_id: "007" });
});
it("rejects invalid selections before any network access", async () => {
    const { request, adapter } = provider();
    for (const change of [{ infoHash: "0".repeat(40) }, { files: [{ index: 1 }, { index: 0 }, { index: 2 }] },
        ...[[], [1, 1], [3], [-1], [0.5], ["1"], [NaN], Array(1)].map(indices => ({ indices }))]) {
        await expect(adapter.submit(magnet, { selection: { ...selection, ...change } })).rejects.toThrow();
    }
    await expect(adapter.submit(magnet, { selection: null })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
});
it("keeps account and receipt guards without whole-task fallback", async () => {
    const { adapter, request } = provider({});
    await expect(adapter.submit(magnet, { selection, expectedAccountId: "13" })).rejects.toMatchObject({ code: "SUBMISSION_ACCOUNT_CHANGED" });
    await expect(adapter.submit(magnet, { selection })).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    expect(request.mock.calls.filter(([o]) => o.method === "POST").map(([o]) => o.url)).toEqual(["https://115.com/web/lixian/?ct=lixian&ac=add_task_bt"]);
});
