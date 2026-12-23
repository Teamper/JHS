import { expect, it, vi } from "vitest";
import { recent115Verification } from "../src/core/one115-verification-diagnostic.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { createOne115Adapter } from "../src/integrations/one115/manifest.js";
import { OfflineService } from "../src/services/offline-service.js";
import { OneOneFiveMatchService } from "../src/services/one-one-five-match-service.js";
import { OneOneFiveVerifyService } from "../src/services/one-one-five-verify-service.js";
import tasks from "./fixtures/integrations/one115/verify-tasks.json";
import ed2kDirectory from "./fixtures/integrations/one115/verify-ed2k-directory.json";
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
    const verify = new OneOneFiveVerifyService({ offline, settings, match: new OneOneFiveMatchService(offline), deleteFiles, deleteOfflineTask, intervalMs: 0, maxPolls: 20 });
    return { task: task.tasks[0], dir, values, offline, verify, deleteFiles, deleteOfflineTask };
}

const ed2kInput = { ...input, infoHash: "B".repeat(32), ed2kSize: 157286400 };
function singleFile() {
    const h = setup();
    h.task.url = `ed2k://|file|ABC-123.mkv|${ed2kInput.ed2kSize}|${ed2kInput.infoHash.toLowerCase()}|/`;
    h.task.file_id = "101";
    h.dir.path = [{ cid: "22", pid: "0" }];
    for (const item of h.dir.data) if (item.fid) item.cid = "22";
    return h;
}

it("verifies an ED2K file by source hash, size and file id without cleaning its parent", async () => {
    const h = singleFile();
    const submit = { ...ed2kInput, taskId: h.task.info_hash };
    await expect(h.verify.afterSubmit(submit)).resolves.toMatchObject({ status: "verified", largestVideoBytes: 157286400 });
    h.task.status = -1;
    await expect(h.verify.afterSubmit(submit)).resolves.toMatchObject({ status: "failed" });
    expect(h.deleteFiles).not.toHaveBeenCalled();
    expect(h.deleteOfflineTask).not.toHaveBeenCalled();
});

it.each(["file", "size", "hash", "account", "folder"])("rejects conflicting ED2K %s evidence", async field => {
    const h = singleFile();
    if (field === "file") h.task.file_id = "102";
    if (field === "size") h.dir.data[0].s++;
    if (field === "hash") h.task.url = h.task.url.replace(/b{32}/, "c".repeat(32));
    if (field === "account") h.offline.getAccountIdentity.mockResolvedValue({ accountId: "8" });
    if (field === "folder") h.task.wp_path_id = "999";
    expect((await h.verify.afterSubmit(ed2kInput)).status).toBe(field === "hash" ? "pending" : "unverified");
    expect(h.deleteFiles).not.toHaveBeenCalled();
    expect(h.deleteOfflineTask).not.toHaveBeenCalled();
});

it.each([true, false])("checks ED2K target independently but respects sibling collisions (%s)", async collision => {
    const h = renameSetup(true);
    Object.assign(h.dir, structuredClone(ed2kDirectory));
    if (collision) h.dir.data[0].n = "ABC-123.mp4";
    expect((await h.run()).status).toBe("verified");
    expect(h.rename).toHaveBeenCalledTimes(collision ? 0 : 1);
    expect(h.deleteFiles).not.toHaveBeenCalled();
});

it("resolves an ED2K task folder to the exact source name and size", async () => {
    const h = renameSetup(true);
    h.task.file_id = "35";
    h.dir.data[4].pid = "22";
    h.task.url = h.task.url.replace("ABC-123.mkv", "original%20video.mkv");
    const list = h.offline.listDirectory.bind(h.offline);
    h.offline.listDirectory = async (provider, folder, options) => folder === "35"
        ? { directoryId: "35", parentId: "22", total: 1, nextOffset: 1, hasMore: false,
            items: [{ fileId: "991", folderId: "35", name: "original video.mkv", size: 157286400 }] }
        : list(provider, folder, options);
    expect((await h.run()).status).toBe("verified");
    expect(h.rename).toHaveBeenCalledExactlyOnceWith("one115", "991", "ABC-123.mkv", expect.anything());
    h.task.url = h.task.url.replace("original", "other");
    expect((await h.run()).status).toBe("unverified");
    expect(h.rename).toHaveBeenCalledOnce();
    expect(h.deleteFiles).not.toHaveBeenCalled();
});

function renameSetup(single = false) {
    const h = single ? singleFile() : setup();
    Object.assign(h.values, {
        enable115Offline: true, oneOneFiveRenameTemplate: "${code}",
        enable115CleanupJunkFiles: false,
    });
    h.offline.renameFile = vi.fn(async () => ({ success: true }));
    h.dir.data[0].n = "www.98T.la@ABC-123_restored_wm.mp4";
    const scope = new LifecycleScope("auto-rename");
    return { ...h, rename: h.offline.renameFile, run: () => h.verify.afterSubmit(single ? ed2kInput : input, { scope }) };
}

