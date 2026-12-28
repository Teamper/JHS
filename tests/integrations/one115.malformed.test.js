import { expect, it, vi } from "vitest";
import { createOne115Adapter, normalize115SearchResults } from "../../src/integrations/one115/manifest.js";

const fileAccount = { state: true, data: [{ user_id: 1 }] };
const signing = { sign: "s", time: "t", uid: 1 };

it("refreshes a missing sign before verifying the account and dispatching once", async () => {
    const request = vi.fn().mockResolvedValueOnce({ data: {} }).mockResolvedValueOnce({ data: signing })
        .mockResolvedValueOnce({ data: fileAccount }).mockResolvedValueOnce({ data: { state: true } });
    await createOne115Adapter({ request }).submit("magnet:?xt=urn:btih:abc");
    expect(request.mock.calls.map(([options]) => options.method)).toEqual(["GET", "GET", "GET", "POST"]);
    expect(request.mock.calls[1][0].url).toContain("ac=space");
    expect(request.mock.calls[2][0].url).toContain("downpath");
});

it.each([
    [fileAccount, "OFFLINE_SIGN_FAILED"],
    [{ state: false, msg: "请重新登录" }, "AUTH_REQUIRED"],
])("checks the account after two missing signs without submitting (%s)", async (account, code) => {
    const request = vi.fn().mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ data: {} })
        .mockResolvedValueOnce({ data: account });
    await expect(createOne115Adapter({ request }).submit("magnet:?xt=urn:btih:abc")).rejects.toMatchObject({ code });
    expect(request.mock.calls.map(([options]) => options.method)).toEqual(["GET", "GET", "GET"]);
});

it("distinguishes access refusal from explicit sign-out before submission", async () => {
    const request = vi.fn().mockRejectedValueOnce({ code: "AUTH_REQUIRED", details: { status: 403 } })
        .mockResolvedValueOnce({ data: { state: false, error: "请先登录" } });
    const adapter = createOne115Adapter({ request });
    await expect(adapter.submit("magnet:?xt=urn:btih:abc")).rejects.toMatchObject({ code: "CONTENT_REJECTED" });
    await expect(adapter.submit("magnet:?xt=urn:btih:abc")).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    expect(request).toHaveBeenCalledTimes(2);
});

it("rejects malformed 115 search responses", () => {
    expect(() => normalize115SearchResults({ state: true })).toThrow(/搜索响应无效/);
});

it("normalizes duplicate and login-required offline responses", async () => {
    for (const [message, code] of [["该任务已存在", "TASK_EXISTS"], ["请先登录", "AUTH_REQUIRED"], ["sign expired", "OFFLINE_SIGN_FAILED"], ["链接已过期", "OPERATION_FAILED"]]) {
        const request = vi.fn()
            .mockResolvedValueOnce({ data: signing })
            .mockResolvedValueOnce({ data: fileAccount })
            .mockResolvedValueOnce({ data: { state: false, error_msg: message } });
        await expect(createOne115Adapter({ request }).submit("magnet:?xt=urn:btih:abc")).rejects.toMatchObject({ code });
        expect(request).toHaveBeenCalledTimes(3);
    }
});

it.each([{}, [], "ok", { task_id: "unconfirmed" }, { state: null }])("rejects an unconfirmed 115 offline response %j", async payload => {
    const request = vi.fn()
        .mockResolvedValueOnce({ data: signing })
        .mockResolvedValueOnce({ data: fileAccount })
        .mockResolvedValueOnce({ data: JSON.stringify(payload) });
    await expect(createOne115Adapter({ request }).submit("magnet:?xt=urn:btih:abc")).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    expect(request).toHaveBeenCalledTimes(3);
});

it("rejects a rename bound to another account", async () => {
    const request = vi.fn(async () => ({ data: { state: true, data: [{ file_id: "1", user_id: 2 }] } }));
    await expect(createOne115Adapter({ request }).renameFile("1", "ABC-123.mp4", { expectedAccountId: "1" })).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toMatchObject({ method: "GET", url: "https://webapi.115.com/offine/downpath" });
});

it.each([
    [{ state: false, error: "登录超时，请重新登录。", errno: 990001 }, "AUTH_REQUIRED"],
    [{ state: false, errno: 990001 }, "AUTH_REQUIRED"],
    [{ state: true, data: [{ file_id: "88" }] }, "INVALID_RESPONSE"],
])("rejects an unusable 115 file account response %j", async (payload, code) => {
    const adapter = createOne115Adapter({ request: async () => ({ data: payload }) });
    await expect(adapter.getAccountIdentity()).rejects.toMatchObject({ code });
});

