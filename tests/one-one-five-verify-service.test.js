import { expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { createOne115Adapter } from "../src/integrations/one115/manifest.js";
import { OfflineService } from "../src/services/offline-service.js";
import { OneOneFiveVerifyService } from "../src/services/one-one-five-verify-service.js";
import tasks from "./fixtures/integrations/one115/verify-tasks.json";
import directory from "./fixtures/integrations/one115/verify-directory.json";

const input = { taskId: "5", infoHash: "A".repeat(40), accountId: "7", folderId: "22", carNum: "ABC-123" };
function setup() {
    const task = structuredClone(tasks), dir = structuredClone(directory);
    const values = { enable115OfflineVerify: true, enable115CleanupFailedTasks: true, enable115CleanupJunkFiles: true };
    const settings = { snapshot: () => ({ ...values }) };
    const adapter = createOne115Adapter({ request: async ({ url }) => ({ data: url.includes("task_lists") ? task : dir }) });
    const offline = new OfflineService({ getAdapter: () => adapter });
    offline.getAccountIdentity = vi.fn(async () => ({ accountId: "7" }));
    const deleteFiles = vi.fn(async () => true), deleteOfflineTask = vi.fn(async () => true);
    const verify = new OneOneFiveVerifyService({ offline, settings, deleteFiles, deleteOfflineTask, intervalMs: 0, maxPolls: 20 });
    return { task: task.tasks[0], dir, values, offline, verify, deleteFiles, deleteOfflineTask };
}

it("does no work while disabled", async () => {
    const { values, verify, offline } = setup();
    values.enable115OfflineVerify = false;
    expect((await verify.afterSubmit(input)).status).toBe("disabled");
    expect(offline.getAccountIdentity).not.toHaveBeenCalled();
});

it("protects videos, subtitles, folders, unknown types and large files", async () => {
    const { verify, dir, deleteFiles, deleteOfflineTask } = setup();
    for (const ext of ["ass", "ssa", "vtt", "sub", "idx", "bin", "avi", "mkv", "mov", "ts"]) {
        dir.data.push({ fid: String(200 + dir.data.length), cid: "33", n: "small." + ext, s: 1 });
    }
    dir.data.push({ fid: "333", cid: "33", n: "video.txt", s: 1, iv: 1 }, { fid: "334", cid: "33", n: "large.jpg", s: 2000000 });
    dir.count = dir.data.length;
    await expect(verify.afterSubmit(input)).resolves.toMatchObject({ status: "verified", largestVideoBytes: 157286400, removedFileCount: 1 });
    expect(deleteFiles).toHaveBeenCalledWith(["103"], "33", { scope: undefined });
    expect(deleteOfflineTask).not.toHaveBeenCalled();
});

it.each(["missing parent", "wrong parent", "wrong directory", "incomplete page", "duplicate", "mismatched movie", "shared directory"])("fails closed on %s", async reason => {
    const { verify, dir, task, deleteFiles, deleteOfflineTask } = setup();
    if (reason === "missing parent") delete dir.data[2].cid;
    if (reason === "wrong parent") dir.data[2].cid = "77";
    if (reason === "wrong directory") dir.path[0].cid = "99";
    if (reason === "incomplete page") dir.count += 1;
    if (reason === "duplicate") dir.data[2].fid = "101";
    if (reason === "mismatched movie") dir.data[0].n = "ABC-456.mp4";
    if (reason === "shared directory") task.file_id = "22";
    await expect(verify.afterSubmit(input)).resolves.toMatchObject({ status: "unverified", code: "DIRECTORY_UNVERIFIED" });
    expect(deleteFiles).not.toHaveBeenCalled();
    expect(deleteOfflineTask).not.toHaveBeenCalled();
});

it("checks the threshold and live opt-in immediately before cleanup", async () => {
    const { verify, values, offline, deleteFiles } = setup();
    values.oneOneFiveVerifyMinSizeMB = 151;
    expect((await verify.afterSubmit(input)).status).toBe("undersized");
    values.oneOneFiveVerifyMinSizeMB = 150;
    offline.getAccountIdentity.mockImplementationOnce(async () => {
        values.enable115CleanupJunkFiles = false;
        return { accountId: "7" };
    });
    expect((await verify.afterSubmit(input)).removedFileCount).toBe(0);
    expect(deleteFiles).not.toHaveBeenCalled();
});

it("only removes explicitly failed records", async () => {
    const { task, verify, deleteOfflineTask, deleteFiles } = setup();
    task.status = -1;
    await expect(verify.afterSubmit(input)).resolves.toMatchObject({ status: "failed", removedTask: true });
    expect(deleteOfflineTask).toHaveBeenCalledWith(task.info_hash, { scope: undefined });
    expect(deleteFiles).not.toHaveBeenCalled();
});

it.each([-1, 2])("rechecks account before deleting for status %s", async status => {
    const { offline, task, verify, deleteFiles, deleteOfflineTask } = setup();
    task.status = status;
    offline.getAccountIdentity.mockResolvedValueOnce({ accountId: "9" });
    expect((await verify.afterSubmit(input)).code).toBe("ACCOUNT_CHANGED");
    expect(offline.getAccountIdentity).toHaveBeenCalledOnce();
    expect(deleteFiles).not.toHaveBeenCalled();
    expect(deleteOfflineTask).not.toHaveBeenCalled();
});

it("bounds polling and cancels waits", async () => {
    const { task, verify, offline } = setup();
    vi.spyOn(offline, "listTasks");
    task.status = 1;
    expect((await verify.afterSubmit(input)).status).toBe("pending");
    expect(offline.listTasks).toHaveBeenCalledTimes(6);
    expect(offline.getAccountIdentity).not.toHaveBeenCalled();
    const scope = new LifecycleScope("verify");
    verify.intervalMs = 10000;
    const pending = verify.afterSubmit(input, { scope });
    await new Promise(resolve => setTimeout(resolve, 0));
    scope.dispose();
    await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
    expect(offline.getVerificationStatus(input.infoHash).code).toBe("ABORTED");
});

it("reads every page before cleaning and refuses a changed total", async () => {
    for (const changed of [false, true]) {
        const { offline, verify, deleteFiles } = setup();
        const list = offline.listDirectory.bind(offline);
        offline.listDirectory = vi.fn(async (id, folder, options) => {
            const { items } = await list(id, folder, { ...options, offset: 0 });
            return options.offset === 0
                ? { items: items.slice(0, 3), total: 5, nextOffset: 3, hasMore: true }
                : { items: items.slice(3), total: changed ? 6 : 5, nextOffset: 5, hasMore: false };
        });
        const result = await verify.afterSubmit(input);
        expect(offline.listDirectory).toHaveBeenCalledTimes(2);
        expect(result.status).toBe(changed ? "unverified" : "verified");
        expect(deleteFiles).toHaveBeenCalledTimes(changed ? 0 : 1);
    }
});

it("does not remove failed tasks when cleanup is switched off during account verification", async () => {
    const { task, values, offline, verify, deleteOfflineTask } = setup();
    task.status = -1;
    offline.getAccountIdentity.mockImplementationOnce(async () => {
        values.enable115CleanupFailedTasks = false;
        return { accountId: "7" };
    });
    expect((await verify.afterSubmit(input)).removedTask).toBe(false);
    expect(deleteOfflineTask).not.toHaveBeenCalled();
});

it("publishes pending and final summaries under both identifiers", async () => {
    const { offline, verify } = setup();
    const listener = vi.fn(), unsubscribe = offline.onVerificationUpdate(listener);
    expect(offline.getVerificationStatus("unknown")).toBeNull();
    const pending = verify.afterSubmit(input);
    expect(offline.getVerificationStatus(input.infoHash.toLowerCase()).summary).toBe("核验中…");
    const result = await pending;
    expect(offline.getVerificationStatus(input.taskId)).toEqual({ ...result, updatedAt: expect.any(Number) });
    expect(listener.mock.calls.map(([update]) => update.summary)).toEqual(["核验中…", "已清理 1 个杂项文件"]);
    unsubscribe();
    await verify.afterSubmit(input);
    expect(listener).toHaveBeenCalledTimes(2);
});

it("verifies manually selected downloads without removing explicitly chosen extras", async () => {
    const { verify, deleteFiles } = setup();
    await expect(verify.afterSubmit({ ...input, filesSelected: true })).resolves.toMatchObject({
        status: "verified", largestVideoBytes: 157286400, removedFileCount: 0,
    });
    expect(deleteFiles).not.toHaveBeenCalled();
});
