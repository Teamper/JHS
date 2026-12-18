import { FileUploadService } from "../src/services/file-upload-service.js";
import { createOne115Adapter } from "../src/integrations/one115/manifest.js";
import { expect, it, vi } from "vitest";
import { SubtitleUploadService } from "../src/services/subtitle-upload-service.js";

const bytes = new TextEncoder().encode("1\n00:00:01,000 --> 00:00:02,000\n字幕\n").buffer;
const file = { carNum: "ABC-123", accountId: "1", folderId: "10", filename: "ABC-123.zh.srt", bytes };

function harness() {
    const values = new Map(), queues = new Map();
    const storage = {
        getValue: vi.fn(async key => structuredClone(values.get(key))),
        setValue: vi.fn(async (key, value) => values.set(key, structuredClone(value))),
        listValues: async () => [...values.keys()],
    };
    const locks = { request: (key, run) => {
        const task = (queues.get(key) || Promise.resolve()).then(run);
        queues.set(key, task.catch(() => {})); return task;
    } };
    const offline = {
        getAccountIdentity: vi.fn(async () => ({ accountId: "1" })),
        listDirectory: vi.fn(async () => ({ items: [], hasMore: false, nextOffset: 0 })),
        uploadSubtitle: vi.fn(async (_provider, _file, options) => { options.onMutationDispatch(); return { fileId: "55" }; }),
    };
    const matching = { clear: vi.fn() }, events = { emit: vi.fn() };
    const service = new SubtitleUploadService({ offline, storage, matching, events, locks });
    return { service, offline, storage, values, matching, events };
}

it("persists intent before all requests and confirms uploaded files against remote evidence", async () => {
    const h = harness();
    h.offline.listDirectory.mockImplementation(async () => {
        expect(h.storage.setValue).toHaveBeenCalled();
        return { items: h.offline.uploadSubtitle.mock.calls.length ? [{ name: file.filename, size: bytes.byteLength, fileId: "55" }] : [], hasMore: false };
    });
    h.offline.uploadSubtitle.mockImplementation(async (_provider, _file, options) => {
        expect([...h.values.values()][0].state).toBe("dispatching");
        options.onMutationDispatch(); return { fileId: "55" };
    });
    expect(await h.service.submit(file)).toMatchObject({ state: "success", fileId: "55" });
    expect(h.matching.clear).toHaveBeenCalledOnce();
    expect(h.events.emit).toHaveBeenCalledWith("subtitle.uploaded", expect.objectContaining({ folderId: "10" }));
    expect(JSON.stringify([...h.values.values()])).not.toMatch(/signature|policy|bytes/);
});

it("does not dispatch or even read remote directories after a failed prewrite", async () => {
    const h = harness(); h.storage.setValue.mockRejectedValue(new Error("disk full"));
    await expect(h.service.submit(file)).rejects.toThrow("disk full");
    expect(h.offline.listDirectory).not.toHaveBeenCalled();
    expect(h.offline.uploadSubtitle).not.toHaveBeenCalled();
});

it("skips same-name files by default and refuses incomplete directories", async () => {
    const h = harness();
    h.offline.listDirectory.mockResolvedValue({ items: [{ name: file.filename, size: bytes.byteLength }], hasMore: false });
    expect(await h.service.submit(file)).toMatchObject({ state: "skipped" });
    expect(h.offline.uploadSubtitle).not.toHaveBeenCalled();
    h.offline.listDirectory.mockImplementation(async (_id, _folder, options) => ({ items: [{ name: `${options.offset}.mp4`, fileId: String(options.offset) }], hasMore: true, nextOffset: options.offset + 1 }));
    expect(await h.service.submit({ ...file, filename: "ABC-123.en.srt" })).toMatchObject({ state: "failed", message: expect.stringContaining("未完整") });
    expect(h.offline.uploadSubtitle).not.toHaveBeenCalled();
});

it("retains ambiguous uploads across service recreation and never replays a lost response", async () => {
    const h = harness();
    h.offline.uploadSubtitle.mockImplementation(async (_id, _file, options) => { options.onMutationDispatch(); throw new Error("response lost"); });
    const first = await h.service.submit(file);
    expect(first).toMatchObject({ state: "pending" });
    const restarted = new SubtitleUploadService(h.service.options);
    expect(await restarted.submit(file)).toMatchObject({ state: "pending", message: expect.stringContaining("未重复") });
    expect(h.offline.uploadSubtitle).toHaveBeenCalledOnce();
    h.offline.listDirectory.mockResolvedValue({ items: [{ name: file.filename, size: bytes.byteLength, fileId: "55", sha1: first.sha1 }], hasMore: false });
    expect(await restarted.reconcile(first)).toMatchObject({ state: "success" });
    expect(h.offline.uploadSubtitle).toHaveBeenCalledOnce();
});

