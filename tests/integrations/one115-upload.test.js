import { expect, it, vi } from "vitest";
import { HttpService } from "../../src/services/http-service.js";
import { ExternalUrlPolicy } from "../../src/services/external-url-policy.js";
import { assert115UploadTarget, list115Directory, upload115SmallFile, upload115Subtitle } from "../../src/integrations/one115/file-transfers.js";

const target = "https://bucket.oss-cn-shenzhen.aliyuncs.com/";
const init = { host: target, object: "files/fixed-object", policy: "temporary-policy", accessid: "temporary-access", signature: "temporary-signature", callback: "temporary-callback" };
const file = { accountId: "1", folderId: "10", filename: "ABC-123.zh.srt", bytes: new TextEncoder().encode("fixture").buffer };

it("preserves backup bytes and signed fields through the multipart transport", async () => {
    const bytes = new Uint8Array(Math.round(6.74 * 1024 * 1024)).fill(0xa5);
    const request = vi.fn().mockResolvedValueOnce({ data: init }).mockResolvedValueOnce({ data: '{"state":true,"fid":"55"}' });
    const backup = { ...file, purpose: "backup", filename: "backup.json", bytes: bytes.buffer };
    await expect(upload115SmallFile({ request }, async () => ({ accountId: "1" }), backup)).resolves.toMatchObject({ fileId: "55" });
    const upload = request.mock.lastCall[0];
    expect(upload).toMatchObject({ timeout: 120000, retryCount: 0, requestOptions: { anonymous: true, redirect: "error" } });
    const form = await new Response(upload.body, { headers: upload.headers }).formData();
    expect([...form.keys()]).toEqual(["key", "policy", "OSSAccessKeyId", "callback", "signature", "file"]);
    expect([...form.values()].slice(0, 5)).toEqual([init.object, init.policy, init.accessid, init.callback, init.signature]);
    const part = form.get("file");
    expect(part.name).toBe(backup.filename);
    expect(Buffer.from(await part.arrayBuffer()).equals(Buffer.from(bytes.buffer))).toBe(true);
});

it("keeps only recognized OSS error identifiers from a forbidden response", async () => {
    const xml = "<Error><Code>AccessDenied</Code><EC>0003-00000205</EC><Message>Access denied by bucket policy.</Message><RequestId>private-signature</RequestId></Error>";
    const request = vi.fn().mockResolvedValueOnce({ status: 200, data: init }).mockResolvedValueOnce({ status: 403, responseText: xml });
    const recordError = vi.fn();
    const http = new HttpService({ request }, new ExternalUrlPolicy(), { diagnostics: { recordError } });
    await expect(upload115SmallFile(http, async () => ({ accountId: "1" }), { ...file, purpose: "backup", filename: "backup.json" }))
        .rejects.toMatchObject({ message: "HTTP 403 · AccessDenied 0003-00000205", details: { status: 403 } });
    expect(request).toHaveBeenCalledTimes(2);
    expect(recordError).toHaveBeenCalledOnce();
    expect(JSON.stringify(recordError.mock.calls)).not.toContain("private-signature");
});

it("uses 115 initialization then the exact returned OSS target with one-use signatures", async () => {
    const request = vi.fn().mockResolvedValueOnce({ data: init }).mockResolvedValueOnce({ data: { state: true, data: { file_id: "55" } }, finalUrl: target });
    const identity = vi.fn(async () => ({ accountId: "1" })), dispatch = vi.fn();
    expect(await upload115Subtitle({ request }, identity, file, { onMutationDispatch: dispatch })).toEqual({ success: true, fileId: "55" });
    expect(identity).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0]).toMatchObject({ method: "POST", retryCount: 0, url: "https://uplb.115.com/3.0/sampleinitupload.php" });
    expect(new URLSearchParams(request.mock.calls[0][0].body).get("target")).toBe("U_1_10");
    const upload = request.mock.calls[1][0];
    expect(upload).toMatchObject({ url: target, retryCount: 0, onDispatch: dispatch, requestOptions: { anonymous: true, redirect: "error" }, urlPolicy: { expectedUrl: target } });
    const form = await new Response(upload.body, { headers: upload.headers }).formData();
    expect(form.get("key")).toBe(init.object);
    expect(form.get("file").name).toBe(file.filename);
});

it.each(["http://bucket.oss-cn-shenzhen.aliyuncs.com/", "https://evil.example/", "https://bucket.oss-cn-shenzhen.aliyuncs.com/path", "https://user:pass@bucket.oss-cn-shenzhen.aliyuncs.com/", "https://bucket.oss-cn-shenzhen.aliyuncs.com/?token=x", "https://aliyuncs.com/"])("rejects untrusted upload targets %s", value => expect(() => assert115UploadTarget(value)).toThrow());

