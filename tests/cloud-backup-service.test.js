import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { CloudBackupService } from "../src/services/cloud-backup-service.js";
import { parseBackupFile } from "../src/services/portable-backup-service.js";
import { JhsError } from "../src/core/jhs-error.js";
import { encryptCloudBackupEnvelope } from "../src/core/cloud-backup-envelope.js";

const passphrase = "test-private-pass";
const target = { folderId: "12", folderName: "backups" };
function fixture() {
    const values = new Map(), items = [];
    const storage = { getValue: key => values.get(key), setValue: (key, value) => values.set(key, value), listValues: () => [...values.keys()] };
    const offline = {
        accountId: "1",
        getAccountIdentity: async () => ({ accountId: offline.accountId }),
        listDirectory: vi.fn(async () => ({ items, hasMore: false })),
        uploadSmallFile: vi.fn(async (_, file, options) => {
            options.onMutationDispatch();
            items.push({ fileId: "7", name: file.filename, size: file.bytes.byteLength, sha1: "" });
            return { fileId: "7" };
        }),
    };
    const backup = { exportData: vi.fn(async () => ({ data_version: 4, setting: { themeMode: "dark", webDavPassword: "secret" } })) };
    const service = new CloudBackupService({ offline, backup, storage, locks: { request: (_, callback) => callback() } });
    return { service, offline, backup, items, values };
}

it("binds verified directories per account and rejects a change during verification", async () => {
    const { service, offline, items } = fixture();
    items.push({ isFolder: true, directoryId: "12", name: "backups" }, { isFolder: true, fileId: "3" });
    expect((await service.listFolders()).items).toEqual([{ directoryId: "12", name: "backups", parentId: "0" }]);
    await service.saveTargetFolder(target);
    offline.accountId = "2";
    expect((await service.getStatus()).target).toBeNull();
    await expect(service.createBackup()).rejects.toThrow(/目录/);
    offline.listDirectory.mockImplementationOnce(async () => { offline.accountId = "1"; return { items }; });
    await expect(service.saveTargetFolder({ ...target, folderId: "34" })).rejects.toThrow(/切换/);
    expect((await service.getStatus()).target).toMatchObject(target);
    await service.clearTargetFolder();
    expect((await service.getStatus()).target).toBeNull();
});

it("requires matching SHA-1, reconciles without replay and exports filtered portable JSON", async () => {
    const { service, offline, items, values } = fixture();
    await service.saveTargetFolder(target);
    const { record, filename } = await service.createBackup();
    expect(record.state).toBe("pending");
    expect(JSON.stringify([...values])).not.toContain("themeMode");
    const file = offline.uploadSmallFile.mock.calls[0][1];
    expect(file.purpose).toBe("backup");
    const text = new TextDecoder().decode(file.bytes);
    expect(text).not.toContain("secret");
    expect(parseBackupFile(text)).toEqual({ data_version: 4, setting: { themeMode: "dark" } });
    const hostile = await encryptCloudBackupEnvelope({ setting: { trustedLocalOrigins: ["x"], customToken: "x", reviewCount: 10 } }, passphrase);
    expect(await service.prepareRestoreFromText(JSON.stringify(hostile), passphrase)).toEqual({ setting: { reviewCount: 10 } });
    items.push({ name: "unrelated.json" });
    expect(await service.listHistory()).toMatchObject({ remoteFiles: [{ name: filename }], uploadRecords: [record] });
    items[0].sha1 = "bad";
    expect((await service.reconcileRecord(record)).state).toBe("pending");
    offline.accountId = "2";
    await expect(service.reconcileRecord(record.key)).rejects.toThrow(/切换/);
    offline.accountId = "1";
    items[0].sha1 = record.sha1.toUpperCase();
    expect((await service.reconcileRecord(record.key)).state).toBe("success");
    expect(offline.uploadSmallFile).toHaveBeenCalledTimes(1);
});

