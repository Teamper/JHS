import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { classify115OfflineError, createOne115Adapter, normalize115SearchResults } from "../../src/integrations/one115/manifest.js";
import { OfflineService } from "../../src/services/offline-service.js";
import { OneOneFiveMatchService } from "../../src/services/one-one-five-match-service.js";

const fixture = JSON.parse(readFileSync(join(import.meta.dirname, "../fixtures/integrations/one115/search.json"), "utf8"));
const downloadPaths = JSON.parse(readFileSync(join(import.meta.dirname, "../fixtures/integrations/one115/download-paths.json"), "utf8"));
const fileLookup = JSON.parse(readFileSync(join(import.meta.dirname, "../fixtures/integrations/one115/file-lookup.json"), "utf8"));
const offlineSign = JSON.parse(readFileSync(join(import.meta.dirname, "../fixtures/integrations/one115/offline-sign.json"), "utf8"));
const emptyNextPage = JSON.parse(readFileSync(join(import.meta.dirname, "../fixtures/integrations/one115/search-empty-next-page.json"), "utf8"));
it("preserves numeric root directory identities for subtitle destinations", () => {
    expect(normalize115SearchResults({ data: [{ fid: "1", pid: 0, n: "ABC-123.mp4" }] })[0].folderId).toBe("0");
    expect(normalize115SearchResults({ data: [{ fid: "1", cid: 0, n: "ABC-123.mp4" }] })[0].folderId).toBe("0");
});

it("bypasses a cached identity before posting a task to an account-bound folder", async () => {
    const request = vi.fn()
        .mockResolvedValueOnce({ data: downloadPaths })
        .mockResolvedValueOnce({ data: offlineSign })
        .mockResolvedValueOnce({ data: { state: true, data: [{ user_id: "13", file_id: "88" }] } });
    const adapter = createOne115Adapter({ request });
    await adapter.getAccountIdentity();
    await expect(adapter.submit("magnet:?xt=urn:btih:abc", { expectedAccountId: "12", folderId: "89" }))
        .rejects.toMatchObject({ code: "SUBMISSION_ACCOUNT_CHANGED" });
    expect(request.mock.calls.some(([{ method }]) => method === "POST")).toBe(false);
});

it("normalizes 115 file search contracts", async () => {
    expect(normalize115SearchResults(fixture)).toEqual([{
        folderId: "", fileId: "1", videoId: "pick-1", name: "FC2-123.mp4", size: 1073741824, createTime: "2026-08-24", isVideo: true,
    }]);
    const request = vi.fn(async options => ({ data: fixture, finalUrl: options.url })), adapter = createOne115Adapter({ request });
    await expect(adapter.searchFiles("123", { scope: "scope", ttlMs: 60000 })).resolves.toHaveLength(1);
    expect(request.mock.calls[0][0]).toMatchObject({ providerId: "one115", urlPolicy: { trustClass: "builtin-public", hosts: ["115.com"] } });
    expect(request.mock.calls[0][0].url).toContain("search_value=123");
    expect(adapter.getPlayUrl({ videoId: "pick-1" })).toBe("https://115.com/?ct=play&pickcode=pick-1");
});

