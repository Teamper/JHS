// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { createMediaConnections, createMediaStatus } from "../src/ui/settings/media-connections.js";

let scope;
afterEach(() => { scope?.dispose(); document.body.replaceChildren(); });
const connection = { id: "home", name: "家庭媒体库", address: "https://media.example/", apiKey: "fixture", type: "jellyfin", enabled: true };
it("keeps refresh accessible and opens hits from results without server entries", () => {
    const onRefresh = vi.fn(), onOpen = vi.fn();
    const view = createMediaStatus({ document, onRefresh, onOpen });
    document.body.append(view.root);
    view.render({ status: "loading", servers: [], hits: [] });
    expect(view.root.querySelector('[role="status"].jhs-sr-only').textContent).toBe("媒体库查询中");
    expect(view.root.querySelector('[data-media-status="loading"]').textContent).toBe("媒体库查询中");
    expect(view.refresh.hasAttribute("disabled")).toBe(true);
    expect(view.refresh.getAttribute("aria-label")).toBe("刷新媒体库");
    expect(view.refresh.querySelector('svg[data-jhs-icon="refresh-cw"]')).not.toBeNull();
    const result = { status: "present", hits: [{ itemId: "version" }], servers: [] };
    view.render(result);
    view.root.querySelector("button.jhs-media-pill").click();
    view.refresh.click();
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(result);
    expect(onRefresh).toHaveBeenCalledOnce();
});
function boot(onTest, value = connection) {
    let editor;
    scope = new LifecycleScope("connections:test");
    const dialog = { confirm: vi.fn(() => 7), close: vi.fn() };
    const root = createMediaConnections({ document, scope, dialog, connections: [value], bindDraft: value => { editor = value; }, enabled: false, onSave: vi.fn(), onTest });
    document.body.append(root);
    const click = text => [...root.querySelectorAll("button")].find(node => node.textContent === text).click();
    return { root, click, editor, dialog };
}
it("cancels a removed server's connection test and ignores its late response", async () => {
    let testScope, resolve;
    const { root, click, dialog } = boot((_connection, owner) => { testScope = owner; return new Promise(done => { resolve = done; }); });
    click("测试连接");
    expect(testScope.disposed).toBe(false);
    click("移除此服务器");
    expect(testScope.disposed).toBe(false);
    const [, options, confirm] = dialog.confirm.mock.calls[0];
    expect(options.tone).toBe("danger");
    confirm(7);
    expect(testScope.disposed).toBe(true);
    expect(testScope.snapshot().listeners).toBe(0);
    resolve({ name: "late" });
    await Promise.resolve();
    expect(root.querySelector("fieldset")).toBeNull();
    expect(root.textContent).not.toContain("late");
});
it("releases every row owner when the manager closes", async () => {
    let testScope, resolve;
    const { root, click } = boot((_connection, owner) => { testScope = owner; return new Promise(done => { resolve = done; }); });
    click("测试连接");
    scope.dispose();
    expect(testScope.disposed).toBe(true);
    resolve({ name: "late" });
    await Promise.resolve();
    expect(root.textContent).not.toContain("连接成功");
});

it("explains a missing server name and focuses the field before any request", () => {
    const onTest = vi.fn();
    const { root, click } = boot(onTest, { ...connection, name: "" });
    click("测试连接");
    expect(root.textContent).toContain("请填写服务器名称");
    expect(onTest).not.toHaveBeenCalled();
    const field = root.querySelector("fieldset input");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field);
    expect(document.getElementById(field.getAttribute("aria-describedby")).textContent).toBe("请填写服务器名称");
    field.value = "新名称"; field.dispatchEvent(new Event("input", { bubbles: true }));
    expect(field.hasAttribute("aria-invalid")).toBe(false);
});

it("shows the same field-specific validation when the full settings footer submits", () => {
    const { root, editor } = boot(vi.fn(), { ...connection, apiKey: "" });
    expect(() => editor.validate()).toThrow("请填写 API Key");
    expect(root.textContent).toContain("请填写 API Key");
    expect(root.querySelector("input[type=password]").getAttribute("aria-invalid")).toBe("true");
});

it.each([
    [{ code: "AUTH_REQUIRED", details: { status: 403 } }, "HTTP 403"],
    [{ code: "TIMEOUT" }, "连接超时"],
    [{ code: "NETWORK_ERROR" }, "网络请求失败"],
])("retains the specific request failure %j", async (properties, message) => {
    const failure = Object.assign(new Error("upstream-secret"), properties);
    const { root, click } = boot(vi.fn().mockRejectedValue(failure));
    click("测试连接");
    await vi.waitFor(() => expect(root.textContent).toContain(message));
    expect(root.textContent).not.toContain("upstream-secret");
    expect([...root.querySelectorAll("button")].find(node => node.textContent === "测试连接").hasAttribute("aria-busy")).toBe(false);
});

it("serializes media connection deletion and releases the trigger after cancellation", () => {
    const { root, dialog } = boot(vi.fn());
    const trigger = [...root.querySelectorAll("button")].find(button => button.textContent === "移除此服务器");
    const activate = () => trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    activate();
    activate();
    expect(trigger.disabled).toBe(true);
    expect(dialog.confirm).toHaveBeenCalledOnce();
    dialog.confirm.mock.calls[0][1].end();
    expect(trigger.disabled).toBe(false);
    // A previously dismissed modal must never remove the still-present row.
    dialog.confirm.mock.calls[0][2](7);
    expect(trigger.isConnected).toBe(true);
    activate();
    expect(dialog.confirm).toHaveBeenCalledTimes(2);
    dialog.confirm.mock.calls[1][2](7);
    expect(trigger.isConnected).toBe(false);
});

it("keeps the legacy embedded editor usable without a dialog port", () => {
    scope = new LifecycleScope("embedded-connections:test");
    let editor;
    const root = createMediaConnections({
        document, scope, connections: [connection], enabled: true, embedded: true, requireHttps: true,
        onSave: vi.fn(), onTest: vi.fn(), bindDraft: next => { editor = next; },
    });
    document.body.append(root);
    const onInput = vi.fn();
    root.addEventListener("input", onInput);
    [...root.querySelectorAll("button")].find(button => button.textContent === "移除此服务器").click();
    expect(editor.capture()).toEqual([]);
    expect(root.querySelector("fieldset")).toBeNull();
    expect(onInput).toHaveBeenCalledOnce();
});