it.each([true, false])("renames only the verified task video with account and original name checks (ED2K %s)", async single => {
    const h = renameSetup(single);
    expect((await h.run()).renameSummary).toContain("已重命名 1");
    expect(h.rename).toHaveBeenCalledExactlyOnceWith("one115", "101", "ABC-123.mp4",
        expect.objectContaining({ expectedName: h.dir.data[0].n, expectedAccountId: "7" }));
});

it.each([
    ["avfan09.com@MSFH-011.mp4", "MSFH-011"],
    ["video.restored.mp4", "MSFH-011"],
    ["HJMO-710_restored.mp4", "HJMO-710"],
    ["gvg00668.restored.mp4", "GVG-668"],
])("links a URL-less ED2K receipt and renames %s in the default folder", async (name, carNum) => {
    const h = renameSetup(true);
    delete h.task.url;
    delete h.task.wp_path_id;
    h.offline.get115TaskFileParent = vi.fn(async () => "22");
    h.dir.data[0].n = name;
    const outcome = await h.verify.afterSubmit({ ...ed2kInput, carNum, folderId: "", taskId: h.task.info_hash },
        { scope: new LifecycleScope("default-folder") });
    expect(outcome.status).toBe("verified");
    expect(h.rename).toHaveBeenCalledExactlyOnceWith("one115", "101", carNum + ".mp4", expect.objectContaining({ expectedName: name }));
});

it.each(["", "101"])("finds ED2K files with an unusable task parent %s by exact ID in account paths", async parent => {
    const h = renameSetup(true);
    h.task.wp_path_id = parent;
    h.offline.getAccountIdentity.mockResolvedValue({ accountId: "7", downloadFolders: ["98", "22"] });
    h.offline.get115TaskFileParent = vi.fn(async () => null);
    const list = h.offline.listDirectory.bind(h.offline);
    h.offline.listDirectory = async (provider, folder, options) => folder === "98"
        ? { directoryId: "98", total: 1, nextOffset: 1, hasMore: false,
            items: [{ fileId: "555", folderId: "98", name: "ABC-123.mkv", size: 157286400 }] }
        : list(provider, folder, options);
    const result = await h.verify.afterSubmit({ ...ed2kInput, folderId: "" }, { scope: new LifecycleScope("fallback") });
    expect(result.code).toBe("VERIFIED");
    expect(h.rename).toHaveBeenCalledExactlyOnceWith("one115", "101", "ABC-123.mp4", expect.anything());
    expect(h.deleteFiles).not.toHaveBeenCalled();
});

it("retries a delayed ED2K parent without guessing a file or a folder", async () => {
    const h = renameSetup(true);
    delete h.task.wp_path_id;
    h.offline.get115TaskFileParent = vi.fn().mockResolvedValueOnce(null).mockResolvedValue("22");
    const result = await h.verify.afterSubmit({ ...ed2kInput, folderId: "" }, { scope: new LifecycleScope("late") });
    expect(result.code).toBe("VERIFIED");
    expect(h.offline.get115TaskFileParent).toHaveBeenCalledTimes(2);
    expect(h.rename).toHaveBeenCalledOnce();
});

it("checks the actual parent by file ID when the default task path is zero", async () => {
    const h = renameSetup(true);
    h.task.wp_path_id = "0";
    h.offline.get115TaskFileParent = vi.fn(async () => "22");
    const outcome = await h.verify.afterSubmit({ ...ed2kInput, folderId: "" }, { scope: new LifecycleScope("default") });
    expect(outcome.code).toBe("VERIFIED");
    expect(h.rename).toHaveBeenCalledOnce();
});

it.each([["0", "FILE_ID_MISSING"], ["999", "FILE_NOT_FOUND"], ["102", "SIZE_CONFLICT"]])(
    "reports ED2K evidence failures for file %s without mutation", async (id, code) => {
        const h = renameSetup(true);
        h.task.file_id = id;
        expect((await h.run()).code).toBe(code);
        expect(h.rename).not.toHaveBeenCalled();
        expect(h.deleteFiles).not.toHaveBeenCalled();
    });

it("does not use an unrelated URL-less task or rename based on a filename alone", async () => {
    const h = renameSetup(true);
    delete h.task.url;
    h.task.task_id = "99";
    expect((await h.run()).status).toBe("pending");
    expect(h.rename).not.toHaveBeenCalled();
});

