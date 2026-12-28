import { describe, expect, it, vi } from "vitest";
import { build115SearchKeywords, OneOneFiveMatchService } from "../src/services/one-one-five-match-service.js";
import { matches115FileName, preview115Rename } from "../src/core/one-one-five-file-identity.js";

const file = (name, fileId = "1") => ({ name, fileId, folderId: "folder" });
const page = (items, hasMore = false, nextOffset = items.length) => ({ items, hasMore, nextOffset });
function setup(search) {
    const offline = {
        getAccountIdentity: vi.fn(async () => ({ accountId: "1" })),
        confirmFileAccount: vi.fn(async () => ({ accountId: "1" })),
        searchFilePage: vi.fn(search),
    };
    return { offline, service: new OneOneFiveMatchService(offline) };
}

describe("115 shared matching", () => {
    it("locks across previews and clears cached matches even when success arrives after close", async () => {
        const record = file("ABC123.mp4");
        const { service, offline } = setup(async () => page([record]));
        const scope = { disposed: false, assertActive: vi.fn() };
        await service.matchMovie({ carNum: "ABC-123" });
        const reserve = () => service.reserveRename(record, "ABC-123.mp4", scope, "7");
        const first = reserve();
        expect(reserve()).toBeNull();
        first.cancel();
        const next = reserve();
        let finish;
        offline.renameFile = vi.fn(() => new Promise(resolve => { finish = resolve; }));
        const request = next.execute();
        next.cancel();
        expect(reserve()).toBeNull();
        expect(offline.renameFile).toHaveBeenCalledWith("one115", "1", "ABC-123.mp4", {
            scope, expectedAccountId: "7", expectedName: record.name,
        });
        scope.disposed = true;
        finish({ accountId: "7" });
        await expect(request).resolves.toEqual({ accountId: "7" });
        await service.matchMovie({ carNum: "ABC-123" });
        expect(offline.searchFilePage).toHaveBeenCalledTimes(2);
    });

    it("releases failed renames for retry and rejects cancelled confirmations", async () => {
        const { service, offline } = setup();
        offline.renameFile = vi.fn().mockRejectedValueOnce(new Error("failed")).mockResolvedValueOnce({ accountId: "1" });
        const reserve = () => service.reserveRename(file("old.mp4"), "new.mp4", { assertActive: vi.fn() });
        const cancelled = reserve();
        cancelled.cancel();
        await expect(cancelled.execute()).rejects.toThrow("已失效");
        await expect(reserve().execute()).rejects.toThrow("failed");
        await expect(reserve().execute()).resolves.toEqual({ accountId: "1" });
        expect(offline.renameFile).toHaveBeenCalledTimes(2);
    });

    it("releases a pending rename reservation when its scope is disposed before execution", async () => {
        const { service, offline } = setup();
        offline.renameFile = vi.fn(async () => ({ accountId: "1" }));
        const cleanups = new Set();
        const firstScope = {
            disposed: false,
            assertActive() { if (this.disposed) throw new Error("disposed"); },
            addCleanup(fn) { cleanups.add(fn); return () => cleanups.delete(fn); },
        };
        const first = service.reserveRename(file("old.mp4", "f1"), "new.mp4", firstScope);
        expect(first).not.toBeNull();
        expect(cleanups.size).toBe(1);
        firstScope.disposed = true;
        for (const fn of [...cleanups]) fn();
        expect(service.activeRenames.has("f1")).toBe(false);
        await expect(first.execute()).rejects.toThrow("已失效");

        const secondScope = { disposed: false, assertActive: vi.fn(), addCleanup: vi.fn(() => () => {}) };
        const second = service.reserveRename(file("old.mp4", "f1"), "new.mp4", secondScope);
        expect(second).not.toBeNull();
        await expect(second.execute()).resolves.toEqual({ accountId: "1" });
    });

    it("searches complete code first, then compact form and validates every candidate locally", async () => {
        const { service, offline } = setup(async (_id, keyword) => page(keyword === "MIVR-345" ? [] : [file("MIVR00345-5.mp4"), file("MIVR-346.mp4", "2")]));
        const result = await service.matchMovie({ carNum: "MIVR-345" });
        expect(result.complete).toBe(true);
        expect(result.matches.map(item => item.name)).toEqual(["MIVR00345-5.mp4"]);
        expect(offline.searchFilePage.mock.calls.map(call => call[1])).toEqual(["MIVR-345", "MIVR345"]);
        expect(result.matches[0]).not.toHaveProperty("accountId");
        expect(offline.getAccountIdentity).not.toHaveBeenCalled();
        expect(offline.confirmFileAccount).not.toHaveBeenCalled();
    });
    it("caps one pass at ten pages and resumes from the cursor with existing matches", async () => {
        const { service, offline } = setup(async (_id, keyword, options) => page([file("ABC123.mp4", String(options.offset))], options.offset < 1000, options.offset + 100));
        const first = await service.matchMovie({ carNum: "ABC-123" });
        expect(first.complete).toBe(false);
        expect(first.matches).toHaveLength(10);
        expect(first.continuation.offset).toBe(1000);
        expect(offline.searchFilePage).toHaveBeenCalledTimes(10);
        const next = await service.matchMovie({ carNum: "ABC-123" }, { continuation: first.continuation });
        expect(next.complete).toBe(true);
        expect(next.matches).toHaveLength(11);
        expect(next.continuation).toBeNull();
    });
    it("verifies a cache entry before using it and bypasses it on refresh", async () => {
        const { service, offline } = setup(async () => page([file("ABC-123.mp4")]));
        const result = await service.matchMovie({ carNum: "ABC-123" });
        result.matches[0].name = "changed by caller";
        const cached = await service.matchMovie({ carNum: "ABC-123" });
        expect(cached.matches[0]).toMatchObject({ name: "ABC-123.mp4", accountId: "1" });
        expect(offline.confirmFileAccount).toHaveBeenCalledOnce();
        expect(offline.searchFilePage).toHaveBeenCalledTimes(1);
        await service.matchMovie({ carNum: "ABC-123" }, { force: true });
        expect(offline.searchFilePage).toHaveBeenCalledTimes(2);
        expect(offline.confirmFileAccount).toHaveBeenCalledOnce();
        expect(offline.getAccountIdentity).not.toHaveBeenCalled();
    });
    it("bypasses a cache confirmed under another account", async () => {
        const { service, offline } = setup(async () => page([file("ABC-123.mp4")]));
        await service.matchMovie({ carNum: "ABC-123" });
        await service.matchMovie({ carNum: "ABC-123" });
        offline.getAccountIdentity.mockResolvedValue({ accountId: "2" });
        offline.searchFilePage.mockResolvedValue(page([file("ABC-123-CD2.mp4", "2")]));
        const result = await service.matchMovie({ carNum: "ABC-123" });
        expect(result.matches).toEqual([file("ABC-123-CD2.mp4", "2")]);
        expect(offline.searchFilePage).toHaveBeenCalledTimes(2);
    });
    it("falls back to fresh search when an unchecked cache refers to another account's files", async () => {
        const { service, offline } = setup(async () => page([file("ABC-123.mp4")]));
        await service.matchMovie({ carNum: "ABC-123" });
        offline.confirmFileAccount.mockRejectedValue(new Error("115 文件已变化，请重新匹配"));
        offline.searchFilePage.mockResolvedValue(page([]));
        await expect(service.matchMovie({ carNum: "ABC-123" })).resolves.toEqual({ matches: [], complete: true, continuation: null });
        expect(offline.searchFilePage.mock.calls.map(call => call[1])).toEqual(["ABC-123", "ABC-123", "ABC123"]);
        expect(service.cache.size).toBe(0);
    });
    it("rejects a changed account when loading account-bound destinations", async () => {
        const { service, offline } = setup(async () => page([file("ABC-123.mp4")]));
        offline.getAccountIdentity.mockResolvedValueOnce({ accountId: "1" }).mockResolvedValueOnce({ accountId: "2" });
        await expect(service.matchMovie({ carNum: "ABC-123" }, { requireAccount: true })).rejects.toThrow("账号已切换");
        expect(service.cache.size).toBe(0);
        await expect(service.matchMovie({ carNum: "ABC-123" }, { continuation: { accountId: "other", carNum: "ABC-123", stage: 0, offset: 100, matches: [] } })).rejects.toThrow("账号或影片已变化");
    });
    it("rejects nonadvancing and duplicate pages", async () => {
        const stalled = setup(async () => page([file("ABC-123.mp4")], true, 0));
        await expect(stalled.service.matchMovie({ carNum: "ABC-123" })).rejects.toThrow("分页未推进");
        const repeated = setup(async (_id, _keyword, options) => page([file("ABC-123.mp4")], true, options.offset + 100));
        await expect(repeated.service.matchMovie({ carNum: "ABC-123" })).rejects.toThrow("重复分页");
    });
    it("preserves disc suffixes while accepting compact padded aliases", () => {
        expect(matches115FileName("mdvr00317-3.mp4", "MDVR-317")).toBe(true);
        expect(matches115FileName("START-0657.mp4", "START-657")).toBe(false);
        expect(matches115FileName("MIVR00345-5 ABC-123.mp4", "MIVR-345")).toBe(false);
        expect(preview115Rename("mdvr00317-3-4K-C.mp4", "MDVR-317")).toBe("MDVR-317-3-4K-C.mp4");
    });

    it.each([
        ["FC2-1234567-CD1.mp4", "FC2-PPV-1234567-CD1.mp4"],
        ["FC2-1234567-CD2.mp4", "FC2-PPV-1234567-CD2.mp4"],
        ["FC2-PPV-1234567-CD2.mp4", "FC2-PPV-1234567-CD2.mp4"],
        ["1234567-CD2.mp4", "FC2-PPV-1234567-CD2.mp4"],
    ])("keeps the disc number in the FC2 alias %s", (name, expected) => {
        expect(matches115FileName(name, "FC2-PPV-1234567")).toBe(true);
        expect(preview115Rename(name, "FC2-PPV-1234567")).toBe(expected);
    });

    it("renders the rename template with safe filename characters and the original extension", () => {
        const name = "mdvr00317-3-4K-C.mp4";
        expect(preview115Rename(name, "mdvr-317", { template: "${code}${suffix}" })).toBe(preview115Rename(name, "mdvr-317"));
        expect(preview115Rename(name, "mdvr-317", {
            template: "${code} - ${title} [${actors}]${suffix}", title: 'A/B:C*D?E"F<G>H|I\\J', actors: "A/B",
        })).toBe("MDVR-317 - ABCDEFGHIJ [AB]-3-4K-C.mp4");
        expect(preview115Rename(name, "mdvr-317", { template: "${title}" })).toBe("MDVR-317-3-4K-C.mp4");
    });
});

