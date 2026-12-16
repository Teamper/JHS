import { expect, it, vi } from "vitest";
import { createDeviceManager } from "../src/integrations/javdb-app/device-manager.js";

function fixture() {
    let stored = { id: "same", secret: "before" };
    const store = {
        device: async () => stored,
        saveDevice: vi.fn(async device => { stored = device; }),
    };
    const register = vi.fn();
    return { manager: createDeviceManager(store, register), store, register };
}

it("shares renewal after a failed attempt and ignores late expiry of the previous secret", async () => {
    const { manager, register } = fixture();
    register.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ id: "same", secret: "after" });
    const first = await manager.acquire();
    manager.invalidate(first);
    await expect(manager.acquire()).rejects.toThrow("offline");
    const [second, joined] = await Promise.all([manager.acquire(), manager.acquire()]);
    expect(second.secret).toBe("after");
    expect(joined).toBe(second);
    manager.invalidate(first);
    expect(await manager.acquire()).toBe(second);
    expect(register).toHaveBeenCalledTimes(2);
});

it("rejects an expired pair even when registration returns it again", async () => {
    const { manager, register, store } = fixture();
    const first = await manager.acquire();
    manager.invalidate(first);
    register.mockResolvedValue({ ...first });
    await expect(manager.acquire()).rejects.toThrow("未返回有效的新凭证");
    expect(store.saveDevice).not.toHaveBeenCalled();
});

it("uses a device already renewed by another tab", async () => {
    const { manager, register, store } = fixture();
    const first = await manager.acquire();
    await store.saveDevice({ id: "same", secret: "other-tab" });
    manager.invalidate(first);
    expect((await manager.acquire()).secret).toBe("other-tab");
    expect(register).not.toHaveBeenCalled();
});