it("preserves disc numbers even when the template only specifies code", async () => {
    const h = renameSetup();
    h.dir.data[0].n = "ABC-123-CD1-C.mkv";
    Object.assign(h.dir.data[1], { n: "ABC-123-CD2-C.mkv", s: h.dir.data[0].s });
    await h.run();
    expect(h.rename.mock.calls.map(call => call[2])).toEqual(["ABC-123-CD1.mkv", "ABC-123-CD2.mkv"]);
});

it.each(["disabled", "undersized", "conflict", "unchanged", "ambiguous", "missing title", "failed", "unverified"])("does not rename when %s", async reason => {
    const h = renameSetup();
    if (reason === "disabled") h.values.enable115OfflineVerify = false;
    if (reason === "undersized") h.dir.data[0].s = 10;
    if (reason === "conflict") h.dir.data[1].n = "abc-123.MP4";
    if (reason === "unchanged") h.dir.data[0].n = "ABC-123.mp4";
    if (reason === "ambiguous") Object.assign(h.dir.data[1], { n: "ABC-123-C.mkv", s: h.dir.data[0].s });
    if (reason === "missing title") h.values.oneOneFiveRenameTemplate = "${code} ${title}";
    if (reason === "failed") h.task.status = -1;
    if (reason === "unverified") h.task.wp_path_id = "999";
    await h.run();
    expect(h.rename).not.toHaveBeenCalled();
});

it("stops before rename when verification is switched off during a directory read", async () => {
    const h = renameSetup();
    const read = h.offline.listDirectory;
    h.offline.listDirectory = async (...args) => {
        const data = await read(...args);
        h.values.enable115OfflineVerify = false;
        return data;
    };
    await h.run();
    expect(h.rename).not.toHaveBeenCalled();
});

it("keeps verification success separate from rename failure and never retries", async () => {
    const h = renameSetup();
    h.rename.mockRejectedValue(new Error("changed account"));
    expect(await h.run()).toMatchObject({ status: "verified", renameSummary: expect.stringContaining("请在 115 确认") });
    expect(h.rename).toHaveBeenCalledOnce();
});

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

it("renames a newly completed magnet on the first one-second recheck", async () => {
    vi.useFakeTimers();
    const h = renameSetup();
    h.verify.intervalMs = undefined;
    const list = vi.spyOn(h.offline, "listTasks");
    h.task.status = 1;
    try {
        const run = h.run();
        await vi.advanceTimersByTimeAsync(999);
        expect(list).toHaveBeenCalledOnce();
        h.task.status = 2;
        await vi.advanceTimersByTimeAsync(1);
        expect((await run).status).toBe("verified");
        expect(h.rename).toHaveBeenCalledOnce();
        expect(list).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
});

it("backs off for pending tasks and preserves the overall wait budget", async () => {
    vi.useFakeTimers();
    const h = setup();
    h.verify.intervalMs = undefined;
    h.task.status = 1;
    const start = Date.now(), times = [];
    const list = h.offline.listTasks.bind(h.offline);
    h.offline.listTasks = (...args) => { times.push(Date.now() - start); return list(...args); };
    try {
        const run = h.verify.afterSubmit(input);
        await vi.runAllTimersAsync();
        expect((await run).status).toBe("pending");
        expect(times).toEqual([0, 1000, 3000, 6000, 11000, 19000, 29000, 39000, 50000]);
    } finally { vi.useRealTimers(); }
});

it("rechecks a late magnet directory quickly and reports the rename stage", async () => {
    vi.useFakeTimers();
    let stored;
    vi.stubGlobal("sessionStorage", { setItem: (_, value) => { stored = value; }, getItem: () => stored });
    const h = renameSetup();
    h.verify.intervalMs = undefined;
    h.task.status = 1;
    vi.spyOn(h.offline, "listDirectory").mockResolvedValueOnce({ items: [], total: 0, hasMore: false });
    let stage;
    h.rename.mockImplementation(async () => { stage = recent115Verification(); return { success: true }; });
    try {
        const run = h.run();
        await vi.advanceTimersByTimeAsync(5900);
        expect(recent115Verification().code).toBe("WAIT_TASK");
        h.task.status = 2;
        await vi.advanceTimersByTimeAsync(100);
        expect(recent115Verification().code).toBe("WAIT_INDEX");
        expect(h.rename).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1000);
        expect((await run).status).toBe("verified");
        expect(stage).toMatchObject({ code: "RENAMING", type: "magnet", elapsedMs: 7000 });
        expect(recent115Verification()).toMatchObject({ code: "VERIFIED", elapsedMs: 7000 });
    } finally {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    }
});

