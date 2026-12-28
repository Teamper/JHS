// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import jquery from "jquery";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { SubtitleWorkspaceController } from "../src/features/detail/subtitle-workspace-controller.js";
import { SubtitleUploadController } from "../src/features/detail/subtitle-upload-controller.js";

afterEach(() => document.body.replaceChildren());
const record = { providerId: "xunlei", name: "ABC-123 <img src=x onerror=alert(1)>", extension: "srt", language: "zh", url: "https://subtitle.example/test.srt" };
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function harness() {
    let nextId = 0;
    const dialogs = new Map(), scope = new LifecycleScope("feature"), trigger = document.createElement("button");
    document.body.append(trigger); trigger.focus();
    const dialog = {
        open: vi.fn(options => {
            const id = ++nextId, root = document.createElement("section");
            root.append(options.content[0]); document.body.append(root);
            dialogs.set(id, { root, options }); options.success?.(root, id); return id;
        }),
        close: vi.fn(id => { const item = dialogs.get(id); if (!item) return; dialogs.delete(id); item.root.remove(); item.options.end?.(); }),
    };
    const ui = { jquery, getResponsiveArea: x => x, setupEscClose: vi.fn() };
    const subtitle = {
        searchAll: vi.fn(async (_movie, options) => options.onSource({ providerId: "xunlei", status: "success", records: [record] })),
        fetchAsset: vi.fn(async () => ({ bytes: new ArrayBuffer(4), text: "字幕 <b>literal</b>", extension: "srt", size: 4 })),
    };
    return { scope, trigger, dialog, dialogs, ui, subtitle };
}

it("retains result nodes and focus as sources settle and renders all provider text literally", async () => {
    const h = harness(); let deliver;
    h.subtitle.searchAll.mockImplementation(async (_movie, options) => { deliver = options.onSource; options.onSource({ providerId: "xunlei", status: "success", records: [record] }); });
    const controller = new SubtitleWorkspaceController({ ...h, document });
    const session = controller.open({ carNum: "ABC-123", trigger: h.trigger });
    expect(controller.open({ carNum: "ABC-123", trigger: h.trigger })).toBe(session);
    expect(h.dialog.open).toHaveBeenCalledOnce();
    await flush();
    const row = session.root.querySelector("article"), preview = [...row.querySelectorAll("button")].find(x => x.textContent === "预览");
    expect(row.querySelector("img")).toBeNull();
    preview.focus();
    deliver({ providerId: "subtitlecat", status: "success", records: [{ ...record, providerId: "subtitlecat", url: "https://subtitlecat.com/test.srt" }] });
    expect(session.root.querySelector("article")).toBe(row);
    expect(document.activeElement).toBe(preview);
    preview.click(); await flush();
    expect(session.root.querySelector("pre").textContent).toBe("字幕 <b>literal</b>");
    expect(session.root.querySelector("pre b")).toBeNull();
    session.close();
    expect(h.dialogs.size).toBe(0); expect(document.activeElement).toBe(h.trigger);
    expect(document.querySelector(".jhs-subtitles")).toBeNull();
    h.scope.dispose();
});

it("cancels late preview consumers on owner removal and feature disposal", async () => {
    const h = harness(); let complete;
    h.subtitle.fetchAsset.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    const controller = new SubtitleWorkspaceController({ ...h, document });
    const owner = document.createElement("div"); document.body.append(owner);
    const session = controller.open({ carNum: "ABC-123", owner });
    await flush(); session.root.querySelector("article button").click(); await flush();
    const consumerScope = h.subtitle.fetchAsset.mock.calls[0][2].scope;
    owner.remove(); await flush();
    expect(consumerScope.disposed).toBe(true);
    complete({ text: "late", extension: "srt" }); await flush();
    expect(h.dialogs.size).toBe(0);
    expect(session.root.querySelector("pre").textContent).toBe("");
    h.scope.dispose();
    expect(h.scope.snapshot().listeners).toBe(0);
});

