import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JhsEventBus } from "../src/core/event-bus.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { StateService } from "../src/core/state-service.js";
import { StorageService } from "../src/services/storage-service.js";
import { mountMovieRemark } from "../src/ui/detail/movie-remark.js";
import { deferred } from "./helpers/deferred.js";

const cleanups = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    vi.restoreAllMocks();
});

async function mountRemark(carNum, metadata = {}) {
    const dom = new JSDOM("<main></main>"), document = dom.window.document;
    const scope = new LifecycleScope("remark-test"), events = new JhsEventBus("remark-" + carNum);
    const values = new Map(), storage = new StorageService({
        get: async key => structuredClone(values.get(key)),
        set: async (key, value) => values.set(key, structuredClone(value)),
        remove: async key => values.delete(key),
    });
    const state = new StateService(storage, events);
    const saved = { carNum, names: "已保存演员", publishTime: "2026-10-18", url: "https://javdb.com/v/original", title: "已保存标题" };
    await state.patch(carNum, { favorite: true }, { record: { ...saved, remark: "旧备注" } });
    let activeDialog, input;
    const dialog = {
        open(options) {
            const root = document.createElement("div");
            root.innerHTML = options.content + '<a class="layui-layer-btn1" role="button">保存</a>';
            input = root.querySelector("textarea");
            activeDialog = options;
            root.querySelector(".layui-layer-btn1").addEventListener("click", () => { void options.btn2(1); });
            options.success([root]);
            return 1;
        },
        close() { const options = activeDialog; activeDialog = null; options.end(); },
    };
    cleanups.push(() => dom.window.close(), () => events.channel.close(), () => scope.dispose());
    const report = vi.fn(), notifications = { ok: vi.fn() };
    mountMovieRemark({
        host: document.querySelector("main"), scope, state, events, dialog, notifications, report,
        getRecord: () => ({ carNum, ...metadata }),
    });
    const hint = document.querySelector(".jhs-remark-badge");
    const button = document.querySelector('[role="menuitem"]');
    await vi.waitFor(() => expect(hint.textContent).toBe("旧备注"));
    async function open(trigger = button) {
        trigger.click();
        await vi.waitFor(() => expect(activeDialog).toBeTruthy());
        return { options: activeDialog, input, save: input.parentElement.parentElement.querySelector(".layui-layer-btn1") };
    }
    return { scope, events, state, storage, saved, hint, report, notifications, open, async edit(value) {
        const { options, input } = await open();
        input.value = value;
        await options.btn2(1);
    } };
}

describe("movie remark", () => {
    it("blocks a repeated save and clears the busy state after a write error", async () => {
        const { state, open, report } = await mountRemark("ABC-123");
        const { options, input, save } = await open();
        input.value = "待保存";
        const operation = deferred();
        const write = vi.spyOn(state, "patch").mockReturnValueOnce(operation.promise);
        const pending = options.btn2(1);
        expect(save.hasAttribute("disabled")).toBe(true);
        expect(save.getAttribute("aria-busy")).toBe("true");
        await options.btn2(1);
        expect(write).toHaveBeenCalledOnce();
        const error = new Error("write failed");
        operation.reject(error);
        await pending;
        expect(report).toHaveBeenCalledWith(error);
        expect(save.hasAttribute("disabled")).toBe(false);
        expect(save.hasAttribute("aria-busy")).toBe(false);
        expect(input.value).toBe("待保存");
    });
    it("opens the same editor from the remark button with cancel before save", async () => {
        const { hint, open } = await mountRemark("ABC-123");
        expect(hint.type).toBe("button");
        expect(hint.title).toBe("旧备注");
        expect(hint.getAttribute("aria-label")).toBe("编辑备注：旧备注");
        const { options, input } = await open(hint);
        expect(options).toMatchObject({ skin: "jhs-confirm-actions", btn: ["取消", "保存"] });
        expect(options.yes).toBeUndefined();
        expect(input.value).toBe("旧备注");
    });

    it.each(["ABC-123", "FC2-1234567"])("edits and clears %s with incomplete detail metadata", async carNum => {
        const { state, saved, hint, edit, report } = await mountRemark(carNum, { names: "", publishTime: "", url: "", title: "  " });
        await edit("新备注");
        expect(await state.getState(carNum)).toMatchObject({ ...saved, remark: "新备注" });
        await vi.waitFor(() => expect(hint.textContent).toBe("新备注"));

        await edit("");
        expect(await state.getState(carNum)).toMatchObject({ ...saved, remark: "", stateFlags: { favorite: true } });
        await vi.waitFor(() => expect(hint.hidden).toBe(true));
        expect(hint.textContent).toBe("");
        expect(hint.hasAttribute("title")).toBe(false);
        expect(hint.hasAttribute("aria-label")).toBe(false);
        expect(report).not.toHaveBeenCalled();
    });

    it("refreshes on matching edits and restore events and ignores a read completed after disposal", async () => {
        const { state, storage, events, scope, hint, report, saved } = await mountRemark("FC2-1234567");
        await state.patch(saved.carNum, {}, { type: "history-edit", record: { remark: "历史编辑" } });
        await vi.waitFor(() => expect(hint.textContent).toBe("历史编辑"));

        const current = await state.getState(saved.carNum);
        await storage.set("car_list", [{ ...current, remark: "恢复的备注" }]);
        await events.emit("car-state-changed", { carNums: ["ABC-999"] });
        expect(hint.textContent).toBe("历史编辑");
        await events.emit("car-state-changed", { scope: "all" });
        await vi.waitFor(() => expect(hint.textContent).toBe("恢复的备注"));

        const delayed = deferred();
        const read = vi.spyOn(state, "getState").mockReturnValueOnce(delayed.promise);
        const refresh = events.emit("car-state-changed", { carNums: [saved.carNum] });
        expect(read).toHaveBeenCalledOnce();
        await refresh;
        scope.dispose();
        delayed.resolve({ remark: "关闭后返回的备注" });
        await delayed.promise;
        expect(hint.textContent).toBe("恢复的备注");
        await events.emit("car-state-changed", { scope: "all" });
        expect(read).toHaveBeenCalledOnce();
        expect(report).not.toHaveBeenCalled();
    });
});

it("clears the draft and saves the cleared remark with Ctrl+Enter", async () => {
    const { state, open, notifications } = await mountRemark("ABC-123");
    const { input } = await open();
    input.parentElement.querySelector("[data-jhs-remark-clear]").click();
    expect(input.value).toBe("");
    input.dispatchEvent(new input.ownerDocument.defaultView.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(notifications.ok).toHaveBeenCalledWith("已清空备注"));
    expect((await state.getState("ABC-123")).remark).toBe("");
});