it("leaves same-size evidence unconfirmed without a matching hash or acknowledged file id", async () => {
    const h = harness(), first = await h.service.submit(file);
    expect(first.state).toBe("pending");
    h.offline.listDirectory.mockResolvedValue({ items: [{ name: file.filename, size: bytes.byteLength, fileId: "other" }], hasMore: false });
    expect(await h.service.reconcile(first)).toMatchObject({ state: "pending" });
    expect(h.offline.uploadSubtitle).toHaveBeenCalledOnce();
});

it("binds intents to the account and serializes simultaneous consumers", async () => {
    const h = harness();
    await Promise.all([h.service.submit(file), h.service.submit(file)]);
    expect(h.offline.uploadSubtitle).toHaveBeenCalledOnce();
    h.offline.getAccountIdentity.mockResolvedValue({ accountId: "2" });
    await expect(h.service.submit(file)).rejects.toThrow("账号已切换");
    expect(h.offline.uploadSubtitle).toHaveBeenCalledOnce();
    expect(await h.service.records({ accountId: "2" })).toEqual([]);
});

it("separates directory outcomes and fails closed without cross-tab exclusion", async () => {
    const h = harness();
    h.offline.uploadSubtitle.mockImplementation(async (_provider, target, options) => {
        if (target.folderId === "20") throw new Error("init failed");
        options.onMutationDispatch(); return { fileId: "55" };
    });
    const first = await h.service.submit(file), second = await h.service.submit({ ...file, folderId: "20" });
    expect(first.state).toBe("pending"); expect(second.state).toBe("failed");
    expect(await h.service.records()).toHaveLength(2);
    const unavailable = new SubtitleUploadService({ ...h.service.options, locks: null });
    await expect(unavailable.submit(file)).rejects.toThrow("跨标签互斥");
});

it("rejects remote evidence when the account changes during directory enumeration", async () => {
    const h = harness();
    h.offline.listDirectory.mockResolvedValue({ items: [{ name: file.filename, fileId: "55" }], hasMore: false });
    h.offline.getAccountIdentity.mockResolvedValueOnce({ accountId: "1" }).mockResolvedValue({ accountId: "2" });
    await expect(h.service.submit(file)).rejects.toThrow("账号已切换");
    expect(h.offline.uploadSubtitle).not.toHaveBeenCalled();
});

it("preserves the v1 key, car number filter and subtitle dispatch payload", async () => {
    const h = harness();
    const record = await h.service.submit(file);
    expect(record.key).toBe("jhs_subtitle_upload_v1_d0c3df91256829b865195cb62acedab0dbc348b4");
    expect(await h.service.records({ carNum: file.carNum })).toEqual([record]);
    expect(await h.service.records({ carNum: "OTHER" })).toEqual([]);
    expect(h.offline.uploadSubtitle).toHaveBeenCalledWith("one115", file, expect.any(Object));
});

it("rejects invalid subtitle content before writing intent or contacting 115", async () => {
    const h = harness();
    await expect(h.service.submit({ ...file, bytes: new ArrayBuffer(0) })).rejects.toThrow();
    expect(h.storage.setValue).not.toHaveBeenCalled();
    expect(h.offline.getAccountIdentity).not.toHaveBeenCalled();
    expect(h.offline.uploadSubtitle).not.toHaveBeenCalled();
});

function simulated115(count, switchAt = Infinity, append = false) {
    const h = harness(), calls = [];
    let uploaded = false, checks = 0;
    const request = async ({ capability, url, onDispatch }) => {
        calls.push(capability);
        if (capability === "account.status") return { data: { state: true, data: [{ user_id: ++checks >= switchAt ? "2" : "1" }] } };
        if (capability === "file.list") {
            const offset = Number(new URL(url).searchParams.get("offset"));
            const items = Array.from({ length: count }, (_, i) => ({ fid: String(i + 100), n: i + ".mp4", s: 1024 }));
            if (uploaded) items[append ? "push" : "unshift"]({ fid: "55", n: file.filename, s: bytes.byteLength });
            return { data: { state: true, count: items.length, data: items.slice(offset, offset + 100) } };
        }
        if (!onDispatch) return { data: { host: "https://bucket.oss-cn-shenzhen.aliyuncs.com/", object: "file", policy: "p", accessid: "a", signature: "s", callback: "c" } };
        onDispatch();
        uploaded = true;
        return { data: { state: true, file_id: "55" } };
    };
    const adapter = createOne115Adapter({ request });
    for (const method of Object.keys(h.offline)) h.offline[method].mockImplementation((_id, ...args) => adapter[method](...args));
    return { ...h, calls };
}

