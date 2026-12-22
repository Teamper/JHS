import { expect, it, vi } from "vitest";
import { LifecycleScope, createChildScope } from "../src/core/lifecycle-scope.js";

it("detaches a completed operation and releases only live consumers on parent disposal", () => {
    const panel = new LifecycleScope("panel");
    const history = createChildScope(panel, "history");
    const preview = createChildScope(panel, "preview");
    const releaseHistory = vi.fn(), releasePreview = vi.fn();
    history.ownRequestConsumer({ release: releaseHistory });
    preview.ownRequestConsumer({ release: releasePreview });
    history.dispose();
    expect(panel.cleanups.size).toBe(1);
    expect(preview.signal.aborted).toBe(false);
    panel.dispose();
    expect(preview.signal.aborted).toBe(true);
    expect(releaseHistory).toHaveBeenCalledOnce();
    expect(releasePreview).toHaveBeenCalledOnce();
    expect(panel.cleanups.size).toBe(0);
    expect(() => createChildScope(panel, "late")).toThrow(/disposed/);
});
