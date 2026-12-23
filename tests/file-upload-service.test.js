import { expect, it, vi } from "vitest";
import { FileUploadService } from "../src/services/file-upload-service.js";

function setup() {
    let record;
    const items = [];
    const input = { accountId: "1", folderId: "2", filename: "movie.nfo", bytes: new Uint8Array([1]).buffer };
    const changed = { ...input, bytes: new Uint8Array([2, 3]).buffer };
    const storage = { getValue: () => record, setValue: (_, value) => { record = value; } };
    const upload = vi.fn(async (file, options) => {
        options.onMutationDispatch();
        items.push({ name: file.filename, size: record.size, fileId: "9", sha1: record.sha1 });
        return { fileId: "9" };
    });
    const offline = { getAccountIdentity: async () => ({ accountId: "1" }), listDirectory: vi.fn(async () => ({ items, hasMore: false })) };
    const onVerified = vi.fn(async () => {});
    const service = new FileUploadService({ providerId: "one115", prefix: "test", locks: { request: (_, run) => run() },
        storage, upload, offline, onVerified });
    return { service, input, changed, items, upload, offline, onVerified, current: () => record };
}

it("reuses verified files, reuploads on complete deletion and rejects a stale recovery", async () => {
    const h = setup();
    h.onVerified.mockRejectedValue(new Error("hook"));
    const first = await h.service.submit(h.input, { label: "old" });
    expect(first.state).toBe("success");
    expect((await h.service.submit(h.input, {})).state).toBe("success");
    expect(h.upload).toHaveBeenCalledOnce();
    h.items.length = 0;
    expect((await h.service.submit(h.input, {})).state).toBe("success");
    expect(h.upload).toHaveBeenCalledTimes(2);
    h.items.length = 0;
    expect((await h.service.reconcile(first)).state).toBe("success");
    const next = await h.service.submit(h.changed, { label: "new" });
    expect(next).toMatchObject({ state: "success", label: "new", size: 2 });
    expect(next.sha1).not.toBe(first.sha1);
    await expect(h.service.reconcile(first)).rejects.toThrow("恢复记录无效");
    expect(h.current().state).toBe("success");
});

it.each(["pending", "dispatching"])("does not replay %s or replace its content", async state => {
    const h = setup();
    h.upload.mockImplementationOnce(async (_, options) => { options.onMutationDispatch(); throw new Error("lost"); });
    const first = await h.service.submit(h.input, {});
    expect(first.state).toBe("pending");
    first.state = state;
    await expect(h.service.submit(h.changed, {})).rejects.toThrow("先核验");
    expect((await h.service.submit(h.input, {})).state).toBe("pending");
    h.items.push({ name: first.filename, fileId: "8", sha1: first.sha1, size: first.size });
    expect((await h.service.reconcile(first)).state).toBe("success");
    expect(h.upload).toHaveBeenCalledOnce();
});

it("allows a fresh intent after collision, cancellation or failed preflight", async () => {
    const h = setup();
    await h.service.submit(h.input, {});
    h.items[0].sha1 = "different";
    expect((await h.service.submit(h.input, {})).state).toBe("skipped");
    h.items.length = 0;
    h.upload.mockRejectedValueOnce(new DOMException("LifecycleScope disposed", "AbortError"));
    await expect(h.service.submit(h.changed, {})).rejects.toMatchObject({ name: "AbortError" });
    expect(h.current().state).toBe("prepared");
    expect(h.current()).not.toHaveProperty("fileId");
    h.upload.mockRejectedValueOnce(new Error("rejected"));
    expect((await h.service.submit(h.input, {})).state).toBe("failed");
    expect((await h.service.submit(h.changed, {})).state).toBe("success");
});

it("treats an incomplete directory after success as retryable", async () => {
    const h = setup();
    await h.service.submit(h.input, {});
    h.offline.listDirectory.mockImplementation(async (_, id, { offset }) => ({ items: [{ fileId: String(offset) }],
        nextOffset: offset + 1, hasMore: true, total: 60 }));
    expect((await h.service.submit(h.input, {})).state).toBe("failed");
    expect(h.upload).toHaveBeenCalledOnce();
});
