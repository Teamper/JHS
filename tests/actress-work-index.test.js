import { expect, it } from "vitest";
import { ACTRESS_WORK_INDEX_KEY, readActressWorkIndex } from "../src/core/actress-work-index.js";
import { StateService } from "../src/core/state-service.js";
import { memoryAtomicStorage, storageFromForage } from "./helpers/atomic-storage.js";

function setup(initial = {}) {
    const data = new Map(Object.entries({
        favorite_actresses: [{ starId: "old", name: "Old" }, { starId: "target", name: "Target" }],
        car_list: [{ carNum: "ABC-123" }],
        ...initial,
    }));
    const storage = storageFromForage({
        getItem: async key => structuredClone(data.get(key)),
        setItem: async (key, value) => data.set(key, structuredClone(value)),
    }, memoryAtomicStorage(data));
    return { data, state: new StateService(storage, {}) };
}

it("reads schema 1, normalizes reliable work codes and handles malformed data", () => {
    expect(readActressWorkIndex({ schema: 1, actors: [] })).toEqual({ schema: 1, actors: {} });
    expect(readActressWorkIndex({ schema: 1, actors: {
        a: { works: [" abc123 ", "ＡＢＣ－１２３", "JAVDB-WORK_ID", "FC2", "label", null, 42], updatedAt: -1, nextPage: -5 },
        bad: { works: "ABC-123" },
    } })).toEqual({ schema: 1, actors: {
        a: { works: ["ABC-123", "JAVDB-WORK_ID"], backfilled: false, nextUrl: null, nextPage: 1, updatedAt: 0 },
    } });
    expect(() => readActressWorkIndex({ schema: 2, actors: {} })).toThrow("更新版本");
});

it("merges serial writes, resets a moved cursor, merges into a target cursor and prunes on removal", async () => {
    const { state, data } = setup();
    const checkpoint = { nextUrl: "https://javdb.com/actors/old?t=d&page=2", nextPage: 2, backfilled: false };
    await Promise.all([
        state.mergeActressWorkIndex("old", ["abc123"], checkpoint),
        state.mergeActressWorkIndex("old", ["ABC-124", "ABC-123"]),
    ]);
    expect((await state.getActressWorkIndex()).actors.old).toMatchObject({ ...checkpoint, works: ["ABC-123", "ABC-124"] });
    await state.rebindFavoriteActress({ fromStarId: "old", toStarId: "moved" });
    const moved = (await state.getActressWorkIndex()).actors;
    expect(moved.old).toBeUndefined();
    expect(moved.moved).toMatchObject({ works: ["ABC-123", "ABC-124"], nextUrl: null, nextPage: 1, backfilled: false });

    await state.mergeActressWorkIndex("target", ["ABC-123", "ABC-125"], { nextUrl: null, nextPage: 3, backfilled: true });
    await state.rebindFavoriteActress({ fromStarId: "moved", toStarId: "target" });
    expect((await state.getActressWorkIndex()).actors).toEqual({
        target: { works: ["ABC-123", "ABC-125", "ABC-124"], nextPage: 3, nextUrl: null, backfilled: true, updatedAt: expect.any(Number) },
    });
    await state.removeFavoriteActress("target");
    await expect(state.mergeActressWorkIndex("target", ["ABC-126"])).resolves.toBe(false);
    expect((await state.getActressWorkIndex()).actors).toEqual({});
    await state.clearActressWorkIndex();
    expect(data.has(ACTRESS_WORK_INDEX_KEY)).toBe(false);
    expect(data.get("car_list")).toEqual([{ carNum: "ABC-123" }]);
    expect(data.get("favorite_actresses")).toEqual([]);
});

it("preserves a future index through normal favorite operations and clearing", async () => {
    const future = { schema: 2, actors: { old: ["future-data"] } }, { state, data } = setup({ [ACTRESS_WORK_INDEX_KEY]: future });
    await expect(state.getActressWorkIndex()).resolves.toBeNull();
    await expect(state.mergeActressWorkIndex("old", ["ABC-123"])).resolves.toBe(false);
    await expect(state.removeFavoriteActress("old")).resolves.toBe(true);
    await state.clearActressWorkIndex();
    expect(data.get(ACTRESS_WORK_INDEX_KEY)).toEqual(future);
    expect(data.get("favorite_actresses")).toEqual([{ starId: "target", name: "Target" }]);
});
