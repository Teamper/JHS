import { expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { MovieMetadataService } from "../src/services/movie-metadata-service.js";
import { MovieNfoUploadService } from "../src/services/movie-nfo-upload-service.js";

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
            items.push({ name: file.filename, size: file.bytes.byteLength, fileId: "99", sha1: createHash("sha1").update(new Uint8Array(file.bytes)).digest("hex") });
            return { fileId: "99" };
        }),
    };
    const matching = { matchMovie: vi.fn(async () => ({ complete: true, matches })) };
    const options = { offline, storage, matching, metadata: new MovieMetadataService({ movie: {} }), locks: { request: (_, run) => run() } };
    return { service: new MovieNfoUploadService(options), offline, matching, items, options };
}

it("requires explicit selection and never falls back to another video", async () => {
    const { service, offline } = setup([1, 2].map(id => ({ ...video, fileId: String(id), name: "ABC-123-CD" + id + ".mkv" })));
    expect(await service.preparePlan(input)).toMatchObject({ status: "needs-selection", reason: "疑似分卷视频" });
    await expect(service.uploadNfo(input)).rejects.toThrow(/选择/);
    await expect(service.uploadNfo({ ...input, selectedFileId: "3" })).rejects.toThrow(/无效/);
    expect(offline.uploadSmallFile).not.toHaveBeenCalled();
    expect((await service.uploadNfo({ ...input, selectedFileId: "2" })).filename).toBe("ABC-123-CD2.nfo");
});

it("rejects ineligible movies, partial matches, missing accounts and failed ownership checks", async () => {
    const { service, offline, matching } = setup();
    await expect(service.preparePlan({ movie: { ...input.movie, stateEligibility: "ineligible" } })).rejects.toThrow(/番号/);
    expect(matching.matchMovie).not.toHaveBeenCalled();
    matching.matchMovie.mockResolvedValueOnce({ complete: false, matches: [video] });
    await expect(service.uploadNfo(input)).rejects.toThrow(/不完整/);
    await expect(setup([{ ...video, accountId: null }]).service.uploadNfo(input)).rejects.toThrow(/登录/);
    offline.confirmFileAccount.mockResolvedValueOnce({ accountId: "2" }).mockRejectedValueOnce(new Error("文件已移动"));
    await expect(service.uploadNfo(input)).rejects.toThrow(/切换/);
    await expect(service.uploadNfo(input)).rejects.toThrow(/已移动/);
    expect(offline.uploadSmallFile).not.toHaveBeenCalled();
});

it("verifies ownership, uploads UTF-8 and filters durable records", async () => {
    const { service, offline, matching } = setup();
    const result = await service.uploadNfo(input);
    expect(matching.matchMovie).toHaveBeenCalledWith(input.movie, { requireAccount: true, force: true, scope: undefined });
    expect(offline.confirmFileAccount).toHaveBeenCalledWith("one115", [{ fileId: "5", name: video.name, expectedParentId: "10" }], { expectedAccountId: "1", scope: undefined });
    const file = offline.uploadSmallFile.mock.calls[0][1];
    expect(file).toMatchObject({ purpose: "movie-nfo", folderId: "10", filename: "ABC-123.nfo" });
    expect(new TextDecoder().decode(file.bytes)).toContain("影片");
    expect(result.record).toMatchObject({ state: "success", videoFileId: "5", size: file.bytes.byteLength });
    expect(await service.listRecords({ accountId: "1", carNum: "abc-123" })).toEqual([result.record]);
    expect(await service.listRecords({ accountId: "2" })).toEqual([]);
    expect(await service.listRecords({ carNum: "ABC-999" })).toEqual([]);
});

it("skips conflicts without overwriting", async () => {
    const { service, offline, items } = setup();
    items.push({ name: "ABC-123.nfo", fileId: "55", size: 1 });
    expect((await service.uploadNfo(input)).record.state).toBe("skipped");
    expect(offline.uploadSmallFile).not.toHaveBeenCalled();
});

it("recovers an interrupted dispatch only with matching SHA-1 and never replays it", async () => {
    const { service, offline, items, options } = setup();
    offline.uploadSmallFile.mockImplementationOnce(async (_, file, request) => {
        request.onMutationDispatch();
        items.push({ name: file.filename, size: file.bytes.byteLength, fileId: "99" });
        throw new Error("interrupted");
    });
    const { record } = await service.uploadNfo(input);
    expect(record.state).toBe("pending");
    const restored = new MovieNfoUploadService(options);
    expect((await restored.reconcileRecord(record.key)).state).toBe("pending");
    items[0].sha1 = "0".repeat(40);
    expect((await restored.uploadNfo(input)).record.state).toBe("pending");
    items[0].sha1 = record.sha1.toUpperCase();
    expect((await restored.reconcileRecord(record)).state).toBe("success");
    expect(offline.uploadSmallFile).toHaveBeenCalledTimes(1);
    await expect(restored.reconcileRecord("unrelated")).rejects.toThrow(/无效/);
});

it("does not trust the returned file ID and size without a remote digest", async () => {
    const { service, offline, items } = setup();
    offline.uploadSmallFile.mockImplementationOnce(async (_, file, request) => {
        request.onMutationDispatch();
        items.push({ name: file.filename, fileId: "99", size: file.bytes.byteLength });
        return { fileId: "99" };
    });
    expect((await service.uploadNfo(input)).record).toMatchObject({ state: "pending", fileId: "99" });
});