it("exposes recovery without downloading the source again", async () => {
    const h = harness();
    const uploads = {
        currentAccount: vi.fn(async () => ({ accountId: "1" })),
        records: vi.fn(async () => [{ key: "pending", state: "pending", folderId: "10", filename: "ABC-123.zh.srt" }]),
        reconcile: vi.fn(async record => ({ ...record, state: "success", message: "已核实上传完成" })),
    };
    const uploader = new SubtitleUploadController({ ...h, document, uploads });
    await uploader.openRecords({ movie: { carNum: "ABC-123" }, scope: h.scope, trigger: h.trigger });
    await flush();
    expect(document.body.textContent).toContain("已核实上传完成");
    expect(h.subtitle.fetchAsset).not.toHaveBeenCalled();
    expect(uploads.records).toHaveBeenCalledWith({ accountId: "1", carNum: "ABC-123" });
    h.scope.dispose();
    expect(document.querySelector(".jhs-subtitles")).toBeNull();
});
it("explicit re-search refreshes providers and cancels the previous search consumer", async () => {
    const h = harness(), controller = new SubtitleWorkspaceController({ ...h, document });
    const session = controller.open({ carNum: "ABC-123" });
    await flush();
    const first = h.subtitle.searchAll.mock.calls[0][1];
    expect(first.refreshCache).toBe(false);
    [...session.root.querySelectorAll("button")].find(button => button.textContent === "重新搜索").click();
    await flush();
    expect(first.scope.disposed).toBe(true);
    expect(h.subtitle.searchAll.mock.calls[1][1].refreshCache).toBe(true);
    session.close(); h.scope.dispose();
});

it("preselects a single subtitle directory and retries a known failure while keeping successful directories locked", async () => {
    const h = harness(), settings = Object.assign(new EventTarget(), { snapshot: () => ({ enable115Match: true }) });
    const first = { accountId: "1", folderId: "10", name: "ABC-123.mp4" };
    const second = { accountId: "1", folderId: "20", name: "ABC-123.mkv" };
    const matching = { matchMovie: vi.fn().mockResolvedValueOnce({ matches: [first], complete: false, continuation: "next" })
        .mockResolvedValueOnce({ matches: [first, second], complete: true }) };
    let finish;
    const uploads = { availability: () => null, submit: vi.fn().mockResolvedValueOnce({ state: "failed", message: "上传失败" })
        .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
        .mockResolvedValueOnce({ state: "success", message: "已核实上传完成" }) };
    const uploader = new SubtitleUploadController({ ...h, document, settings, matching, uploads });
    await uploader.open({ movie: { carNum: "ABC-123" }, filename: "ABC-123.srt", asset: { extension: "srt", bytes: new ArrayBuffer(4) }, scope: h.scope, trigger: h.trigger });
    const root = document.querySelector(".jhs-subtitles"), button = text => [...root.querySelectorAll("button")].find(node => node.textContent === text);
    await flush();
    const upload = button("上传至所选目录");
    const targets = () => [...root.querySelectorAll('input[type="checkbox"]')];
    expect(targets()[0].checked).toBe(true);
    expect(upload.disabled).toBe(false);
    upload.click();
    await flush();
    expect(upload.disabled).toBe(false);
    expect(root.textContent).toContain("目录 10 · 上传失败");
    expect(root.textContent).toContain("本次提交已结算，0 个成功，1 个失败，可重试");
    button("继续加载匹配目录").click();
    await flush();
    targets()[1].click();
    upload.click();
    expect(button("核验待确认记录").disabled).toBe(true);
    expect(button("匹配选中视频文件名").disabled).toBe(true);
    finish({ state: "success", message: "已核实上传完成" });
    await flush();
    expect(uploads.submit.mock.calls.map(([input]) => input.folderId)).toEqual(["10", "10", "20"]);
    expect(root.textContent).toContain("本次提交已结算，全部 2 个目录上传成功");
    expect(targets().every(target => target.disabled && !target.checked)).toBe(true);
    expect(upload.disabled).toBe(true);
    h.scope.dispose();
});