it("does not send signatures to an invalid target or after an account change", async () => {
    const request = vi.fn(async () => ({ data: { ...init, host: "https://evil.example" } }));
    await expect(upload115Subtitle({ request }, async () => ({ accountId: "1" }), file)).rejects.toThrow("上传目标");
    expect(request).toHaveBeenCalledOnce();
    request.mockClear().mockResolvedValue({ data: init });
    const identity = vi.fn().mockResolvedValueOnce({ accountId: "1" }).mockResolvedValueOnce({ accountId: "2" });
    await expect(upload115Subtitle({ request }, identity, file)).rejects.toThrow("账号已切换");
    expect(request).toHaveBeenCalledOnce();
});

it("reads unfiltered directory files including subtitles, folder entries and hashes", async () => {
    const request = vi.fn(async () => ({ data: { state: true, count: 2, data: [{ n: "ABC-123.srt", fid: "55", s: 120, sha: "ABCD" }, { n: "folder", cid: "99" }] } }));
    expect(await list115Directory({ request }, "10")).toMatchObject({ hasMore: false, items: [{ fileId: "55", sha1: "abcd", isFolder: false }, { isFolder: true }] });
    expect(new URL(request.mock.calls[0][0].url).searchParams.has("type")).toBe(false);
});

it.each([null, "", 0, -1, 1.5])("rejects inconsistent directory count %j", async count => {
    const request = async () => ({ data: { state: true, count, data: [{ fid: "55", n: "example.srt" }] } });
    await expect(list115Directory({ request }, "10")).rejects.toThrow("分页信息无效");
});

it("distinguishes a child directory ID from its parent and flags conflicting evidence", async () => {
    const request = async () => ({ data: { state: true, count: 2, data: [
        { pid: "55", cid: "98", n: "JHS" }, { pid: "56", cid: "55", fid: "1", n: "a.json", s: 1 },
    ] } });
    const page = await list115Directory({ request }, "55", { verify: true });
    expect(page.items).toMatchObject([
        { folderId: "55", directoryId: "98", isFolder: true, conflictingParent: false },
        { conflictingParent: true },
    ]);
});

it.each([
    ["subtitle", ["srt", "ass", "ssa", "vtt"], 5],
    ["backup", ["json"], 10],
    ["movie-nfo", ["nfo"], 2],
    ["movie-poster", ["jpg", "jpeg", "png", "webp"], 10],
    ["movie-fanart", ["jpg", "jpeg", "png", "webp"], 10],
])("enforces %s limits before initialization and uploads allowed extensions", async (purpose, extensions, mib) => {
    const request = vi.fn(), identity = vi.fn(async () => ({ accountId: "1" }));
    const upload = (filename, bytes = file.bytes) => upload115SmallFile({ request }, identity, { ...file, purpose, filename, bytes });
    await expect(upload("a." + (purpose === "backup" ? "jpg" : "json"))).rejects.toThrow("无效");
    await expect(upload("a." + extensions[0], new ArrayBuffer(mib * 1024 * 1024 + 1))).rejects.toThrow("无效");
    await expect(upload("../a." + extensions[0])).rejects.toThrow("无效");
    expect(identity).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    for (const ext of extensions) {
        request.mockResolvedValueOnce({ data: init }).mockResolvedValueOnce({ data: { state: true, fid: "55" }, finalUrl: target });
        expect(await upload("a." + ext)).toEqual({ success: true, fileId: "55" });
        expect(request.mock.lastCall[0]).toMatchObject({ url: target, retryCount: 0, requestOptions: { anonymous: true, redirect: "error" } });
    }
    expect(identity).toHaveBeenCalledTimes(extensions.length * 2);
});

it.each(["a/b.json", "a\\b.json", "a\x00b.json", "a..b.json", ".a.json", " a.json", "a.json ", "a.json.", "a".repeat(201) + ".json", "json"])("rejects unsafe backup name %j", async filename => {
    await expect(upload115SmallFile({}, vi.fn(), { ...file, purpose: "backup", filename })).rejects.toThrow("无效");
});

it.each([["subtitle", "a.srt"], ["backup", "a.json"], ["movie-nfo", "a.nfo"], ["movie-poster", "a.jpg"], ["movie-fanart", "a.png"]])("serializes %s with only signed fields and final file", async (purpose, filename) => {
    const request = vi.fn().mockResolvedValueOnce({ data: init }).mockResolvedValueOnce({ data: { state: true } });
    await upload115SmallFile({ request }, async () => ({ accountId: "1" }), { ...file, purpose, filename });
    const { body, headers } = request.mock.lastCall[0];
    expect(body).toBeInstanceOf(ArrayBuffer);
    const form = await new Response(body, { headers }).formData();
    expect([...form.keys()]).toEqual(["key", "policy", "OSSAccessKeyId", "callback", "signature", "file"]);
    expect(await form.get("file").text()).toBe("fixture");
});

it("only sorts newest when requested", async () => {
    const request = vi.fn(async () => ({ data: { state: true, count: 0, data: [] } }));
    await list115Directory({ request }, "10");
    await list115Directory({ request }, "10", { order: "newest" });
    const [normal, newest] = request.mock.calls.map(([{ url }]) => Object.fromEntries(new URL(url).searchParams));
    expect(normal).not.toHaveProperty("o");
    expect(normal).not.toHaveProperty("asc");
    expect(newest).toMatchObject({ o: "user_ptime", asc: "0" });
});