it("normalizes 115 account, offline and rename operations", async () => {
    const request = vi.fn(async ({ url }) => {
        const endpoint = new URL(url);
        const action = endpoint.searchParams.get("ac");
        if (action === "space") return { data: offlineSign };
        if (action === "add_task_url") return { data: JSON.stringify({ state: true, task_id: "task" }) };
        if (endpoint.pathname === "/offine/downpath") return { data: downloadPaths };
        if (endpoint.pathname === "/files/file") return { data: fileLookup };
        if (endpoint.pathname === "/files/edit") return { data: { state: true } };
        throw new Error(`Unexpected request: ${url}`);
    });
    const adapter = createOne115Adapter({ request });
    await expect(adapter.checkAccount()).resolves.toEqual({ authenticated: true });
    expect(request.mock.calls.at(-1)[0]).toMatchObject({ headers: { "Cache-Control": "no-cache" }, retryCount: 0 });
    await expect(adapter.submit("magnet:?xt=urn:btih:abc", { folderId: "001234567890123456789" })).resolves.toEqual({ success: true, accountId: "12", taskId: "task" });
    await expect(adapter.renameFile("1", "FC2-123.mkv", { expectedName: "FC2-123.mp4" })).resolves.toEqual({ success: true, accountId: "12" });
    const [submission] = request.mock.calls.find(([{ url }]) => url.includes("ac=add_task_url"));
    expect(submission).toMatchObject({ method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    expect(Object.fromEntries(new URLSearchParams(submission.body))).toMatchObject({
        uid: "12", sign: offlineSign.sign, time: "42", wp_path_id: "001234567890123456789",
    });
    expect(request.mock.calls[1][0].url).toContain("ac=space");
    expect(request.mock.calls[2][0].url).toContain("ac=add_task_url");
    expect(request.mock.calls.slice(3).map(([{ url }]) => new URL(url).pathname)).toEqual([
        "/files/file", "/offine/downpath", "/files/edit",
    ]);
    expect(request.mock.calls[5][0].body).toContain("file_name=FC2-123.mkv");
    await expect(adapter.renameFile("1", "FC2-123.mkv", {
        expectedAccountId: "12", expectedName: "FC2-123.mp4", canRename: () => false,
    })).rejects.toMatchObject({ code: "ABORTED" });
    expect(request.mock.calls.filter(([{ url }]) => url.endsWith("/files/edit"))).toHaveLength(1);
});

it("only accepts the requested 115 file when resolving the default ED2K directory", async () => {
    const request = vi.fn(async () => ({ data: { state: true, data: [{ file_id: "101", parent_id: "22" }] } }));
    const adapter = createOne115Adapter({ request });
    expect(await adapter.getTaskFileParent("101")).toBe("22");
    expect(await adapter.getTaskFileParent("102")).toBeNull();
});

it("classifies normalized 115 offline failures", () => {
    expect(classify115OfflineError("请先登录")).toBe("AUTH_REQUIRED");
    expect(classify115OfflineError("任务已存在")).toBe("TASK_EXISTS");
    expect(classify115OfflineError("任务创建失败")).toBe("OPERATION_FAILED");
});

it("exposes pagination metadata using all raw entries and confirms the account identity", async () => {
    const request = vi.fn().mockResolvedValueOnce({ data: downloadPaths }).mockResolvedValueOnce({ data: { count: 3, data: [{ n: "ABC-123.mp4", fid: "1" }, { n: "notes.txt", fid: "2" }] } });
    const adapter = createOne115Adapter({ request });
    await expect(adapter.getAccountIdentity()).resolves.toEqual({ accountId: "12" });
    await expect(adapter.searchFilePage("ABC-123", { limit: 2 })).resolves.toMatchObject({ nextOffset: 2, hasMore: true, total: 3, scanned: 2, items: [{ name: "ABC-123.mp4" }] });
    expect(new URL(request.mock.calls[1][0].url).searchParams.get("type")).toBe("4");
});

it("keeps earlier 115 matches when an inflated search count leads to an empty page", async () => {
    const request = vi.fn(async ({ url }) => ({ data: emptyNextPage[new URL(url).searchParams.get("offset") === "0" ? 0 : 1] }));
    const adapter = createOne115Adapter({ request });
    const match = new OneOneFiveMatchService(new OfflineService({ getAdapter: () => adapter }));

    const result = await match.matchMovie({ carNum: "START-657" });
    expect(result).toMatchObject({ complete: false, continuation: null });
    expect(result.matches.map(file => file.name)).toEqual(["START-657-C.mp4", "START-657-CD2.mkv"]);
    expect(request.mock.calls.map(([{ url }]) => new URL(url).searchParams.get("offset"))).toEqual(["0", "2"]);
    expect(match.cache.size).toBe(0);
});

it("searches 115 directly when the account endpoint cannot verify its cache", async () => {
    const request = vi.fn(async ({ url }) => {
        const endpoint = new URL(url);
        if (endpoint.pathname === "/offine/downpath") return { data: { state: true, data: [{ file_id: "88" }] } };
        if (endpoint.pathname === "/files/search") return { data: fixture };
        throw new Error(`Unexpected request: ${url}`);
    });
    const adapter = createOne115Adapter({ request });
    const offline = new OfflineService({ getAdapter: () => adapter });
    const match = new OneOneFiveMatchService(offline);

    const first = await match.matchMovie({ carNum: "FC2-123" });
    expect(first).toMatchObject({ complete: true, matches: [{ name: "FC2-123.mp4" }] });
    expect(first.matches[0]).not.toHaveProperty("accountId");
    expect(request.mock.calls.map(([{ url }]) => new URL(url).pathname)).toEqual(["/files/search"]);
    await expect(match.matchMovie({ carNum: "FC2-123" })).resolves.toEqual(first);
    expect(request.mock.calls.map(([{ url }]) => new URL(url).pathname)).toEqual([
        "/files/search", "/offine/downpath", "/files/search",
    ]);
});

it("checks the files and their account on first cache reuse, then checks the account alone", async () => {
    const request = vi.fn()
        .mockResolvedValueOnce({ data: fixture })
        .mockResolvedValueOnce({ data: downloadPaths })
        .mockResolvedValueOnce({ data: fileLookup })
        .mockResolvedValue({ data: downloadPaths });
    const adapter = createOne115Adapter({ request });
    const offline = new OfflineService({ getAdapter: () => adapter });
    const match = new OneOneFiveMatchService(offline);

    await match.matchMovie({ carNum: "FC2-123" });
    await expect(match.matchMovie({ carNum: "FC2-123" })).resolves.toMatchObject({ matches: [{ fileId: "1", accountId: "12" }] });
    await expect(match.matchMovie({ carNum: "FC2-123" })).resolves.toMatchObject({ matches: [{ fileId: "1", accountId: "12" }] });
    expect(request.mock.calls.map(([{ url }]) => new URL(url).pathname)).toEqual([
        "/files/search", "/offine/downpath", "/files/file", "/offine/downpath",
    ]);
});

import cleanup from "../fixtures/integrations/one115/cleanup-responses.json";

it("uses indexed form fields and deletes only the failed record", async () => {
    const request = vi.fn(async options => ({ data: options.capability === "account.status"
        ? { state: true, data: [{ user_id: "7" }] } : cleanup.ok }));
    const adapter = createOne115Adapter({ request });
    const hash = "a".repeat(40);
    const guard = { expectedAccountId: "7", canCleanup: () => true };
    await adapter.deleteOfflineTask(hash, guard);
    await adapter.deleteFiles(["11", "12"], "22", guard);
    const [task, files] = request.mock.calls.map(([o]) => o).filter(o => o.method === "POST");
    expect(task).toMatchObject({ url: "https://115.com/web/lixian/?ct=lixian&ac=task_del", method: "POST", retryCount: 0 });
    expect(Object.fromEntries(task.body)).toEqual({ "hash[0]": hash });
    expect(files.url).toBe("https://webapi.115.com/rb/delete");
    expect(Object.fromEntries(files.body)).toEqual({ "fid[0]": "11", "fid[1]": "12", pid: "22", ignore_warn: "1" });
});

it("uses the occupied slots for identity probes and checks live settings again after each probe", async () => {
    let enabled = true;
    const release = [];
    const request = vi.fn(options => {
        if (options.capability !== "account.status") throw new Error("unexpected deletion");
        return new Promise(resolve => release.push(() => resolve({ data: { state: true, data: [{ user_id: "7" }] } })));
    });
    const adapter = createOne115Adapter({ request });
    const jobs = Array.from({ length: 4 }, (_, i) => adapter.deleteFiles([String(i + 1)], "22", {
        expectedAccountId: "7", canCleanup: () => enabled,
    }));
    await vi.waitFor(() => expect(release).toHaveLength(4));
    enabled = false;
    release.forEach(done => done());
    const outcomes = await Promise.allSettled(jobs);
    expect(outcomes.every(job => job.status === "rejected" && job.reason.code === "CONTENT_REJECTED")).toBe(true);
    expect(request).toHaveBeenCalledTimes(4);
});

const parents = JSON.parse(readFileSync(join(import.meta.dirname, "../fixtures/integrations/one115/ed2k-parent.json"), "utf8"));
it.each(["compact", "indexed"])("uses %s file details for both parent lookup and rename checks", async format => {
    const adapter = createOne115Adapter({ request: async ({ url }) => ({
        data: url.includes("downpath") ? parents.paths : parents[format],
    }) });
    expect(await adapter.getTaskFileParent("101")).toBe("22");
    expect(await adapter.getTaskFileParent("102")).toBeNull();
    await expect(adapter.confirmFileAccount([{ fileId: "101", name: "video.mp4" }], { expectedAccountId: "7" }))
        .resolves.toEqual({ accountId: "7" });
});

it("uses only current-account download paths when ED2K file details omit the parent", async () => {
    const adapter = createOne115Adapter({ request: async ({ url }) => ({
        data: url.includes("downpath") ? parents.paths : parents.missing,
    }) });
    expect(await adapter.getTaskFileParent("101")).toBeNull();
    expect(await adapter.getAccountIdentity({ includeDownloadFolders: true })).toEqual({ accountId: "7", downloadFolders: ["98", "22"] });
});

it.each(["eventual", "stale", "wrong id", "switched", "cancelled"])("never repeats the edit on %s readback", async scenario => {
    let reads = 0, edits = 0;
    const delay = vi.fn(async () => {});
    const adapter = createOne115Adapter({ request: async ({ url, method, retryCount }) => {
        if (method === "POST") {
            expect(retryCount).toBe(0);
            edits++;
            return { data: { state: true } };
        }
        if (url.includes("downpath")) return { data: scenario === "switched" && edits ? { state: true, data: [{ user_id: "13" }] } : downloadPaths };
        reads++;
        if (scenario === "cancelled") throw new DOMException("stop", "AbortError");
        if (scenario === "eventual" && reads === 1) throw new Error("network");
        if (scenario === "eventual" && reads === 2) return { data: { state: true, data: [] } };
        return { data: { state: true, data: [{ fid: scenario === "wrong id" ? "2" : "1", n: reads === 4 && scenario === "eventual" ? "new.mp4" : "old.mp4" }] } };
    } });
    const result = adapter.renameFile("1", "new.mp4", { expectedAccountId: "12", verifyAfterRename: true, delay });
    if (scenario === "eventual") await expect(result).resolves.toMatchObject({ success: true });
    else if (scenario === "cancelled") await expect(result).rejects.toMatchObject({ name: "AbortError" });
    else await expect(result).rejects.toMatchObject({ code: scenario === "switched" ? "AUTH_REQUIRED" : "INVALID_RESPONSE" });
    expect(edits).toBe(1);
    expect(delay.mock.calls.flat()).toEqual(["eventual", "stale"].includes(scenario) ? [300, 800, 1600] : []);
});

it("coalesces identity and folders, expires at 15s, and refreshes on probe, force and auth failure", async () => {
    vi.useFakeTimers();
    try {
        const request = vi.fn().mockResolvedValue({ data: downloadPaths });
        const adapter = createOne115Adapter({ request });
        const get = () => adapter.getAccountIdentity();
        expect(await Promise.all([get(), adapter.getAccountIdentity({ includeDownloadFolders: true })]))
            .toEqual([{ accountId: "12" }, { accountId: "12", downloadFolders: ["88"] }]);
        await vi.advanceTimersByTimeAsync(14999);
        await get();
        expect(request).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(1);
        await get();
        await adapter.getAccountIdentity({ force: true });
        await adapter.checkAccount();
        await get();
        expect(request).toHaveBeenCalledTimes(4);
        request.mockRejectedValueOnce({ code: "AUTH_REQUIRED" });
        await expect(adapter.listTasks()).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
        await get();
        request.mockResolvedValueOnce({ data: { state: false, errno: 990001 } });
        expect(await adapter.checkAccount()).toEqual({ authenticated: false });
        await get();
        expect(request).toHaveBeenCalledTimes(8);
        for (const [options] of request.mock.calls) expect(options.headers.Referer).toBe("https://115.com/");
    } finally { vi.useRealTimers(); }
});

it("reserves four foreground slots and stops dispatching queued searches until foreground work drains", async () => {
    const requests = [];
    const adapter = createOne115Adapter({ request: ({ url }) => new Promise(resolve => {
        requests.push({ name: new URL(url).searchParams.get("search_value"), finish: () => resolve({ data: { data: [] } }) });
    }) });
    const run = (name, force = false, scope) => adapter.searchFiles(name, { force, scope });
    const pending = [run("a"), run("b"), run("c")];
    const controller = new AbortController();
    const cancelled = run("cancel", false, controller);
    pending.push(...[1, 2, 3, 4, 5].map(id => run(String(id), true)));
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    expect(requests.map(r => r.name)).toEqual(["a", "b", "1", "2", "3", "4"]);
    requests[0].finish();
    requests[2].finish();
    await vi.waitFor(() => expect(requests[6]?.name).toBe("5"));
    requests.slice(1).forEach(r => r.finish());
    await vi.waitFor(() => expect(requests[7]?.name).toBe("c"));
    requests[7].finish();
    await Promise.all(pending);
});

it("adds Referer to upload initialization but leaves anonymous OSS headers untouched", async () => {
    const request = vi.fn(async ({ url }) => {
        if (url.includes("downpath")) return { data: downloadPaths };
        if (url.includes("uplb.")) return { data: { host: "https://bucket.oss-cn-shenzhen.aliyuncs.com/", object: "path",
            policy: "policy", accessid: "access", callback: "callback", signature: "signature" } };
        return { data: { state: true, fid: "123" } };
    });
    const adapter = createOne115Adapter({ request });
    await adapter.uploadSubtitle({ accountId: "12", folderId: "88", filename: "ABC-123.srt", bytes: new Uint8Array([65]).buffer });
    expect(request.mock.calls[1][0].headers.Referer).toBe("https://115.com/");
    expect(request.mock.lastCall[0].requestOptions.anonymous).toBe(true);
    expect(request.mock.lastCall[0].headers).not.toHaveProperty("Referer");
});
