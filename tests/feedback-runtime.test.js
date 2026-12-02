// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { initializeLoggerRuntime } from "../src/core/logger.js";

it("lets the browser handle rejected promises and recognizes native media element errors", () => {
    const scope = new LifecycleScope("feedback:errors");
    const { clog } = initializeLoggerRuntime(scope);
    const error = vi.spyOn(clog, "error").mockImplementation(() => {}), warn = vi.spyOn(clog, "warn").mockImplementation(() => {});
    const video = document.body.appendChild(document.createElement("video"));
    try {
        const reason = new DOMException("Playback may start after a gesture", "NotAllowedError");
        const rejection = new Event("unhandledrejection", { cancelable: true });
        Object.defineProperty(rejection, "reason", { value: reason });
        expect(window.dispatchEvent(rejection)).toBe(true);
        expect(error).toHaveBeenCalledWith("[全局 Promise 异常捕获]", reason);
        expect(warn).not.toHaveBeenCalled();
        const mediaError = { code: 4 };
        Object.defineProperty(video, "error", { value: mediaError });
        video.dispatchEvent(new Event("error"));
        expect(warn).toHaveBeenCalledWith("[全局媒体播放异常] 当前媒体源无法播放", mediaError);
    } finally { scope.dispose(); video.remove(); }
});

it("isolates errors thrown by the toast vendor and log renderer", async () => {
    const scope = new LifecycleScope("feedback:output"), failure = new Error("synthetic output failure");
    const vendor = vi.fn(() => { throw failure; });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const { show, clog } = initializeLoggerRuntime(scope, { vendors: { Toastify: vendor } });
    vi.spyOn(clog, "append").mockImplementation(() => { throw failure; });
    try {
        expect(() => show.ok("完成")).not.toThrow();
        expect(vendor).toHaveBeenCalledOnce();
        expect(() => clog.warn("完成")).not.toThrow();
        await vi.waitFor(() => expect(consoleError.mock.calls).toEqual([
            ["[JHS] 反馈输出失败", failure], ["[JHS] 反馈输出失败", failure],
        ]));
    } finally { scope.dispose(); consoleError.mockRestore(); }
});
