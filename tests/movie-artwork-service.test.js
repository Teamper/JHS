import { expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { MovieMetadataService } from "../src/services/movie-metadata-service.js";
import { MovieArtworkService } from "../src/services/movie-artwork-service.js";

const input = { movie: { carNum: "ABC-123" }, pageMetadata: { title: "影片", actors: ["A"], studio: "S", date: "2024-01-01" } };
const video = { name: "ABC-123.mp4", fileId: "5", folderId: "10", accountId: "1" };

function setup(matches = [video]) {
    const values = new Map(), items = [];
    const storage = { listValues: async () => [...values.keys()], getValue: async key => values.get(key), setValue: async (key, value) => values.set(key, value) };
    const offline = {
        getAccountIdentity: vi.fn(async () => ({ accountId: "1" })),
        confirmFileAccount: vi.fn(async () => ({ accountId: "1" })),
        listDirectory: vi.fn(async () => ({ items, hasMore: false })),
        uploadSmallFile: vi.fn(async (_, file, options) => {
            options.onMutationDispatch();
            items.push({ name: file.filename, size: file.bytes.byteLength, fileId: String(99 + items.length), sha1: createHash("sha1").update(new Uint8Array(file.bytes)).digest("hex") });
            return { fileId: items.at(-1).fileId };
        }),
    };
    const matching = { matchMovie: vi.fn(async () => ({ complete: true, matches })) };
    const http = { request: vi.fn(async () => ({ data: wide })) };
    const imageProcessor = vi.fn(async () => portrait);
    const options = { http, imageProcessor, offline, storage, matching, metadata: new MovieMetadataService({ movie: {} }), locks: { request: (_, run) => run() } };
    return { http, imageProcessor, service: new MovieArtworkService(options), offline, matching, items, options };
}

const wide = Uint8Array.from(Buffer.from("ffd8ffc0000b080003000601011100", "hex")).buffer;
const portrait = Uint8Array.from(Buffer.from("ffd8ffc0000b080003000201011100", "hex")).buffer;
const coverUrl = "https://cdn.test/cover", posterUrl = "https://cdn.test/poster";
input.pageMetadata.coverUrl = coverUrl;
const poster = { kind: "poster", sourceUrl: coverUrl };
const fanart = { kind: "fanart", sourceUrl: coverUrl };
const request = { ...input, items: [poster, fanart] };

it("requires selection for multiple matches or a single disc", async () => {
    for (const matches of [[video, { ...video, fileId: "6" }], [{ ...video, name: "ABC-123-CD1.mp4" }]]) {
        const { service } = setup(matches);
        expect((await service.preparePlan(input)).status).toBe("needs-selection");
        await expect(service.uploadArtwork(request)).rejects.toThrow(/选择/);
        expect((await service.preparePlan({ ...input, selectedFileId: "5" })).status).toBe("ready");
    }
});

it("prefers native poster and keeps portrait bytes", async () => {
    const { service, imageProcessor, http } = setup();
    const native = { ...input, pageMetadata: { ...input.pageMetadata, posterUrl } };
    expect((await service.preparePlan(native)).assets[0]).toMatchObject({ suggestedCrop: "none", sourceUrl: posterUrl });
    http.request.mockResolvedValueOnce({ data: portrait });
    const result = await service.uploadArtwork({ ...native, items: [{ ...poster, sourceUrl: posterUrl, cropMode: "right-half" }] });
    expect(result.results[0].ok).toBe(true);
    expect(imageProcessor).not.toHaveBeenCalled();
});

it("crops only on confirmation, verifies both purposes and filters records", async () => {
    const { service, offline, imageProcessor, http } = setup();
    expect((await service.preparePlan(input)).assets[0].suggestedCrop).toBe("right-half");
    const { results } = await service.uploadArtwork({ ...input, items: [{ ...poster, cropMode: "right-half" }, fanart] });
    expect(results.map(item => item.ok)).toEqual([true, true]);
    expect(imageProcessor).toHaveBeenCalledWith(wide, expect.anything(), { x: 4, y: 0, width: 2, height: 3 });
    expect(http.request.mock.calls[0][0]).toMatchObject({ responseType: "arraybuffer", requestOptions: { anonymous: true, fetch: true } });
    expect(offline.uploadSmallFile.mock.calls.map(call => call[1].purpose)).toEqual(["movie-poster", "movie-fanart"]);
    expect(await service.listRecords({ accountId: "1", carNum: "abc-123" })).toHaveLength(2);
    expect(await service.listRecords({ accountId: "2" })).toHaveLength(0);
});

it("isolates unsafe redirects and rejects malformed crop output", async () => {
    const { service, http, imageProcessor } = setup();
    http.request.mockResolvedValueOnce({ data: wide, finalUrl: "https://127.0.0.1/a" });
    expect((await service.uploadArtwork(request)).results.map(item => item.ok)).toEqual([false, true]);
    imageProcessor.mockResolvedValueOnce(new ArrayBuffer(1));
    expect((await service.uploadArtwork({ ...input, items: [{ ...poster, cropMode: "right-half" }] })).results[0].ok).toBe(false);
});

it("skips same-name conflicts and blocks account changes", async () => {
    const { service, offline, items } = setup();
    offline.confirmFileAccount.mockResolvedValueOnce({ accountId: "2" });
    await expect(service.uploadArtwork(request)).rejects.toThrow(/切换/);
    items.push({ name: "ABC-123-poster.jpg", size: wide.byteLength, fileId: "55" });
    const { results } = await service.uploadArtwork({ ...input, items: [poster] });
    expect(results[0].record.state).toBe("skipped");
    expect(offline.uploadSmallFile).not.toHaveBeenCalled();
});

it("recovers interrupted dispatch only with matching SHA-1 and never replays", async () => {
    const { service, offline, items, options } = setup();
    offline.uploadSmallFile.mockImplementationOnce(async (_, file, opts) => {
        opts.onMutationDispatch();
        items.push({ fileId: "55", name: file.filename, size: file.bytes.byteLength, sha1: "0".repeat(40) });
        throw new Error("interrupted");
    });
    const { results: [{ record }] } = await service.uploadArtwork({ ...input, items: [poster] });
    expect(record.state).toBe("pending");
    const recovered = new MovieArtworkService(options);
    expect((await recovered.reconcileRecord(record)).state).toBe("pending");
    items[0].sha1 = record.sha1;
    expect((await recovered.reconcileRecord(record.key)).state).toBe("success");
    expect(offline.uploadSmallFile).toHaveBeenCalledTimes(1);
});

it("retains safe CDN transforms and excludes signed artwork and stills", async () => {
    const { service } = setup();
    const pageMetadata = { ...input.pageMetadata, posterUrl: posterUrl + "?w=600", coverUrl: coverUrl + "?token=secret", screenshots: [coverUrl] };
    expect((await service.preparePlan({ ...input, pageMetadata })).assets).toEqual([
        { kind: "poster", sourceUrl: posterUrl + "?w=600", suggestedCrop: "none", filenameStem: "ABC-123-poster" },
    ]);
});

it("stops after cancellation even when the HTTP response arrives late", async () => {
    const { service, http, offline } = setup();
    let active = true;
    const scope = { assertActive() { if (!active) throw new Error("cancelled"); } };
    http.request.mockImplementationOnce(async () => { active = false; return { data: wide }; });
    await expect(service.uploadArtwork({ ...request, scope })).rejects.toThrow("cancelled");
    expect(http.request).toHaveBeenCalledTimes(1);
    expect(offline.uploadSmallFile).not.toHaveBeenCalled();
});
