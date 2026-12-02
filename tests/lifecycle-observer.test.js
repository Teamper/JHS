// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { observeDocumentElements } from "../src/core/document-element-observer.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";

it("shares element observation and drops a disposed subscriber before the pending frame", async () => {
    const root = document.createElement("main"), first = new LifecycleScope("first"), second = new LifecycleScope("second");
    const firstRefresh = vi.fn(), secondRefresh = vi.fn();
    const watch = vi.spyOn(MutationObserver.prototype, "observe");
    let flush;
    const schedule = vi.spyOn(document.defaultView, "requestAnimationFrame").mockImplementation(fn => { flush = fn; return 42; });
    const cancel = vi.spyOn(document.defaultView, "cancelAnimationFrame");
    try {
        observeDocumentElements(first, root, firstRefresh);
        observeDocumentElements(second, root, secondRefresh);
        expect(watch).toHaveBeenCalledOnce();
        root.append("only text");
        await Promise.resolve();
        expect(schedule).not.toHaveBeenCalled();
        root.append(document.createElement("span"));
        await Promise.resolve();
        root.append(document.createElement("div"), document.createElement("div"));
        await Promise.resolve();
        expect(schedule).toHaveBeenCalledOnce();
        first.dispose();
        flush(0);
        expect(firstRefresh).not.toHaveBeenCalled();
        expect(secondRefresh).toHaveBeenCalledOnce();
        root.append(document.createElement("span"));
        await Promise.resolve();
        second.dispose();
        expect(cancel).toHaveBeenCalledWith(42);
        flush(1);
        expect(secondRefresh).toHaveBeenCalledOnce();
    } finally {
        first.dispose();
        second.dispose();
        watch.mockRestore();
        schedule.mockRestore();
        cancel.mockRestore();
    }
});

it("owns, releases and disposes MutationObservers through LifecycleScope", async () => {
    const scope = new LifecycleScope("observer:test"), callback = vi.fn(), target = document.createElement("div");
    const observer = scope.observe(target, callback, { childList: true });
    expect(scope.snapshot().observers).toBe(1);
    target.append(document.createElement("span"));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(callback).toHaveBeenCalledOnce();
    scope.releaseObserver(observer);
    expect(scope.snapshot().observers).toBe(0);
    target.append(document.createElement("span"));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(callback).toHaveBeenCalledOnce();
    scope.dispose();
    expect(scope.snapshot()).toMatchObject({ observers: 0, disposed: true });
});

it("runs every cleanup in reverse registration order before rethrowing the first failure", () => {
    const changed = vi.fn(), scope = new LifecycleScope("cleanup:failures", { onChange: changed });
    const last = vi.fn(), firstError = new Error("first cleanup failed");
    scope.addCleanup(last);
    scope.addCleanup(() => { throw new Error("second cleanup failed"); });
    scope.addCleanup(() => { throw firstError; });
    expect(() => scope.dispose()).toThrow(firstError);
    expect(last).toHaveBeenCalledOnce();
    expect(scope.cleanups.size).toBe(0);
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ disposed: true }));
});