it.each([[0, 8], [100, 8], [450, 12], [1000, 17], [1001, 18]])("checks %i entries with bounded HTTP requests", async (count, expected) => {
    const h = simulated115(count);
    expect(await h.service.submit(file)).toMatchObject({ state: "success" });
    expect(h.calls).toHaveLength(expected);
    expect(h.calls.filter(call => call === "account.status")).toHaveLength(4);
});

it.each([[2, 0, "failed"], [3, 1, "failed"], [4, 2, "pending"]])("stops on account switch at check %i", async (check, posts, state) => {
    const h = simulated115(1001, check);
    expect(await h.service.submit(file)).toMatchObject({ state });
    expect(h.calls.filter(call => call === "file.upload")).toHaveLength(posts);
    expect(h.matching.clear).not.toHaveBeenCalled();
});

it.each([[0, 8], [100, 9], [450, 16], [1000, 27], [1001, 28]])("verifies uploads sorted last after %i entries", async (count, requests) => {
    const h = simulated115(count, Infinity, true);
    expect(await h.service.submit(file)).toMatchObject({ state: "success" });
    expect(h.calls).toHaveLength(requests);
});

it("stops at the page budget and rechecks from zero with a larger budget", async () => {
    const h = simulated115(2001, Infinity, true);
    expect(await h.service.submit(file)).toMatchObject({ state: "failed" });
    expect(h.offline.listDirectory).toHaveBeenCalledTimes(20);
    expect(h.offline.uploadSubtitle).not.toHaveBeenCalled();
    expect(await h.service.submit(file)).toMatchObject({ state: "success" });
    expect(h.offline.listDirectory.mock.calls[20][2].offset).toBe(0);
});

it.each(["overlap", "changed total", "offset gap"])("blocks writes on inconsistent pagination (%s)", async fault => {
    const h = harness();
    h.offline.listDirectory.mockImplementation(async (_id, _folder, { offset }) => ({
        items: [{ fileId: fault === "overlap" ? "1" : String(offset + 1), name: "video.mp4" }],
        total: fault === "changed total" && offset ? 3 : 2,
        nextOffset: offset + (fault === "offset gap" ? 2 : 1), hasMore: !offset,
    }));
    await expect(h.service.submit(file)).rejects.toThrow("未完整");
    expect(h.offline.uploadSubtitle).not.toHaveBeenCalled();
});

it("finds stronger evidence beyond a same-name mismatch without replaying", async () => {
    const h = harness(), record = await h.service.submit(file);
    const item = { name: file.filename, size: bytes.byteLength };
    h.offline.listDirectory.mockResolvedValueOnce({ items: [{ ...item, fileId: "99" }], total: 2, nextOffset: 1, hasMore: true })
        .mockResolvedValueOnce({ items: [{ ...item, fileId: "55" }], total: 2, nextOffset: 2, hasMore: false });
    expect(await h.service.reconcile(record)).toMatchObject({ state: "success" });
    expect(h.offline.uploadSubtitle).toHaveBeenCalledOnce();
});

it.each(["hash conflict", "parent conflict", "missing required hash"])("keeps acknowledged IDs pending on %s", async fault => {
    const h = harness();
    const options = {
        ...h.service.options, prefix: "test_", providerId: "one115", requireSha1: fault === "missing required hash",
        upload: (input, request) => h.offline.uploadSubtitle("one115", input, request), onVerified: vi.fn(),
    };
    const record = await new FileUploadService(options).submit(file, {});
    const remote = { name: file.filename, size: bytes.byteLength, fileId: "55", sha1: record.sha1.toUpperCase() };
    const bad = fault === "parent conflict" ? { ...remote, conflictingParent: true }
        : { ...remote, sha1: fault === "hash conflict" ? "0".repeat(40) : "" };
    h.offline.listDirectory.mockResolvedValueOnce({ items: [bad], hasMore: false });
    const restarted = new FileUploadService(options);
    expect(await restarted.reconcile(record)).toMatchObject({ state: "pending" });
    expect(h.offline.listDirectory.mock.lastCall[2].verify).toBe(true);
    expect(options.onVerified).not.toHaveBeenCalled();
    h.offline.listDirectory.mockResolvedValue({ items: [
        { isFolder: true, name: "", directoryId: "11" }, { isFolder: true, name: "", directoryId: "12" }, remote,
    ], hasMore: false });
    h.offline.getAccountIdentity.mockResolvedValueOnce({ accountId: "2" });
    await expect(restarted.reconcile(record)).rejects.toThrow("账号已切换");
    expect(await restarted.reconcile(record)).toMatchObject({ state: "success" });
    expect(h.offline.uploadSubtitle).toHaveBeenCalledOnce();
});