it.each([
    ["the preview is stale", "different.mp4", 1, "CONTENT_REJECTED"],
    ["the account changes after file lookup", "ABC-123.mp4", 2, "AUTH_REQUIRED"],
])("blocks an unbound rename when %s", async (_reason, currentName, currentAccount, code) => {
    const request = vi.fn()
        .mockResolvedValueOnce({ data: { state: true, data: [{ user_id: 1 }] } })
        .mockResolvedValueOnce({ data: { state: true, data: [{ file_id: "1", file_name: currentName }] } })
        .mockResolvedValueOnce({ data: { state: true, data: [{ user_id: currentAccount }] } });
    const adapter = createOne115Adapter({ request });
    await expect(adapter.renameFile("1", "new.mp4", { expectedName: "ABC-123.mp4" })).rejects.toMatchObject({ code });
    expect(request.mock.calls.every(([options]) => options.method === "GET")).toBe(true);
});

it.each([
    ["the signing account", { ...signing, uid: 2 }, 1],
    ["the current file account", { sign: "s", time: "t" }, 2],
])("stops a bound offline submit when %s has changed", async (_reason, signature, accountId) => {
    const request = vi.fn()
        .mockResolvedValueOnce({ data: signature })
        .mockResolvedValueOnce({ data: { state: true, data: [{ user_id: accountId }] } });
    const onMutationDispatch = vi.fn();
    await expect(createOne115Adapter({ request }).submit("magnet:?xt=urn:btih:abc", { expectedAccountId: "1", onMutationDispatch }))
        .rejects.toMatchObject({ code: "SUBMISSION_ACCOUNT_CHANGED" });
    expect(request.mock.calls.map(([options]) => options.method)).toEqual(["GET", "GET"]);
    expect(onMutationDispatch).not.toHaveBeenCalled();
});

import cleanup from "../fixtures/integrations/one115/cleanup-responses.json";

it("rejects ambiguous cleanup replies and invalid targets", async () => {
    const request = vi.fn(async options => ({ data: options.capability === "account.status"
        ? { state: true, data: [{ user_id: "7" }] } : cleanup.failed }));
    const adapter = createOne115Adapter({ request });
    await expect(adapter.deleteFiles(["22"], "22")).rejects.toThrow();
    await expect(adapter.deleteOfflineTask("bad")).rejects.toThrow();
    await expect(adapter.deleteOfflineTask("a".repeat(40))).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    await expect(adapter.deleteOfflineTask("a".repeat(40), { expectedAccountId: "7", canCleanup: () => true })).rejects.toThrow("未确认清理结果");
});

it.each([[429, "RATE_LIMITED"], [503, "UNAVAILABLE"], [408, "TIMEOUT"]])("does not treat HTTP %i as sign-out", async (status, code) => {
    const adapter = createOne115Adapter({ request: vi.fn().mockRejectedValue({ code: "AUTH_REQUIRED", details: { status } }) });
    await expect(adapter.checkAccount()).rejects.toMatchObject({ code });
});

it.each([
    [{ error_msg: "该离线任务已存在" }, "TASK_EXISTS"],
    [{ errcode: "10008" }, "TASK_EXISTS"],
    [{ error_msg: "Offline task already exists" }, "TASK_EXISTS"],
    [{ error_msg: "duplicate task" }, "TASK_EXISTS"],
    [{ error_msg: "任务不存在" }, "OPERATION_FAILED"],
    [{ error_msg: "task does not exist" }, "OPERATION_FAILED"],
    [{ error_msg: "文件已存在" }, "OPERATION_FAILED"],
    [{ error_msg: "目录已存在" }, "OPERATION_FAILED"],
    [{ error_msg: "same file conflict" }, "OPERATION_FAILED"],
    [{ error_msg: "duplicate folder" }, "OPERATION_FAILED"],
    [{ error_msg: "folder does not exist" }, "NOT_FOUND"],
    [{ error_msg: "保存目录已失效" }, "NOT_FOUND"],
    [{ error_msg: "云盘空间不足" }, "QUOTA_EXCEEDED"],
    [{ error_msg: "请先完成安全验证" }, "CF_BLOCKED"],
    [{ errcode: "911", error_msg: "任务已存在" }, "CF_BLOCKED"],
    [{ code: "FOLDER_NOT_FOUND", error_msg: "任务已存在" }, "NOT_FOUND"],
    [{ errno: 990001, error_msg: "任务已存在" }, "AUTH_REQUIRED"],
    [{ code: 429, error_msg: "任务已存在" }, "RATE_LIMITED"],
    [{ error_msg: "操作太频繁" }, "RATE_LIMITED"],
])("classifies the 115 business reply %j before considering duplicate text", async (failure, code) => {
    const request = vi.fn().mockResolvedValueOnce({ data: signing }).mockResolvedValueOnce({ data: fileAccount })
        .mockResolvedValueOnce({ data: { state: false, ...failure } });
    await expect(createOne115Adapter({ request }).submit("magnet:test")).rejects.toMatchObject({
        code, ...(code !== "TASK_EXISTS" && { details: { submissionOutcome: "rejected" } }),
    });
});
