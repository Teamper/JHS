import { expect, it, vi } from "vitest";
import { createOne115Adapter, normalize115SearchResults } from "../../src/integrations/one115/manifest.js";

const fileAccount = { state: true, data: [{ user_id: 1 }] };
const signing = { sign: "s", time: "t", uid: 1 };

it("rejects malformed 115 search responses", () => {
    expect(() => normalize115SearchResults({ state: true })).toThrow(/搜索响应无效/);
});

it("normalizes duplicate and login-required offline responses", async () => {
    for (const [message, code] of [["该任务已存在", "TASK_EXISTS"], ["请先登录", "AUTH_REQUIRED"]]) {
        const request = vi.fn()
            .mockResolvedValueOnce({ data: signing })
            .mockResolvedValueOnce({ data: fileAccount })
            .mockResolvedValueOnce({ data: { state: false, error_msg: message } });
        await expect(createOne115Adapter({ request }).submit("magnet:?xt=urn:btih:abc")).rejects.toMatchObject({ code });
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
    const request = vi.fn(async () => ({ data: cleanup.failed }));
    const adapter = createOne115Adapter({ request });
    await expect(adapter.deleteFiles(["22"], "22")).rejects.toThrow();
    await expect(adapter.deleteOfflineTask("bad")).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    await expect(adapter.deleteOfflineTask("a".repeat(40))).rejects.toThrow();
});