it("limits numeric fallbacks to long serials", () => {
    expect(build115SearchKeywords("SSIS-001")).toEqual(["SSIS-001", "SSIS001"]);
    expect(build115SearchKeywords("ABC-00123456")).toEqual(["ABC-00123456", "ABC00123456", "123456"]);
    expect(build115SearchKeywords("ABC-000000")).toHaveLength(2);
    expect(build115SearchKeywords("1PONDO-010123-123456")).toHaveLength(2);
    expect(build115SearchKeywords("FC2-PPV-123")).toEqual(["123"]);
});

it("stops at a stalled page without falling back", async () => {
    const { offline, service } = setup(async () => ({ ...page([]), scanned: 0, total: 1 }));
    expect(await service.matchMovie({ carNum: "ABC-123" })).toMatchObject({ complete: false });
    expect(offline.searchFilePage).toHaveBeenCalledOnce();
});

it("invalidates only the selected cache key and blocks an in-flight write", async () => {
    const { service } = setup(async () => page([file("ABC-123.mp4")]));
    service.cache.set("XYZ-111", {});
    const pending = service.matchMovie({ carNum: "ABC-123" });
    service.invalidate("abc_123");
    await pending;
    expect([...service.cache.keys()]).toEqual(["XYZ-111"]);
    service.cache.set("ABC-123", {});
    service.invalidate("abc_123");
    expect([...service.cache.keys()]).toEqual(["XYZ-111"]);
});