it("bounds polling and cancels waits", async () => {
    const { task, verify, offline } = setup();
    vi.spyOn(offline, "listTasks");
    task.status = 1;
    expect((await verify.afterSubmit(input)).status).toBe("pending");
    expect(offline.listTasks).toHaveBeenCalledTimes(9);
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

it("selects the submitted job when a previous task shares the resource", async () => {
    const h = renameSetup();
    const item = { taskId: "5", infoHash: input.infoHash, directoryId: "33", parentId: "22", statusCode: 2 };
    h.offline.listTasks = vi.fn(async () => ({ items: [{ ...item, taskId: "4", directoryId: "999" }, item] }));
    expect((await h.run()).renameCode).toBe("RENAMED");
    expect(h.rename).toHaveBeenCalledOnce();
    h.offline.listTasks.mockResolvedValue({ items: [item, item] });
    expect((await h.run()).code).toBe("MULTIPLE_TASKS");
    expect(h.rename).toHaveBeenCalledOnce();
});

it("does not let optional junk cleanup failure hide verification or block rename", async () => {
    const h = renameSetup();
    h.values.enable115CleanupJunkFiles = true;
    h.deleteFiles.mockRejectedValue(new Error("cleanup unavailable"));
    expect(await h.run()).toMatchObject({ status: "verified", cleanupWarning: true, renameCode: "RENAMED" });
    expect(h.deleteFiles).toHaveBeenCalledOnce();
    expect(h.rename).toHaveBeenCalledOnce();
});

it("keeps concurrent history results keyed to each original submission", () => {
    const { offline } = setup();
    const first = offline.beginVerification({ ...input, attemptId: "first" }, { code: "VERIFYING" });
    const second = offline.beginVerification({ ...input, attemptId: "second" }, { code: "VERIFYING" });
    second({ code: "VERIFIED" });
    first({ code: "PENDING" });
    expect(offline.getVerificationStatus("first").code).toBe("PENDING");
    expect(offline.getVerificationStatus("second").code).toBe("VERIFIED");
    expect(offline.getVerificationStatus(input.infoHash).code).toBe("VERIFIED");
});

it.each(["COLLISION_UNVERIFIED", "COLLISION", "UNCHANGED"])("verifies a large shared directory with %s", async renameCode => {
    const h = renameSetup(true);
    const items = [{ name: renameCode === "UNCHANGED" ? "ABC-123.vob" : "video.restored.vob",
        fileId: "101", folderId: "22", size: ed2kInput.ed2kSize }];
    if (renameCode === "COLLISION") items.push({ name: "ABC-123.vob", fileId: "102" });
    h.offline.listDirectory = vi.fn(async () => ({ items, total: 1100, nextOffset: items.length, hasMore: true }));
    const markDownloaded = vi.fn(async () => true);
    const listener = vi.fn();
    h.offline.onVerificationUpdate(() => { throw new Error("subscriber"); });
    const unsubscribe = h.offline.onVerificationUpdate(listener);
    const invalidate = vi.spyOn(h.verify.match, "invalidate");
    const result = await h.verify.afterSubmit(ed2kInput, { scope: new LifecycleScope("large"), markDownloaded });
    expect(result).toMatchObject({ status: "verified", marked: true, renameCode });
    expect(invalidate).toHaveBeenCalledWith("ABC-123");
    expect(listener.mock.lastCall[0]).toMatchObject({ carNum: "ABC-123", status: "verified" });
    expect(unsubscribe()).toBe(true);
    expect(h.offline.listDirectory).toHaveBeenCalledExactlyOnceWith("one115", "22", expect.objectContaining({ order: "newest" }));
    expect(h.rename).not.toHaveBeenCalled();
    expect(h.deleteFiles).not.toHaveBeenCalled();
});

it("rejects a partial listing if the account changes during enumeration", async () => {
    const h = renameSetup(true);
    h.offline.getAccountIdentity.mockResolvedValueOnce({ accountId: "7" }).mockResolvedValue({ accountId: "8" });
    h.offline.listDirectory = async () => ({
        items: [{ fileId: "101", folderId: "22", name: "video.mp4", size: ed2kInput.ed2kSize }],
        total: 1100, nextOffset: 1, hasMore: true,
    });
    expect(await h.run()).toMatchObject({ status: "unverified", code: "ACCOUNT_CHANGED" });
    expect(h.rename).not.toHaveBeenCalled();
});

it("reports the scan limit on a large shared directory miss", async () => {
    const h = renameSetup(true);
    h.offline.listDirectory = vi.fn(async (_, id, { offset }) => ({
        items: [{ fileId: String(500 + offset), name: "other.mp4" }], total: 1100, nextOffset: offset + 1, hasMore: true,
    }));
    expect(await h.run()).toMatchObject({ status: "unverified", code: "SCAN_LIMIT" });
    expect(h.offline.listDirectory).toHaveBeenCalledTimes(10);
});
