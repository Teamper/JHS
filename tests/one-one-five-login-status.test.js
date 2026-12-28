// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { One115LoginStatus } from "../src/services/one-one-five-login-status.js";

const owners = [];
function start(check, enabled = true) {
    const status = new One115LoginStatus();
    const owner = new LifecycleScope("test-login");
    owners.push(owner);
    const settings = new EventTarget();
    settings.snapshot = () => ({ enable115Offline: enabled });
    status.start(window, settings, owner, check);
    return { status, owner, toggle(value) { enabled = value; settings.dispatchEvent(new Event("settings.changed")); } };
}

afterEach(() => {
    owners.splice(0).forEach(owner => owner.dispose());
    localStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

it("checks automatically after enabling, refreshes expired results and stops when disabled", async () => {
    vi.useFakeTimers();
    const check = vi.fn().mockResolvedValueOnce({ authenticated: true }).mockResolvedValue({ authenticated: false });
    const h = start(check, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(check).not.toHaveBeenCalled();
    h.toggle(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.status.state).toBe("ready");
    await vi.advanceTimersByTimeAsync(600000);
    expect(h.status.state).toBe("signedOut");
    h.toggle(false);
    await vi.advanceTimersByTimeAsync(600000);
    expect(check).toHaveBeenCalledTimes(2);
});

it("discards a late probe when a newer authenticated operation succeeds", async () => {
    vi.useFakeTimers();
    let resolve;
    const h = start(() => new Promise(done => { resolve = done; }));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.status.state).toBe("checking");
    h.status.record("ready");
    resolve({ authenticated: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.status.state).toBe("ready");
});

it("coalesces concurrent starts using a lock and a second cache check", async () => {
    vi.useFakeTimers();
    let last = Promise.resolve();
    const locks = { request: (_name, _options, run) => last = last.then(run) };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    try {
        const check = vi.fn().mockResolvedValue({ authenticated: true });
        const a = start(check), b = start(check);
        await vi.advanceTimersByTimeAsync(0);
        await last;
        expect(check).toHaveBeenCalledOnce();
        expect([a.status.state, b.status.state]).toEqual(["ready", "ready"]);
    } finally { delete navigator.locks; }
});

it("distinguishes transport failure from sign-out and ignores disposed requests", async () => {
    vi.useFakeTimers();
    let resolve;
    const h = start(vi.fn().mockRejectedValueOnce(new Error("offline")).mockImplementation(() => new Promise(done => { resolve = done; })));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.status.state).toBe("failed");
    await vi.advanceTimersByTimeAsync(60000);
    h.owner.dispose();
    resolve({ authenticated: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.status.state).toBe("idle");
});

it("cancels hidden checks and resumes only when visible, with slow signed-out polling", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const check = vi.fn().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue({ authenticated: false });
    const h = start(check);
    await vi.advanceTimersByTimeAsync(0);
    visibility.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(check.mock.calls[0][0].disposed).toBe(true);
    await vi.advanceTimersByTimeAsync(600000);
    expect(check).toHaveBeenCalledOnce();
    visibility.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(599999);
    expect(h.status.state).toBe("signedOut");
    expect(check).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(3);
});

it.each(["focus", "visibilitychange"])("rechecks expired negative hints on %s without bypassing ready hints", async event => {
    vi.useFakeTimers();
    const check = vi.fn().mockResolvedValue({ authenticated: true });
    if (event === "focus") check.mockResolvedValueOnce({ authenticated: false });
    else check.mockRejectedValueOnce(new Error("offline"));
    const h = start(check);
    const trigger = () => (event === "focus" ? window : document).dispatchEvent(new Event(event));
    await vi.advanceTimersByTimeAsync(2000);
    trigger();
    expect(check).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    trigger();
    await vi.advanceTimersByTimeAsync(3000);
    trigger();
    expect(check).toHaveBeenCalledTimes(2);
    expect(h.status.state).toBe("ready");
});
