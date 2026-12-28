import { expect, it, vi } from "vitest";
import { recent115Verification } from "../src/core/one115-verification-diagnostic.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { createOne115Adapter } from "../src/integrations/one115/manifest.js";
import { OfflineService } from "../src/services/offline-service.js";
import { HttpService } from "../src/services/http-service.js";
import { UserscriptHttpAdapter } from "../src/platform/userscript/userscript-http-adapter.js";
import { ExternalUrlPolicy } from "../src/services/external-url-policy.js";
import { OneOneFiveMatchService } from "../src/services/one-one-five-match-service.js";
import { OneOneFiveVerifyService } from "../src/services/one-one-five-verify-service.js";
import parents from "./fixtures/integrations/one115/ed2k-parent.json";
import tasks from "./fixtures/integrations/one115/verify-tasks.json";
import taskPages from "./fixtures/integrations/one115/verify-task-pages.json";
import ed2kDirectory from "./fixtures/integrations/one115/verify-ed2k-directory.json";
import directory from "./fixtures/integrations/one115/verify-directory.json";

const input = { taskId: "5", infoHash: "A".repeat(40), accountId: "7", folderId: "22", carNum: "ABC-123" };
function setup() {
    const task = structuredClone(tasks), dir = structuredClone(directory);
    const values = { enable115OfflineVerify: true, enable115CleanupFailedTasks: true, enable115CleanupJunkFiles: true };
    const settings = { snapshot: () => ({ ...values }) };
    const adapter = createOne115Adapter({ request: async ({ url }) => ({ data: url.includes("task_lists") ? task :
        ["34", "35"].includes(new URL(url).searchParams.get("cid")) && dir.path[0].cid === "33"
            ? { state: true, data: [], count: 0 } : dir }) });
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
    h.offline.get115TaskFileDetails = vi.fn(async () => ({ parentId: "22" }));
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
    h.offline.get115TaskFileDetails = vi.fn(async () => null);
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

it.each(["", "101"])("verifies a direct video without a task folder (destination %s)", async folderId => {
    const h = renameSetup(true);
    const size = Number(parents.direct.data[0].file_size);
    h.task.url = h.task.url.replace(String(ed2kInput.ed2kSize), String(size));
    h.task.wp_path_id = "101";
    Object.assign(h.dir, structuredClone(parents.direct));
    const list = vi.spyOn(h.offline, "listDirectory");
    const run = () => h.verify.afterSubmit({ ...ed2kInput, folderId, ed2kSize: size }, { scope: new LifecycleScope("direct") });
    expect(await run()).toMatchObject({ code: "VERIFIED", largestVideoBytes: size, renameCode: "COLLISION_UNVERIFIED" });
    h.offline.getAccountIdentity.mockResolvedValueOnce({ accountId: "7" }).mockResolvedValueOnce({ accountId: "8" });
    expect((await run()).code).toBe("ACCOUNT_CHANGED");
    for (const change of [{ file_id: "102" }, { file_size: "1" }, { file_name: "source.txt" },
        { user_id: "8" }, { is_dir: 1 }, { file_category: "0" }, { fid: "999" }]) {
        h.dir.data = [{ ...parents.direct.data[0], ...change }];
        expect((await run()).status).toBe("unverified");
    }
    expect(list).not.toHaveBeenCalled();
    expect(h.rename).not.toHaveBeenCalled();
    expect(h.deleteFiles).not.toHaveBeenCalled();
    expect(h.deleteOfflineTask).not.toHaveBeenCalled();
});

it.each(["verified", "wrong id", "wrong size", "moved", "switched"])("locates PRWF-014 in shared AV after missing details (%s)", async scenario => {
    const h = renameSetup(true);
    const size = Number(parents.sharedAV.data[1].s);
    h.task.url = h.task.url.replace(String(ed2kInput.ed2kSize), String(size)).replace("ABC-123", "PRWF-014");
    h.task.wp_path_id = "101";
    Object.assign(h.dir, structuredClone(parents.sharedAV));
    h.offline.get115TaskFileDetails = vi.fn(async () => null);
    const search = vi.spyOn(h.offline, "searchFilePage");
    const list = vi.spyOn(h.offline, "listDirectory");
    if (scenario === "wrong id") h.dir.data[1].fid = "102";
    if (scenario === "wrong size") h.dir.data[1].s = "123";
    if (scenario === "moved") list.mockResolvedValue({ directoryId: "22", total: 0, nextOffset: 0, hasMore: false, items: [] });
    if (scenario === "switched") h.offline.getAccountIdentity.mockImplementation(async () => ({ accountId: list.mock.calls.length ? "8" : "7" }));
    const result = await h.verify.afterSubmit({ ...ed2kInput, carNum: "PRWF-014", folderId: "101", ed2kSize: size },
        { scope: new LifecycleScope("shared-av") });
    expect(search).toHaveBeenNthCalledWith(1, "one115", "PRWF-014", expect.anything());
    expect(search).toHaveBeenCalledTimes(scenario === "wrong id" ? 4 : scenario === "moved" ? 2 : 1);
    if (scenario === "wrong id") expect(result.code).toBe("SEARCH_ID_MISS");
    if (scenario === "moved") expect(result.code).toBe("SEARCH_DIRECTORY_MISS");
    expect(result.status).toBe(scenario === "verified" ? "verified" : "unverified");
    if (scenario === "verified") {
        expect(result.largestVideoBytes).toBe(size);
        expect(h.rename).toHaveBeenCalledExactlyOnceWith("one115", "101", "PRWF-014.mp4", expect.anything());
    } else expect(h.rename).not.toHaveBeenCalled();
    expect(h.deleteFiles).not.toHaveBeenCalled();
});

it("uses the explicit destination when the ED2K task repeats its file ID as parent", async () => {
    const h = renameSetup(true);
    h.task.wp_path_id = h.task.file_id;
    expect((await h.run()).code).toBe("VERIFIED");
    expect(h.rename).toHaveBeenCalledExactlyOnceWith("one115", "101", "ABC-123.mp4", expect.anything());
});

it("retries a delayed ED2K parent without guessing a file or a folder", async () => {
    const h = renameSetup(true);
    delete h.task.wp_path_id;
    h.offline.get115TaskFileDetails = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ parentId: "22" });
    const result = await h.verify.afterSubmit({ ...ed2kInput, folderId: "" }, { scope: new LifecycleScope("late") });
    expect(result.code).toBe("VERIFIED");
    expect(h.offline.get115TaskFileDetails).toHaveBeenCalledTimes(2);
    expect(h.rename).toHaveBeenCalledOnce();
});

