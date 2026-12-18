import { expect, it, vi } from "vitest";
import { OfflineService } from "../src/services/offline-service.js";

it("routes file operations lazily and keeps the adapter receiver and dispatch context", async () => {
    const adapter = {
        folder: "12",
        async listDirectory(folderId) { return folderId === this.folder; },
        uploadSmallFile: vi.fn(async () => ({ success: true, fileId: "6" })),
        uploadSubtitle: vi.fn(async () => ({ success: true, fileId: "5" })),
    };
    const getAdapter = vi.fn(() => adapter);
    const offline = new OfflineService({ getAdapter });
    expect(getAdapter).not.toHaveBeenCalled();
    await expect(offline.listDirectory("one115", "12")).resolves.toBe(true);
    const file = { accountId: "4", folderId: "12", filename: "a.srt", bytes: new ArrayBuffer(4) };
    const request = { scope: {}, onMutationDispatch: vi.fn() };
    await expect(offline.uploadSubtitle("one115", file, request)).resolves.toMatchObject({ fileId: "5" });
    expect(getAdapter).toHaveBeenLastCalledWith("one115");
    expect(adapter.uploadSubtitle).toHaveBeenCalledWith(file, request);
    const backup = { ...file, filename: "a.json", purpose: "backup" };
    await expect(offline.uploadSmallFile("one115", backup, request)).resolves.toMatchObject({ fileId: "6" });
    expect(adapter.uploadSmallFile).toHaveBeenCalledWith(backup, request);
});

it("rejects unsupported file operations without affecting offline submission", () => {
    const offline = new OfflineService({ getAdapter: () => ({ submit: () => "ok" }) });
    for (const method of ["searchFiles", "searchFilePage", "confirmFileAccount", "listDirectory", "uploadSmallFile", "uploadSubtitle", "renameFile"]) {
        expect(() => offline[method]("limited")).toThrow(`Integration limited does not support ${method}`);
    }
    expect(offline.submitWithIntegration("limited", "resource")).toBe("ok");
});