it.each([
    ["AUTH_REQUIRED", 403, "failed", "HTTP 403"],
    ["TIMEOUT", undefined, "pending", "上传超时"],
    ["NETWORK_ERROR", undefined, "pending", "网络异常"],
])("distinguishes %s during backup upload without replay", async (code, status, state, reason) => {
    const { service, offline, values } = fixture();
    offline.uploadSmallFile.mockImplementationOnce(async (_, file, options) => {
        options.onMutationDispatch();
        throw new JhsError(code, "private-response", { details: { status } });
    });
    const { record } = await service.createBackup({ folderId: "12" });
    expect(record).toMatchObject({ state, message: expect.stringContaining(reason) });
    expect(JSON.stringify([...values])).not.toContain("private-response");
    expect(offline.uploadSmallFile).toHaveBeenCalledOnce();
});

it("offers the exact restorable JSON file after OSS bucket policy denial without persisting it", async () => {
    const { service, offline, values } = fixture();
    offline.uploadSmallFile.mockImplementationOnce(async (_, file, options) => {
        options.onMutationDispatch();
        throw new JhsError("AUTH_REQUIRED", "HTTP 403 · AccessDenied 0003-00000205", { details: { status: 403 } });
    });
    const result = await service.createBackup({ folderId: "12" });
    expect(result.record).toMatchObject({ state: "failed", message: expect.stringContaining("存储策略拒绝上传") });
    expect(result.backupBytes).toBe(offline.uploadSmallFile.mock.calls[0][1].bytes);
    expect(values.get(result.record.key)).not.toHaveProperty("backupBytes");
    const text = new TextDecoder().decode(result.backupBytes);
    expect(parseBackupFile(text)).toEqual({ data_version: 4, setting: { themeMode: "dark" } });
    expect(offline.uploadSmallFile).toHaveBeenCalledOnce();
});

it("keeps a confirmed upload pending when directory verification returns 403", async () => {
    const { service, offline } = fixture();
    offline.listDirectory.mockResolvedValueOnce({ items: [], hasMore: false })
        .mockRejectedValueOnce(new JhsError("AUTH_REQUIRED", "HTTP 403", { details: { status: 403 } }));
    const { record } = await service.createBackup({ folderId: "12" });
    expect(record).toMatchObject({ state: "pending", message: expect.stringContaining("目录核验失败") });
});

it("rejects oversized backups before dispatch", async () => {
    const { service, backup, offline } = fixture();
    backup.exportData.mockResolvedValue({ filter_keyword_title: ["a".repeat(10 * 1024 * 1024)] });
    await expect(service.createBackup({ folderId: "1" })).rejects.toThrow(/本地导出/);
    expect(offline.uploadSmallFile).not.toHaveBeenCalled();
});

it("checks the original binding inside the lock, including null and same-folder revisions", async () => {
    const { service, offline } = fixture();
    const options = { expectedAccountId: "1", expectedTarget: null };
    const first = await service.saveTargetFolder(target, options);
    await expect(service.clearTargetFolder(options)).rejects.toThrow(/重新确认/);
    options.expectedTarget = first;
    const next = await service.saveTargetFolder(target, options);
    expect(next.updatedAt).toBeGreaterThan(first.updatedAt);
    await expect(service.saveTargetFolder({ ...target, folderId: "34" }, options)).rejects.toThrow(/重新确认/);
    await expect(service.createBackup(options)).rejects.toThrow(/重新确认/);
    expect((await service.getStatus()).target).toEqual(next);
    offline.accountId = "2";
    await expect(service.clearTargetFolder(options)).rejects.toThrow(/切换/);
    await expect(service.saveTargetFolder(target, options)).rejects.toThrow(/切换/);
    await expect(service.createBackup(options)).rejects.toThrow(/切换/);
    expect(offline.uploadSmallFile).not.toHaveBeenCalled();
});

