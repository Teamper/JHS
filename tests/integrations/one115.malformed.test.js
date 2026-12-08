import { expect, it, vi } from "vitest";
import { createOne115Adapter, normalize115SearchResults } from "../../src/integrations/one115/manifest.js";

it("rejects malformed 115 search responses", () => {
    expect(() => normalize115SearchResults({ state: true })).toThrow(/搜索响应无效/);
});

it("normalizes duplicate and login-required offline responses", async () => {
    for (const [message, code] of [["该任务已存在", "TASK_EXISTS"], ["请先登录", "AUTH_REQUIRED"]]) {
        const request = vi.fn()
            .mockResolvedValueOnce({ data: { sign: "s", time: "t", uid: 1 } })
            .mockResolvedValueOnce({ data: { state: false, error_msg: message } });
        await expect(createOne115Adapter({ request }).submit("magnet:?xt=urn:btih:abc")).rejects.toMatchObject({ code });
    }
});

it.each([{}, [], "ok", { task_id: "unconfirmed" }, { state: null }])("rejects an unconfirmed 115 offline response %j", async payload => {
    const request = vi.fn()
        .mockResolvedValueOnce({ data: { sign: "s", time: "t", uid: 1 } })
        .mockResolvedValueOnce({ data: JSON.stringify(payload) });
    await expect(createOne115Adapter({ request }).submit("magnet:?xt=urn:btih:abc")).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    expect(request).toHaveBeenCalledTimes(2);
});

it("rejects an unconfirmed identity and a rename bound to another account", async () => {
    const missing = createOne115Adapter({ request: async () => ({ data: { sign: "fixture" } }) });
    await expect(missing.getAccountIdentity()).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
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
    await expect(adapter.getAccountIdentity({ purpose: "file" })).rejects.toMatchObject({ code });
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

it("stops a bound offline submit if 115's final signing response belongs to another account", async () => {
    const request = vi.fn(async () => ({ data: { sign: "fixture", uid: 2 } }));
    const onMutationDispatch = vi.fn();
    await expect(createOne115Adapter({ request }).submit("magnet:?xt=urn:btih:abc", { expectedAccountId: "1", onMutationDispatch }))
        .rejects.toMatchObject({ code: "SUBMISSION_ACCOUNT_CHANGED" });
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0].method).toBe("GET");
    expect(onMutationDispatch).not.toHaveBeenCalled();
});
