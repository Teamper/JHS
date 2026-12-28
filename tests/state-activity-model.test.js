import { expect, it } from "vitest";
import { pruneActivityLog } from "../src/core/state-activity-model.js";

it.each([999, 1000, 1001])("retains only available older activity slots with %i protected entries", count => {
    const now = Date.UTC(2026, 8, 1), old = "2026-01-01T00:00:00.000Z";
    const recent = Array.from({ length: count - 1 }, (_, i) => ({ id: String(i), createdAt: new Date(now).toISOString() }));
    const pending = { id: "pending", commitState: "pending", createdAt: old };
    const older = [{ id: "first", createdAt: old }, { id: "last", createdAt: "2026-01-02T00:00:00.000Z" }];
    const { entries } = pruneActivityLog({ entries: [...older, ...recent, pending] }, now);
    expect(entries).toHaveLength(Math.max(1000, count));
    expect(entries).toContain(pending);
    expect(entries.filter(entry => older.includes(entry))).toEqual(count === 999 ? [older[1]] : []);
});