it.each(["export", "inspect"])("stops before dispatch when the binding changes during %s", async phase => {
    const { service, offline, backup } = fixture();
    const expectedTarget = await service.saveTargetFolder(target);
    const change = async () => {
        await service.saveTargetFolder({ ...target, folderId: "34" });
        return phase === "export" ? { data_version: 4, setting: {} } : { items: [], hasMore: false };
    };
    if (phase === "export") backup.exportData.mockImplementationOnce(change);
    else offline.listDirectory.mockImplementationOnce(change);
    await expect(service.createBackup({ expectedAccountId: "1", expectedTarget })).rejects.toThrow(/重新确认/);
    expect(offline.uploadSmallFile).not.toHaveBeenCalled();
});

it("rechecks the account after waiting for the target lock", async () => {
    const { service, offline } = fixture();
    const expectedTarget = await service.saveTargetFolder(target);
    service.files.locks.request = (_, run) => {
        offline.accountId = "2";
        return run();
    };
    await expect(service.clearTargetFolder({ expectedAccountId: "1", expectedTarget })).rejects.toThrow(/切换/);
    expect(await service.target("1")).toEqual(expectedTarget);
});

it("distinguishes explicit sign-out from unavailable identity and cancellation", async () => {
    const { service, offline } = fixture();
    expect(await service.getStatus()).toMatchObject({ authenticated: true, authState: "ready" });
    for (const code of ["AUTH_REQUIRED", "LOGIN_REQUIRED", "TIMEOUT", "INVALID_RESPONSE", "NETWORK_ERROR"]) {
        offline.getAccountIdentity = async () => { throw Object.assign(new Error("failed"), { code }); };
        expect(await service.getStatus()).toMatchObject({ authenticated: false, authState: code.endsWith("_REQUIRED") ? "signedOut" : "unavailable" });
    }
    offline.getAccountIdentity = async () => { throw new DOMException("cancel", "AbortError"); };
    await expect(service.getStatus()).rejects.toMatchObject({ name: "AbortError" });
});

it("paginates folders using the raw cursor and pins the account", async () => {
    const { service, offline } = fixture();
    offline.listDirectory.mockResolvedValue({ items: [{ fileId: "3" }, { isFolder: true, directoryId: "12", name: "folder" }],
        nextOffset: 4, total: 6, hasMore: true, parentId: "0" });
    const page = await service.listFolders("8", { offset: 2, limit: 2, expectedAccountId: "1" });
    expect(page).toMatchObject({ nextOffset: 4, total: 6, hasMore: true, directoryId: "8", parentId: "0", accountId: "1" });
    expect(page.items).toHaveLength(1);
    expect(offline.listDirectory.mock.lastCall[2]).toMatchObject({ offset: 2, limit: 2 });
    await expect(service.listFolders("8", { expectedAccountId: "2" })).rejects.toThrow("账号已切换");
});

it.each([2001, 5001])("uses the extended scan on each fresh backup filename with %s existing entries", async count => {
    const { service, offline, items } = fixture();
    await service.saveTargetFolder(target);
    for (let i = 0; i < count; i++) items.push({ fileId: String(i + 1000), name: "other-" + i });
    offline.listDirectory.mockClear().mockImplementation(async (_, folderId, { offset, limit }) => {
        const nextOffset = Math.min(offset + limit, items.length);
        return { directoryId: folderId, items: items.slice(offset, nextOffset), total: items.length,
            nextOffset, hasMore: nextOffset < items.length };
    });
    offline.uploadSmallFile.mockImplementation(async (_, file, options) => {
        options.onMutationDispatch();
        const fileId = String(items.length + 1000);
        items.push({ fileId, name: file.filename, size: file.bytes.byteLength, sha1: createHash("sha1").update(new Uint8Array(file.bytes)).digest("hex") });
        return { fileId };
    });
    const first = await service.createBackup(), next = await service.createBackup();
    expect(first.filename).not.toBe(next.filename);
    for (const { record } of [first, next]) {
        expect(record.state).toBe(count === 2001 ? "success" : "failed");
        expect(record.message).not.toContain("重试可扩大");
    }
    expect(offline.uploadSmallFile).toHaveBeenCalledTimes(count === 2001 ? 2 : 0);
    expect(offline.listDirectory).toHaveBeenCalledTimes(count === 2001 ? 84 : 100);
});