it("collapses preview from the shell close button and rejects a later preview response", async () => {
    const h = harness(), controller = new SubtitleWorkspaceController({ ...h, document });
    const session = controller.open({ carNum: "ABC-123" });
    const shell = h.dialogs.get(1).root, close = document.createElement("button");
    shell.prepend(close);
    const closeOnEscape = vi.fn();
    document.addEventListener("keydown", closeOnEscape, { once: true });
    await flush();
    const preview = session.root.querySelector('[data-subtitle-action="preview"]');
    preview.click();
    await flush();
    expect(session.root.querySelector("pre").hidden).toBe(false);
    let resolve;
    h.subtitle.fetchAsset.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    preview.click();
    close.focus();
    close.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(closeOnEscape).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(close);
    expect(session.root.querySelector("pre").hidden).toBe(true);
    resolve({ text: "迟到字幕", extension: "srt" });
    await flush();
    expect(session.root.querySelector("pre").textContent).toBe("");
    close.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(closeOnEscape).toHaveBeenCalledOnce();
    session.close();
    h.scope.dispose();
});

it("blocks fetchAsset before upload when matchEnabled or uploadEnabled is false", async () => {
    const h = harness(), controller = new SubtitleWorkspaceController({ ...h, document, matchEnabled: () => false });
    const session = controller.open({ carNum: "ABC-123" });
    await flush();
    session.root.querySelector('[data-subtitle-action="upload"]').click();
    await flush();
    expect(h.subtitle.fetchAsset).not.toHaveBeenCalled();
    expect(session.root.textContent).toContain("115 文件匹配");
    session.close();
    h.scope.dispose();
});

it("counts skipped uploads separately and reports empty pending recovery", async () => {
    const h = harness(), settings = Object.assign(new EventTarget(), { snapshot: () => ({ enable115Match: true }) });
    const first = { accountId: "1", folderId: "10", name: "ABC-123.mp4" };
    const second = { accountId: "1", folderId: "20", name: "ABC-123.mkv" };
    const matching = { matchMovie: vi.fn(async () => ({ matches: [first, second], complete: true })) };
    const uploads = {
        availability: () => null,
        currentAccount: async () => ({ accountId: "1" }),
        records: vi.fn(async () => []),
        submit: vi.fn()
            .mockResolvedValueOnce({ state: "skipped", message: "同名已跳过" })
            .mockResolvedValueOnce({ state: "failed", message: "网络失败" }),
    };
    const uploader = new SubtitleUploadController({ ...h, document, settings, matching, uploads });
    await uploader.open({ movie: { carNum: "ABC-123" }, filename: "ABC-123.srt", asset: { extension: "srt", bytes: new ArrayBuffer(4) }, scope: h.scope, trigger: h.trigger });
    const root = document.querySelector(".jhs-subtitles");
    await flush();
    for (const cb of root.querySelectorAll('input[type="checkbox"]')) cb.click();
    [...root.querySelectorAll("button")].find(n => n.textContent === "上传至所选目录").click();
    await flush();
    expect(root.textContent).toContain("0 个成功，1 个跳过，1 个失败，可重试");
    [...root.querySelectorAll("button")].find(n => n.textContent === "核验待确认记录").click();
    await flush();
    expect(root.textContent).toContain("当前账号暂无待核验记录");
    h.scope.dispose();
});

