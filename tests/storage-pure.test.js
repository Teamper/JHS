import { describe, it, expect } from "vitest";
import { diffPortableData as diffData } from "../src/services/portable-backup-service.js";
import { stableJson } from "../src/core/serialized-data.js";

describe('diffData', () => {
    it('distinguishes flag names, nested values and arrays with the same indexed fields', () => {
        const a = { stateFlags: { watched: false, favorite: true }, extra: { a: undefined }, detail: { tags: ['a'] }, items: ['a'] };
        const b = { stateFlags: { favorite: true, watched: false }, extra: { b: undefined }, detail: { tags: ['b'] }, items: { 0: 'a' } };
        expect(diffData({ setting: a }, { setting: b }).stores.setting.modified).toStrictEqual({
            extra: [a.extra, b.extra], detail: [a.detail, b.detail], items: [a.items, b.items],
        });
    });

    it('matches stableJson field comparisons for objects and keyed rows', () => {
        const before = { carNum: 'A', title: 'same', count: 0, value: NaN, flags: { a: 1, b: 2 }, watched: false };
        const after = { carNum: 'A', title: 'same', count: -0, value: null, flags: { b: 2, a: 1 }, watched: true };
        const changes = Object.fromEntries(Object.keys(before)
            .filter(key => stableJson(before[key]) !== stableJson(after[key]))
            .map(key => [key, [before[key], after[key]]]));
        const { stores } = diffData({ settings: before, car_list: [before] }, { settings: after, car_list: [after] });
        expect(stores.settings.modified).toStrictEqual(changes);
        expect(stores.car_list.modified).toStrictEqual([{ key: 'A', changes }]);
    });

    it.each([
        [[{ a: 1, b: 2 }], [{ b: 2, a: 1 }]],
        [[1, 2], [2, 1]],
        [[1, 1, 2], [2, 3, 3]],
        [[], [undefined]],
        [[undefined, null], [null, NaN]],
    ])('matches the original array diff for %j and %j', (before, after) => {
        const same = stableJson(before) === stableJson(after);
        const previous = new Set(before.map(item => stableJson(item)));
        const current = new Set(after.map(item => stableJson(item)));
        expect(diffData({ custom: before }, { custom: after }).stores.custom).toStrictEqual({
            status: same ? 'unchanged' : 'modified', oldCount: before.length, newCount: after.length,
            added: same ? [] : after.filter(item => !previous.has(stableJson(item))),
            removed: same ? [] : before.filter(item => !current.has(stableJson(item))),
            modified: [],
        });
    });

    it('should return unchanged for identical data', () => {
        const data = {
            car_list: [{ carNum: 'A001', val: 1 }],
            blacklist: [{ starId: 'S001', name: 'test' }],
        };
        const result = diffData(data, { ...data });
        expect(result.summary.unchanged).toBe(2);
        expect(result.summary.modified).toBe(0);
    });

    it('should detect added stores', () => {
        const old = { car_list: [] };
        const fresh = { car_list: [], blacklist: [] };
        const result = diffData(old, fresh);
        expect(result.stores.blacklist.status).toBe('added');
        expect(result.summary.added).toBe(1);
    });

    it('should detect removed stores', () => {
        const old = { car_list: [], blacklist: [] };
        const fresh = { car_list: [] };
        const result = diffData(old, fresh);
        expect(result.stores.blacklist.status).toBe('removed');
        expect(result.summary.removed).toBe(1);
    });

    it('should detect modified stores', () => {
        const old = { car_list: [{ carNum: 'A001', val: 1 }] };
        const fresh = { car_list: [{ carNum: 'A001', val: 99 }] };
        const result = diffData(old, fresh);
        expect(result.stores.car_list.status).toBe('modified');
        expect(result.summary.modified).toBe(1);
    });
});
