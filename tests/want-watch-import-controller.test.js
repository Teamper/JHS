// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { JhsError } from "../src/core/jhs-error.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { WantWatchImportController } from "../src/features/library/want-watch-import-controller.js";

function setup(href, html = "<h3>我的影片</h3>") {
    document.body.innerHTML = html;
    const scope = new LifecycleScope("library:state-import");
    const confirm = vi.fn();
    const controller = new WantWatchImportController({
        document, window, href,
        hostAdapter: { getListSelectors: () => ({ itemSelector: ".movie-list .item" }) },
        http: {}, state: { patch: vi.fn() }, ui: { confirm, loading: vi.fn() },
        notifications: { info: vi.fn(), ok: vi.fn(), error: vi.fn() }, diagnostics: { recordError: vi.fn() }, scope,
    });
    return { controller, scope, confirm };
}

describe("want/watch import feature", () => {
    it.each([
        ["https://javdb.com/want_watch_videos", "将想看的影片导入 JHS 收藏？"],
        ["https://javdb.com/watched_videos", "将看过的影片导入 JHS 已观看？"],
    ])("mounts and confirms the matching import on %s", (href, prompt) => {
        const { controller, scope, confirm } = setup(href);
        expect(controller.start()).toBe(true);
        const button = document.querySelector("#wantWatchBtn");
        expect(button?.textContent).toBe("导入至 JHS");
        button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(confirm).toHaveBeenCalledWith(expect.any(MouseEvent), expect.stringContaining(prompt), expect.any(Function), { confirmText: "导入" });

        scope.dispose();
        expect(document.querySelector("#wantWatchBtn")).toBeNull();
        button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(confirm).toHaveBeenCalledOnce();
    });

    it("does not mount outside want/watch routes or without the native heading", () => {
        const { controller, scope } = setup("https://javdb.com/");
        expect(controller.start()).toBe(false);
        scope.dispose();

        const next = setup("https://javdb.com/want_watch_videos", "<main></main>");
        expect(next.controller.start()).toBe(false);
        next.scope.dispose();
        expect(document.querySelector("#wantWatchBtn")).toBeNull();
    });
});

it("saves the partial page after stopping an in-flight import", async () => {
    const html = '<div class="movie-list"><div class="item"><a href="https://javdb.com/v/a"><div class="video-title"><strong>ABC-123</strong> Title</div></a></div></div><a class="pagination-next" href="?page=2">下一页</a>';
    const { controller, scope } = setup("https://javdb.com/want_watch_videos", html);
    const request = new LifecycleScope("stop-import");
    controller.sleep = vi.fn(async () => request.dispose());
    controller.ui.jquery = (await import("jquery")).default;
    controller.state.patch.mockResolvedValue({ changed: ["ABC-123"] });
    await expect(controller.readAndImport("favorite", request)).resolves.toMatchObject({ imported: 1, pages: 1 });
    expect(controller.state.patch).toHaveBeenCalledWith(["ABC-123"], { favorite: true }, expect.any(Object));
    scope.dispose();
});

it("flushes read records when stopping an in-flight HTTP request with ABORTED", async () => {
    const html = '<h3>我的影片</h3><div class="movie-list"><div class="item"><a href="https://javdb.com/v/a"><div class="video-title"><strong>ABC-123</strong> Title</div></a></div></div><a class="pagination-next" href="?page=2">下一页</a>';
    const { controller, scope } = setup("https://javdb.com/watched_videos", html);
    controller.sleep = async () => {};
    controller.ui.jquery = (await import("jquery")).default;
    controller.state.patch.mockResolvedValue({ changed: ["ABC-123"] });
    controller.http.request = vi.fn((_request, requestScope) => new Promise((_resolve, reject) => {
        requestScope.signal.addEventListener("abort", () => reject(new JhsError("ABORTED", "请求已取消")), { once: true });
    }));
    controller.start();
    const pending = controller.importMovies("watched");
    await vi.waitFor(() => expect(controller.http.request).toHaveBeenCalledOnce());
    [...document.querySelectorAll("button")].find(button => button.textContent === "停止导入").click();
    await pending;
    expect(controller.state.patch).toHaveBeenCalledWith(["ABC-123"], { watched: true }, expect.any(Object));
    expect(controller.notifications.ok).toHaveBeenCalledWith("导入已停止：成功 1，跳过 0，失败 0，共 1 页");
    expect(controller.notifications.error).not.toHaveBeenCalled();
    expect(controller.diagnostics.recordError).not.toHaveBeenCalled();
    scope.dispose();
});