it("checks the actual parent by file ID when the default task path is zero", async () => {
    const h = renameSetup(true);
    h.task.wp_path_id = "0";
    h.offline.get115TaskFileDetails = vi.fn(async () => ({ parentId: "22" }));
    const outcome = await h.verify.afterSubmit({ ...ed2kInput, folderId: "" }, { scope: new LifecycleScope("default") });
    expect(outcome.code).toBe("VERIFIED");
    expect(h.rename).toHaveBeenCalledOnce();
});

it.each([["0", "FILE_ID_MISSING"], ["999", "SEARCH_ID_MISS"], ["102", "SIZE_CONFLICT"]])(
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

it.each(["disabled", "undersized", "conflict", "unchanged", "ambiguous", "failed", "unverified"])("does not rename when %s", async reason => {
    const h = renameSetup();
    if (reason === "disabled") h.values.enable115OfflineVerify = false;
    if (reason === "undersized") h.dir.data[0].s = 10;
    if (reason === "conflict") h.dir.data[1].n = "abc-123.MP4";
    if (reason === "unchanged") h.dir.data[0].n = "ABC-123.mp4";
    if (reason === "ambiguous") Object.assign(h.dir.data[1], { n: "ABC-123-C.mkv", s: h.dir.data[0].s });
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
    expect(deleteFiles).toHaveBeenCalledWith(["103"], "33", { scope: undefined, expectedAccountId: "7", canCleanup: expect.any(Function) });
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
    await expect(verify.afterSubmit(input)).resolves.toMatchObject({ status: "unverified", code: reason === "mismatched movie" ? "VIDEO_IDENTITY_MISMATCH" : "DIRECTORY_UNVERIFIED" });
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
    expect(deleteOfflineTask).toHaveBeenCalledWith(task.info_hash, { scope: undefined, expectedAccountId: "7", canCleanup: expect.any(Function) });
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

it("rejects another account's failed task even with cleanup disabled", async () => {
    const h = setup();
    h.values.enable115CleanupFailedTasks = false;
    h.task.status = 1;
    const poll = () => h.verify.afterSubmit({ ...input, taskId: input.infoHash }, { singleStep: true });
    expect(await poll()).toMatchObject({ code: "WAIT_TASK" });
    h.offline.getAccountIdentity.mockResolvedValue({ accountId: "8" });
    h.task.status = -1;
    expect(await poll()).toMatchObject({ code: "ACCOUNT_CHANGED", status: "unverified" });
    expect(h.offline.getAccountIdentity).toHaveBeenCalledWith("one115", expect.objectContaining({ force: true }));
    expect(h.deleteOfflineTask).not.toHaveBeenCalled();
});

it.each([-1, 2])("guards queued cleanup through actual request dispatch for task status %s", async status => {
    for (const action of ["disable", "toggle", "switch", "unchanged"]) {
        let uid = "7", blockers;
        const waiting = [], sent = [], reply = structuredClone(tasks);
        reply.tasks[0].status = status;
        const gm = vi.fn(({ url, onload }) => {
            const ok = response => onload({ status: 200, response, finalUrl: url });
            if (url.includes("task_lists&page=2")) return void waiting.push(() => ok(reply));
            if (url.includes("task_lists")) return ok(reply);
            if (url.includes("downpath")) return ok({ state: true, data: [{ user_id: uid }] });
            if (url.includes("task_del") || url.includes("rb/delete")) {
                sent.push(url);
                return ok({ state: true });
            }
            if (url.includes("/files")) return ok(new URL(url).searchParams.get("cid") === "33" ? directory : { state: true, data: [], count: 0 });
            throw new Error(url);
        });
        const adapter = createOne115Adapter(new HttpService(new UserscriptHttpAdapter(gm, null), new ExternalUrlPolicy()));
        const method = status === -1 ? "deleteOfflineTask" : "deleteFiles";
        const provider = { ...adapter, [method]: (...args) => {
            blockers = Promise.all(Array.from({ length: 4 }, () => adapter.listTasks({ page: 2 })));
            return adapter[method](...args);
        } };
        const offline = new OfflineService({ getAdapter: () => provider });
        const values = { enable115Offline: true, enable115OfflineVerify: true, enable115CleanupFailedTasks: true, enable115CleanupJunkFiles: true };
        const settings = Object.assign(new EventTarget(), { snapshot: () => values });
        const scope = new LifecycleScope("queued-cleanup");
        const run = offline.createVerifier(settings).afterSubmit(input, { scope });
        await vi.waitFor(() => expect(waiting).toHaveLength(4));
        if (action === "switch") uid = "8";
        if (action === "disable") values.enable115Offline = false;
        if (action === "toggle") {
            values.enable115Offline = false;
            settings.dispatchEvent(new Event("settings.changed"));
            values.enable115Offline = true;
        }
        waiting.forEach(release => release());
        await blockers;
        const outcome = await run;
        if (action === "disable") expect(outcome.status).toBe("disabled");
        if (action === "switch") expect(outcome.code).toBe("ACCOUNT_CHANGED");
        expect(sent).toHaveLength(action === "unchanged" ? 1 : 0);
        scope.dispose();
    }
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

it.each(["avav77.xyz@", "cdn42.stream9.example@", "[mirror88.co.uk] ", "channel99@", "【group55】", ""])("verifies the EKDV-702 magnet with %s in a mixed directory", async prefix => {
    const h = renameSetup();
    const size = 4531190497;
    const files = [
        { cid: "34", pid: "33", n: "extras" },
        { fid: "101", cid: "33", n: prefix + "EKDV702.mp4", s: String(size) },
        ...["guide.chm", "cover.jpg", "links.mht", "code.png", "app.apk", "archive.zip", "START-012.mp4",
            ...Array.from({ length: 9 }, (_, i) => "extra-" + i + ".jpg")].map((n, i) =>
            ({ fid: String(102 + i), cid: "33", n, s: n.endsWith(".mp4") ? size * 2 : 1024 })),
    ];
    Object.assign(h.dir, { count: files.length, data: files });
    const run = () => h.verify.afterSubmit({ ...input, carNum: "EKDV-702" }, { scope: new LifecycleScope("ekdv") });
    expect(await run()).toMatchObject({ code: "VERIFIED", largestVideoBytes: size });
    expect(h.rename).toHaveBeenCalledExactlyOnceWith("one115", "101", "EKDV-702.mp4",
        expect.objectContaining({ expectedName: files[1].n, expectedAccountId: "7" }));
    files[1].n = prefix + "EKDV702-ABC-123.mp4";
    expect((await run()).code).toBe("VIDEO_IDENTITY_MISMATCH");
    expect(h.rename).toHaveBeenCalledOnce();
    expect(h.deleteFiles).not.toHaveBeenCalled();
});

it("never accepts the largest magnet video when the detail code is missing", async () => {
    const h = renameSetup();
    const markDownloaded = vi.fn();
    expect(await h.verify.afterSubmit({ ...input, carNum: "" }, { scope: new LifecycleScope("missing-code"), markDownloaded }))
        .toMatchObject({ status: "unverified", code: "MOVIE_CODE_MISSING" });
    expect(h.deleteFiles).not.toHaveBeenCalled();
    expect(h.rename).not.toHaveBeenCalled();
    expect(markDownloaded).not.toHaveBeenCalled();
});

it("uses the verified folder path with cleanup opt-in and a nameless main video", async () => {
    const h = setup();
    h.dir.data[0].n = "video.mkv";
    expect(await h.verify.afterSubmit(input)).toMatchObject({ code: "VERIFIED", removedFileCount: 1 });
    expect(h.deleteFiles).toHaveBeenCalledExactlyOnceWith(["103"], "33", expect.anything());
});

function folderOnly(names) {
    const h = renameSetup();
    h.dir.path = [{ cid: "22", pid: "0", name: "AV" }, { cid: "33", pid: "22", name: "avav77.xyz@EKDV702" }];
    h.dir.data = names.map((n, index) => ({ n, fid: String(101 + index), cid: "33", s: 4531190497 }));
    h.dir.count = names.length;
    const markDownloaded = vi.fn(async () => true);
    const run = () => h.verify.afterSubmit({ ...input, carNum: "EKDV-702" }, { scope: new LifecycleScope("folder"), markDownloaded });
    return { ...h, run, markDownloaded };
}

it("uses the task folder for a single main video, ignoring large previews and small clips", async () => {
    const h = folderOnly(["video.mp4", "EKDV-702-sample.mp4", "trailer.mkv", "预告片.mp4", "clip.mp4"]);
    h.dir.data[4].s = 1024;
    expect(await h.run()).toMatchObject({ code: "VERIFIED", marked: true });
    expect(h.rename).toHaveBeenCalledExactlyOnceWith("one115", "101", "EKDV-702.mp4", expect.objectContaining({ expectedName: "video.mp4" }));
});

it.each(["CD", "Disc", "Part"])("preserves %s numbers from a single folder-matched set", async marker => {
    const h = folderOnly([marker + "2.mp4", marker + "1.mp4"]);
    expect((await h.run()).code).toBe("VERIFIED");
    expect(h.rename.mock.calls.map(call => call[2])).toEqual([2, 1].map(i => "EKDV-702-" + marker.toUpperCase() + i + ".mp4"));
});

it.each([
    ["gaps", ["CD1.mp4", "CD3.mp4"]], ["partial", ["CD1.mp4", "CD2.mp4"]],
    ["mixed", ["video.mp4", "START-012.mp4"]], ["conflict", ["EKDV703.mp4"]],
    ["multiple", ["video.mp4", "movie.mp4"]], ["samples", ["preview.mp4", "样片.mp4"]],
    ["different sets", ["a-CD1.mp4", "b-CD2.mp4"]], ["duplicate", ["CD1.mp4", "CD01.mkv"]],
    ["shared", ["video.mp4"]], ["ancestor", ["video.mp4"]], ["wrong id", ["video.mp4"]],
    ["wrong account", ["video.mp4"]], ["missing id", ["video.mp4"]],
])("does not mutate on ambiguous folder evidence: %s", async (mode, names) => {
    const h = folderOnly(names);
    h.values.enable115CleanupJunkFiles = true;
    h.dir.data.push({ fid: "999", cid: "33", n: "junk.txt", s: 12 });
    h.dir.count++;
    if (mode === "partial") h.dir.data[1].s = 1024;
    if (mode === "shared") h.dir.path[1].name = "AV";
    if (mode === "ancestor") { h.dir.path[0].name = "EKDV-702"; h.dir.path[1].name = "extras"; }
    if (mode === "wrong id") h.dir.path[1].cid = "99";
    if (mode === "wrong account") h.offline.getAccountIdentity.mockResolvedValue({ accountId: "8" });
    if (mode === "missing id") delete h.dir.path[1].cid;
    expect((await h.run()).status).not.toBe("verified");
    expect(h.rename).not.toHaveBeenCalled();
    expect(h.deleteFiles).not.toHaveBeenCalled();
    expect(h.markDownloaded).not.toHaveBeenCalled();
});

it("prefers an exact filename even in a matching folder with a larger anonymous video", async () => {
    const h = folderOnly(["video.mp4", "EKDV702.mkv"]);
    h.dir.data[1].s = 200000000;
    expect(await h.run()).toMatchObject({ code: "VERIFIED", largestVideoBytes: 200000000 });
    expect(h.rename).toHaveBeenCalledExactlyOnceWith("one115", "102", "EKDV-702.mkv", expect.anything());
});

it("rechecks account after reading a single file before applying its plan", async () => {
    const h = renameSetup(true);
    h.offline.getAccountIdentity.mockResolvedValueOnce({ accountId: "7" }).mockResolvedValueOnce({ accountId: "8" });
    expect((await h.run()).code).toBe("ACCOUNT_CHANGED");
    expect(h.rename).not.toHaveBeenCalled();
    expect(h.deleteFiles).not.toHaveBeenCalled();
});

it("reassesses all candidates when the live size threshold changes during verification", async () => {
    const h = renameSetup();
    h.values.enable115CleanupJunkFiles = true;
    Object.assign(h.dir.data[1], { n: "ABC-123-new.mp4", s: 120 * 1024 * 1024 });
    h.offline.getAccountIdentity.mockImplementationOnce(async () => {
        h.values.oneOneFiveVerifyMinSizeMB = 100;
        return { accountId: "7" };
    });
    expect((await h.run()).code).toBe("VIDEO_AMBIGUOUS");
    expect(h.rename).not.toHaveBeenCalled();
    expect(h.deleteFiles).not.toHaveBeenCalled();
});

it("does not use the first hash match when another job appears on the next page", async () => {
    const h = setup();
    const item = { infoHash: input.infoHash, directoryId: "33", parentId: "22", statusCode: 2 };
    h.offline.listTasks = vi.fn(async (_, { page }) => ({ items: [{ ...item, taskId: String(page) }], hasMore: page === 1 }));
    expect((await h.verify.afterSubmit({ ...input, taskId: input.infoHash })).code).toBe("MULTIPLE_TASKS");
    expect(h.deleteFiles).not.toHaveBeenCalled();
});

it.each(["", "101"])("recovers after stale account folders and a delayed compact search on page two (%s)", async parent => {
    const h = renameSetup(true);
    h.task.wp_path_id = parent;
    h.offline.getAccountIdentity.mockResolvedValue({ accountId: "7", downloadFolders: ["98"] });
    h.offline.get115TaskFileDetails = vi.fn(async () => null);
    const list = h.offline.listDirectory.bind(h.offline);
    h.offline.listDirectory = async (provider, folder, options) => folder === "98"
        ? { total: 0, items: [], nextOffset: 0, hasMore: false } : list(provider, folder, options);
    const adapter = createOne115Adapter({ request: async () => ({ data: parents.searchLong }) });
    let round = 0;
    h.offline.searchFilePage = vi.fn(async (_, keyword, { offset }) => {
        if (keyword === "ABC-123") round++;
        if (round < 2 || keyword !== "ABC123") return { items: [], hasMore: false };
        return offset ? adapter.searchFilePage(keyword) : { items: [], nextOffset: 100, hasMore: true };
    });
    const result = await h.verify.afterSubmit({ ...ed2kInput, folderId: "" }, { scope: new LifecycleScope("search") });
    expect(result.code).toBe("VERIFIED");
    expect(h.rename).toHaveBeenCalledOnce();
    expect(h.deleteFiles).not.toHaveBeenCalled();
    expect(h.offline.searchFilePage).toHaveBeenCalledTimes(5);
});

it.each(["22", "33"])("checks exact file details when the destination listing lags (parent %s)", async parentId => {
    const h = renameSetup(true);
    h.offline.listDirectory = async () => ({ total: 0, items: [], nextOffset: 0, hasMore: false });
    h.offline.get115TaskFileDetails = async () => ({ parentId, accountId: "7",
        video: { fileId: "101", name: "ABC-123.mkv", size: ed2kInput.ed2kSize } });
    expect((await h.run()).code).toBe(parentId === "22" ? "VERIFIED" : "TASK_FOLDER_CONFLICT");
    expect(h.rename).not.toHaveBeenCalled();
    expect(h.deleteFiles).not.toHaveBeenCalled();
});

it("keeps ED2K wait evidence across retries and replaces progress with the final outcome", async () => {
    vi.useFakeTimers();
    const entries = new Map();
    vi.stubGlobal("sessionStorage", { setItem: (k, v) => entries.set(k, v), getItem: k => entries.get(k) });
    try {
        const h = renameSetup(true);
        h.verify.intervalMs = undefined;
        h.offline.get115TaskFileDetails = async () => null;
        h.offline.searchFilePage = async () => ({ items: [], hasMore: false });
        vi.spyOn(h.offline, "listDirectory").mockResolvedValue({ total: 0, nextOffset: 0, items: [], hasMore: false });
        const run = h.run();
        await vi.advanceTimersByTimeAsync(3000);
        expect(recent115Verification("ed2k")).toMatchObject({ code: "WAIT_INDEX", waitReason: "SEARCH_EMPTY", indexRetry: 3, delayMs: 3000 });
        expect(h.offline.getVerificationStatus(ed2kInput.infoHash).summary).toContain("3 秒后自动复查");
        await vi.advanceTimersByTimeAsync(3000);
        expect(recent115Verification()).toMatchObject({ waitReason: "FILE_NOT_FOUND", lastSearch: "SEARCH_EMPTY", indexRetry: 4, delayMs: 5000 });
        expect(JSON.stringify(recent115Verification())).not.toContain("ABC-123");
        await vi.runAllTimersAsync();
        expect((await run).code).toBe("SEARCH_EMPTY");
        expect(h.offline.getVerificationStatus(ed2kInput.infoHash).code).toBe("SEARCH_EMPTY");
        expect(recent115Verification()).not.toHaveProperty("waitReason");
        expect(h.rename).not.toHaveBeenCalled();
    } finally {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    }
});

it.each(["folder", "source", "collision", "different name", "wrong size", "other code", "preview", "multiple", "moved", "account", "truncated"])(
    "renames only the uniquely verified ED2K search result by its actual file ID (%s)", async scenario => {
        const h = renameSetup(true);
        h.values.enable115CleanupJunkFiles = true;
        h.task.wp_path_id = "101";
        Object.assign(h.dir, structuredClone(parents.taskFolder));
        h.offline.get115TaskFileDetails = vi.fn(async () => null);
        const row = h.dir.data[0];
        if (["source", "different name"].includes(scenario)) {
            row.cid = h.dir.path[0].cid = "22";
            h.dir.path[0].pid = "0";
            if (scenario === "source") row.n = "ABC-123 original.mkv";
        }
        if (scenario === "wrong size") row.s = "157286401";
        if (scenario === "other code") row.n = "ABC-1234.mp4";
        if (scenario === "preview") row.n = "ABC-123-sample.mp4";
        if (scenario === "collision") {
            h.dir.data.push({ ...row, fid: "502", n: "ABC-123.mp4", s: "123" });
            h.dir.count++;
        }
        if (scenario === "multiple") {
            h.dir.data.push({ ...row, fid: "502" });
            h.dir.count++;
        }
        const list = vi.spyOn(h.offline, "listDirectory");
        if (scenario === "moved") list.mockResolvedValue({ directoryId: "101", total: 0, items: [], nextOffset: 0, hasMore: false });
        if (scenario === "account") h.offline.getAccountIdentity.mockImplementation(async () => ({ accountId: list.mock.calls.length ? "8" : "7" }));
        if (scenario === "truncated") h.dir.count = 400;
        const markDownloaded = vi.fn(async () => true);
        const outcome = await h.verify.afterSubmit({ ...ed2kInput, folderId: "101", ed2kName: "ABC-123%20original.mkv" },
            { scope: new LifecycleScope("search-folder"), markDownloaded });
        if (["source", "folder", "collision"].includes(scenario)) {
            expect(outcome).toMatchObject({ status: "verified", basis: "located", marked: true });
            expect(markDownloaded).toHaveBeenCalledOnce();
            expect(list).toHaveBeenCalledOnce();
            if (scenario === "collision") {
                expect(outcome.renameCode).toBe("COLLISION");
                expect(h.rename).not.toHaveBeenCalled();
            } else {
                expect(outcome.renameCode).toBe("RENAMED");
                expect(h.rename).toHaveBeenCalledExactlyOnceWith("one115", "501",
                    scenario === "folder" ? "ABC-123.mp4" : "ABC-123.mkv",
                    expect.objectContaining({ expectedName: row.n, expectedAccountId: "7" }));
            }
        } else {
            expect(outcome.status).toBe("unverified");
            expect(markDownloaded).not.toHaveBeenCalled();
            expect(h.rename).not.toHaveBeenCalled();
        }
        expect(h.deleteFiles).not.toHaveBeenCalled();
    });

it.each([["video.mp4"], ["CD1.mp4", "CD2.mp4"], ["ABC123@1080p.mp4"]])("renames the main video or discs inside a single child (%s)", async (...names) => {
    const h = renameSetup();
    h.values.enable115CleanupJunkFiles = true;
    const child = names.map((name, i) => ({ fileId: String(801 + i), name, size: 200000000, folderId: "35" }));
    h.offline.listDirectory = vi.fn(async (_, folder) => {
        const root = folder === "33";
        const items = root ? [{ name: "Video", directoryId: "35", isFolder: true, folderId: "33" },
            { fileId: "90", name: "junk.txt", size: 1, folderId: "33" }] : child;
        return { directoryId: folder, directoryName: root ? "host@ABC123" : "Video", parentId: root ? "22" : "33",
            total: items.length, nextOffset: items.length, items, hasMore: false };
    });
    expect(await h.run()).toMatchObject({ status: "verified", renameCode: "RENAMED" });
    expect(h.rename.mock.calls.map(call => call[1])).toEqual(child.map(file => file.fileId));
    expect(h.rename.mock.calls.map(call => call[2])).toEqual(names.length === 1 ? ["ABC-123.mp4"] : ["ABC-123-CD1.mp4", "ABC-123-CD2.mp4"]);
    expect(h.deleteFiles).not.toHaveBeenCalled();
});

it("keeps a full index budget after the fast and slow download polls", async () => {
    vi.useFakeTimers();
    try {
        const h = setup();
        h.verify.intervalMs = undefined;
        const times = [];
        h.offline.listTasks = vi.fn(async () => {
            times.push(Date.now());
            return { items: [{ ...input, statusCode: times.length <= 9 ? "1" : 2,
                directoryId: times.length < 15 ? "" : "33", parentId: "22" }] };
        });
        const result = h.verify.afterSubmit(input, { maxWaitMs: 1800000 });
        await vi.advanceTimersByTimeAsync(50000);
        expect(h.offline.getVerificationStatus("abc123").summary).toContain("后台自动跟进");
        await vi.runAllTimersAsync();
        expect((await result).status).toBe("verified");
        expect(times.slice(1).map((time, i) => (time - times[i]) / 1000)).toEqual([1, 2, 3, 5, 8, 12, 15, 30, 45, 1, 2, 3, 5, 8]);
    } finally { vi.useRealTimers(); }
});

function pagedMagnet() {
    const h = renameSetup(), pages = structuredClone(taskPages), reads = [];
    const adapter = createOne115Adapter({ request: async ({ url }) => {
        const number = Number(new URL(url).searchParams.get("page"));
        reads.push(number);
        return { data: pages[number - 1] };
    } });
    h.offline.listTasks = (_, options) => adapter.listTasks(options);
    const markDownloaded = vi.fn(async () => true);
    const lookup = vi.spyOn(h.offline, "listDirectory");
    const step = ({ taskScan, scanRetries } = {}) => h.verify.afterSubmit({
        ...input, taskId: input.infoHash, taskIdIsHash: true, taskScan, scanRetries,
    }, { singleStep: true, scope: new LifecycleScope("paged-115"), markDownloaded });
    const expectNoAction = () => {
        for (const call of [lookup, h.deleteFiles, h.deleteOfflineTask, h.rename, markDownloaded]) expect(call).not.toHaveBeenCalled();
    };
    return { ...h, pages, reads, step, markDownloaded, expectNoAction };
}

it("waits on a running hash and checks the full task list before acting on a unique match", async () => {
    const h = pagedMagnet();
    h.pages[0].tasks[0].status = 1;
    expect(await h.step()).toMatchObject({ status: "pending", code: "WAIT_TASK" });
    expect(h.reads).toEqual([1]);
    h.pages[0].tasks[0].status = 2;
    const partial = await h.step();
    expect(partial).toMatchObject({ status: "pending", code: "WAIT_SCAN", taskPage: 3, taskPages: 4 });
    expect(h.reads).toEqual([1, 1, 2, 3]);
    h.expectNoAction();
    expect(await h.step(partial)).toMatchObject({ status: "verified", marked: true });
    expect(h.reads).toEqual([1, 1, 2, 3, 4, 1]);
    expect(h.rename).toHaveBeenCalledOnce();
    expect(h.markDownloaded).toHaveBeenCalledOnce();
});

it.each([2, -1])("refuses a duplicate hash after the first batch even for task status %s", async status => {
    const h = pagedMagnet();
    h.pages[0].tasks[0].status = status;
    h.pages[3].tasks[0].info_hash = input.infoHash;
    expect(await h.step(await h.step())).toMatchObject({ status: "unverified", code: "MULTIPLE_TASKS" });
    expect(h.reads).toEqual([1, 2, 3, 4]);
    h.expectNoAction();
});

it("restarts when the head changed and rechecks the live task before acting", async () => {
    const h = pagedMagnet();
    const partial = await h.step();
    h.pages[0].tasks[0].task_id = "6";
    const retry = await h.step(partial);
    expect(retry).toMatchObject({ code: "WAIT_SCAN", scanRetries: 1 });
    expect(retry.taskScan).toBeUndefined();
    h.expectNoAction();
    const restarted = await h.step(retry);
    h.pages[0].tasks[0].status = 1;
    expect(await h.step(restarted)).toMatchObject({ status: "pending", code: "WAIT_TASK" });
    expect(h.reads).toEqual([1, 2, 3, 4, 1, 1, 2, 3, 4, 1]);
    h.expectNoAction();
});

it.each([{ page: 3 }, { total: 5 }, { page_count: 5 }, { tasks: [] }])("retries inconsistent task pagination without making changes %j", async invalid => {
    const h = pagedMagnet();
    Object.assign(h.pages[1], invalid);
    const retry = await h.step();
    expect(retry).toMatchObject({ code: "WAIT_SCAN", scanRetries: 1 });
    const last = await h.step(retry);
    expect(last).toMatchObject({ code: "WAIT_SCAN", scanRetries: 2 });
    expect(await h.step(last)).toMatchObject({ status: "unverified", code: "TASK_SCAN_INCOMPLETE" });
    h.expectNoAction();
});

it.each([
    [false, 2, 3], [false, -1, 3], [true, 2, 5], [true, -1, 5],
])("does not act on a single hash match in a truncated scan, existing=%s status=%s", async (existingTask, statusCode, limit) => {
    const h = renameSetup();
    h.values.enable115CleanupJunkFiles = true;
    const markDownloaded = vi.fn();
    const lookup = vi.spyOn(h.offline, "listDirectory");
    h.offline.listTasks = vi.fn(async (_, { page }) => ({ hasMore: true, items: [page === 1
        ? { ...input, taskId: "first", statusCode, directoryId: "33", parentId: "22" }
        : { infoHash: "other" }] }));
    const result = await h.verify.afterSubmit({ ...input, existingTask, taskId: input.infoHash.toLowerCase() },
        { scope: new LifecycleScope("truncated"), markDownloaded });
    expect(result).toMatchObject({ code: "TASK_SCAN_INCOMPLETE", status: "unverified" });
    expect(h.offline.listTasks).toHaveBeenCalledTimes(limit);
    for (const call of [lookup, h.deleteFiles, h.deleteOfflineTask, h.rename, markDownloaded]) expect(call).not.toHaveBeenCalled();
});

it("also refuses a hash-only ED2K receipt when an empty task page still reports more", async () => {
    const h = renameSetup(true);
    h.offline.listTasks = vi.fn(async (_, { page }) => ({ hasMore: true, items: page === 1
        ? [{ taskId: "other", infoHash: h.task.info_hash, statusCode: 2, directoryId: "101", parentId: "22" }] : [] }));
    const markDownloaded = vi.fn();
    const result = await h.verify.afterSubmit({ ...ed2kInput, taskId: h.task.info_hash, taskIdIsHash: true },
        { scope: new LifecycleScope("ed2k-truncated"), markDownloaded });
    expect(result.code).toBe("TASK_SCAN_INCOMPLETE");
    expect(h.rename).not.toHaveBeenCalled();
    expect(markDownloaded).not.toHaveBeenCalled();
});

it("does not replace a missing original task receipt with an unrelated search hit", async () => {
    const h = renameSetup(), markDownloaded = vi.fn();
    h.offline.listTasks = vi.fn(async () => ({ items: [], hasMore: false }));
    h.offline.searchFilePage = vi.fn();
    expect(await h.verify.afterSubmit({ ...input, existingTask: true, filesSelected: false },
        { scope: new LifecycleScope("missing-receipt"), markDownloaded })).toMatchObject({ code: "TASK_UNVERIFIED" });
    for (const call of [h.offline.searchFilePage, h.deleteFiles, h.rename, markDownloaded]) expect(call).not.toHaveBeenCalled();
});

it("accepts a distinct matching task receipt despite later pages", async () => {
    const h = renameSetup();
    h.offline.listTasks = vi.fn(async () => ({ hasMore: true, items: [{ ...input, statusCode: 2, directoryId: "33", parentId: "22" }] }));
    expect((await h.run()).status).toBe("verified");
    expect(h.offline.listTasks).toHaveBeenCalledOnce();
    expect(h.rename).toHaveBeenCalledOnce();
});

it.each([true, false])("proves hash uniqueness before deleting a failed exact task across batches, duplicate=%s", async duplicate => {
    const h = pagedMagnet();
    h.values.enable115CleanupFailedTasks = true;
    h.pages[0].tasks[0].status = -1;
    if (duplicate) Object.assign(h.pages[3].tasks[0], { info_hash: input.infoHash, status: 1 });
    const step = taskScan => h.verify.afterSubmit({ ...input, taskScan }, { singleStep: true });
    const first = await step();
    expect(first.code).toBe("WAIT_SCAN");
    expect(h.deleteOfflineTask).not.toHaveBeenCalled();
    const result = await step(first.taskScan);
    expect(h.reads).toEqual([1, 2, 3, 4, 1]);
    expect(result.code).toBe(duplicate ? "MULTIPLE_TASKS" : "TASK_FAILED");
    expect(h.deleteOfflineTask).toHaveBeenCalledTimes(duplicate ? 0 : 1);
});

it("keeps failed exact tasks when the provider omitted both total and page count", async () => {
    const h = setup();
    h.offline.listTasks = async () => ({ hasMore: false, items: [{ ...input, statusCode: -1 }] });
    expect(await h.verify.afterSubmit(input)).toMatchObject({ code: "TASK_SCAN_INCOMPLETE" });
    expect(h.deleteOfflineTask).not.toHaveBeenCalled();
});

it("refreshes identity again between the positive result and marking", async () => {
    const h = setup(), markDownloaded = vi.fn();
    Object.assign(h.values, { enable115Offline: true, enable115CleanupJunkFiles: false });
    h.offline.getAccountIdentity.mockResolvedValueOnce({ accountId: "7" }).mockResolvedValueOnce({ accountId: "8" });
    expect(await h.verify.afterSubmit(input, { markDownloaded })).toMatchObject({ status: "unverified", code: "ACCOUNT_CHANGED" });
    expect(h.offline.getAccountIdentity.mock.calls.map(([, options]) => options.force)).toEqual([true, true]);
    expect(markDownloaded).not.toHaveBeenCalled();
    expect(h.deleteFiles).not.toHaveBeenCalled();
});

it("locates an existing task on page five and writes back a direct verification", async () => {
    const h = setup();
    h.verify.state = { updateOfflineVerification: vi.fn() };
    h.offline.listTasks = vi.fn(async (_, { page }) => ({ hasMore: page < 5, items: [page === 5 ?
        { ...input, taskId: "older", statusCode: 2, directoryId: "33", parentId: "22" } : { infoHash: "other" }] }));
    const result = await h.verify.afterSubmit({ ...input, taskId: "older", attemptId: "history", existingTask: true });
    expect(h.offline.listTasks).toHaveBeenCalledTimes(5);
    expect(result.status).toBe("verified");
    expect(h.verify.state.updateOfflineVerification).toHaveBeenCalledWith(expect.objectContaining({ attemptId: "history", verification: result }));
});

it.each([true, false])("rechecks an old task using unique search and directory evidence, ED2K=%s", async ed2k => {
    const h = renameSetup();
    const file = { fileId: "123", folderId: "22", name: "ABC123.mp4", size: ed2kInput.ed2kSize };
    const items = [file];
    h.offline.listTasks = vi.fn(async () => ({ items: [] }));
    h.offline.searchFilePage = vi.fn(async () => ({ items, total: items.length, nextOffset: items.length, hasMore: false }));
    h.offline.listDirectory = vi.fn(async () => ({ directoryId: "22", items, total: items.length, nextOffset: items.length, hasMore: false }));
    const run = () => h.verify.afterSubmit({ ...(ed2k ? ed2kInput : input), taskId: "", existingTask: true }, { scope: new LifecycleScope("old") });
    expect((await run()).status).toBe("verified");
    expect(h.rename).toHaveBeenCalledOnce();
    items.push({ ...file, fileId: "999" });
    expect((await run()).code).toBe("VIDEO_AMBIGUOUS");
    expect(h.rename).toHaveBeenCalledOnce();
    expect(h.deleteFiles).not.toHaveBeenCalled();
});