it("cancels a pending upload asset fetch on re-search and blocks late responses from opening an old upload dialog", async () => {
    const h = harness();
    const upload = vi.fn(async () => {});
    const oldRecord = { ...record, url: "https://subtitle.example/shared.srt", name: "OLD.srt" };
    const newRecord = { ...record, url: "https://subtitle.example/shared.srt", name: "NEW.srt" };
    let searchRound = 0;
    h.subtitle.searchAll.mockImplementation(async (_movie, options) => {
        searchRound++;
        options.onSource({ providerId: "xunlei", status: "success", records: [searchRound === 1 ? oldRecord : newRecord] });
    });
    let resolveOldFetch;
    let firstAssetScope;
    h.subtitle.fetchAsset.mockImplementationOnce((_provider, _rec, options) => {
        firstAssetScope = options.scope;
        return new Promise(resolve => { resolveOldFetch = resolve; });
    });
    const controller = new SubtitleWorkspaceController({ ...h, document, upload, uploadEnabled: () => true, matchEnabled: () => true });
    const session = controller.open({ carNum: "ABC-123" });
    await flush();

    // Start upload asset download in round 1.
    session.root.querySelector('[data-subtitle-action="upload"]').click();
    await flush();
    expect(firstAssetScope).toBeTruthy();
    expect(firstAssetScope.disposed).toBe(false);

    // Re-search before fetchAsset settles: round 1's download scope must be aborted.
    [...session.root.querySelectorAll("button")].find(button => button.textContent === "重新搜索").click();
    await flush();
    expect(firstAssetScope.disposed).toBe(true);

    // Late round-1 response must NOT open upload dialog even if round 2 has the same URL.
    resolveOldFetch({ bytes: new ArrayBuffer(4), text: "old", extension: "srt", size: 4 });
    await flush();
    expect(upload).not.toHaveBeenCalled();

    // Clicking upload on round 2's fresh button opens the upload dialog with round 2's record.
    session.root.querySelector('[data-subtitle-action="upload"]').click();
    await flush();
    expect(upload).toHaveBeenCalledOnce();
    expect(upload.mock.calls[0][0].record).toBe(newRecord);
    session.close();
    h.scope.dispose();
});

it("deduplicates same-directory videos while allowing switching CD1/CD2 filename source (#12)", async () => {
    const h = harness(), settings = Object.assign(new EventTarget(), { snapshot: () => ({ enable115Match: true }) });
    const cd1 = { accountId: "1", folderId: "10", fileId: "f1", name: "ABC-123-CD1.mp4" };
    const cd2 = { accountId: "1", folderId: "10", fileId: "f2", name: "ABC-123-CD2.mp4" };
    const matching = { matchMovie: vi.fn(async () => ({ matches: [cd1, cd2], complete: true })) };
    const uploads = { availability: () => null };
    const uploader = new SubtitleUploadController({ ...h, document, settings, matching, uploads });
    await uploader.open({
        movie: { carNum: "ABC-123" },
        filename: "ABC-123.srt",
        asset: { extension: "srt", bytes: new ArrayBuffer(4) },
        scope: h.scope,
        trigger: h.trigger,
    });
    await flush();

    const root = document.querySelector(".jhs-subtitles");
    const checkboxes = root.querySelectorAll('input[type="checkbox"]');
    expect(checkboxes).toHaveLength(1);
    expect(checkboxes[0].checked).toBe(true);
    expect(root.textContent).toContain("等 2 个视频");

    const sourceSelect = root.querySelector("select.jhs-select-source");
    expect(sourceSelect).not.toBeNull();
    expect(sourceSelect.parentElement.hidden).toBe(false);
    expect([...sourceSelect.options].map(option => option.textContent)).toEqual(["ABC-123-CD1.mp4", "ABC-123-CD2.mp4"]);
    expect(sourceSelect.value).toBe("0");

    const matchButton = [...root.querySelectorAll("button")].find(node => node.textContent === "匹配选中视频文件名");
    matchButton.click();
    expect(root.querySelector("input.jhs-field").value).toBe("ABC-123-CD1.srt");

    sourceSelect.value = "1";
    sourceSelect.dispatchEvent(new Event("change", { bubbles: true }));
    matchButton.click();
    expect(root.querySelector("input.jhs-field").value).toBe("ABC-123-CD2.srt");

    // Unchecking hides the filename source selector.
    checkboxes[0].click();
    expect(sourceSelect.parentElement.hidden).toBe(true);
    h.scope.dispose();
});