it("uses the active detail code to select different files from the same search results", async () => {
    const files = [file("channel99@EKDV702.mp4", "1"), file("channel99@EKDV-703.mkv", "2"), file("EKDV7020.mp4", "3")];
    const { service } = setup(async () => page(files));
    expect((await service.matchMovie({ carNum: "EKDV-702" })).matches).toEqual([files[0]]);
    expect((await service.matchMovie({ carNum: "EKDV-703" })).matches).toEqual([files[1]]);
});

it.each([
    ["${code} - ${title} [${actors}]", "", "", "ABC-123-CD1.mp4"],
    ["${code}_【${actors}】（${title}）", "", "", "ABC-123-CD1.mp4"],
    ["${actors}", "", "", "ABC-123-CD1-C.mp4"],
    ["${code} - ${title} [${actors}]${suffix}", "", "", "ABC-123-CD1-C.mp4"],
    ["${code} - ${title} (${actors})", "Title", "", "ABC-123 - Title-CD1.mp4"],
])("renames despite empty template fields in %s", async (template, title, actors, expected) => {
    const { offline, service } = setup();
    offline.renameFile = vi.fn().mockResolvedValue({ accountId: "1" });
    const result = await service.renameVerifiedVideos({ template, title, actors, names: new Set(),
        carNum: "ABC-123", accountId: "1", videos: [file("ABC123-CD1-C.mp4")] }, { assertActive() {} }, () => true);
    expect(result.renameCode).toBe("RENAMED");
    expect(offline.renameFile.mock.calls[0][2]).toBe(expected);
});
