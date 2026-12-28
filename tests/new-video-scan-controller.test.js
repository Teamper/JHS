import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { JavDbHostAdapter } from "../src/platform/hosts/javdb-host-adapter.js";
import { ActressInfoService } from "../src/services/actress-info-service.js";
import { StateService } from "../src/core/state-service.js";
import { StorageMutationCoordinator } from "../src/core/storage-mutation-coordinator.js";
import { ACTRESS_PROFILE_BACKFILL_KEY, createActressProfileBackfillState } from "../src/core/actress-profile-backfill-state.js";
import { memoryAtomicStorage, storageFromForage } from "./helpers/atomic-storage.js";
import { normalizePortableData } from "../src/core/migration.js";
import { emptySyncModel, materializeSyncData, projectSyncData, validateSyncState, versionSyncDiff } from "../src/core/webdav-sync-model.js";
import { CACHE_TTL } from "../src/core/cache-policy.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";
import { NewVideoScanController } from "../src/features/discovery/new-video-scan-controller.js";
import { deliverFeedback } from "../src/core/logger.js";
import { JhsError } from "../src/core/jhs-error.js";

const actor = { starId: "a", name: "Actor" };
const baseUrl = "https://javdb.com";
const pageLink = page => `${baseUrl}/actors/a?t=d&page=${page}`;
const actorPage = (codes, nextPage) => ({ items: codes.map(code => typeof code === "string" ? { carNum: code } : code), nextUrl: nextPage ? pageLink(nextPage) : null });

function workIndexFixture(moviePage) {
    const values = new Map([
        ["favorite_actresses", [{ ...actor, newVideoList: ["INBOX-001"] }]],
        ["car_list", [{ carNum: "SAVED-901" }]],
        ["new_video_decisions", { "DISMISSED-902": { action: "dismissed" } }],
    ]);
    const storage = storageFromForage({
        getItem: async key => structuredClone(values.get(key) ?? null),
        setItem: async (key, value) => values.set(key, value),
    }, memoryAtomicStorage(values));
    const state = new StateService(storage, {}), scope = new LifecycleScope("work-index");
    const events = { emit: vi.fn() }, status = { text: vi.fn() }, backgroundWork = { waitForTurn: vi.fn() };
    const controller = new NewVideoScanController({
        state, scope, events, backgroundWork, jquery: () => status,
        readTitleKeywords: async () => [], actressInfo: { moviePage }, getTimestamp: () => "2026-12-01", onNewItems: vi.fn(),
    });
    return { state, scope, controller, events, status, backgroundWork };
}

describe("NewVideoScanController", () => {
    const scanOptions = {
        baseUrl: "https://javdb.com", concurrency: 1, sleepMs: 0, intervalHours: 12, ruleHours: 8760, force: true,
        isUnnecessaryCheck: () => false, sleep: async () => {},
    };

    it.each([
        ["fresh index", null, 1],
        ["known on the first page", "NEW-101", 1],
        ["known on the second page", "KNOWN-002", 2],
        ["known beyond the page cap", "KNOWN-999", 3],
    ])("limits incremental pagination with %s", async (_case, known, pages) => {
        const moviePage = vi.fn()
            .mockResolvedValueOnce(actorPage(["NEW-101", "SAVED-901", "DISMISSED-902",
                { carNum: "INVALID-800", stateEligibility: { eligible: false, reason: "conflicting" } }], 2))
            .mockResolvedValueOnce(actorPage(["KNOWN-002"], 3))
            .mockResolvedValueOnce(actorPage(["OLDER-003"], 4));
        const { controller, state, scope } = workIndexFixture(moviePage);
        if (known) await state.mergeActressWorkIndex(actor.starId, [known]);
        if (pages === 3) await expect(controller.scanActresses({ ...scanOptions, isNetworkBlocked: () => false })).resolves.toMatchObject({ success: 1 });
        else {
            vi.useFakeTimers();
            try {
                const pending = controller.scanActress(actor, { baseUrl });
                await vi.advanceTimersByTimeAsync(9999);
                expect(moviePage).toHaveBeenCalledOnce();
                await vi.advanceTimersByTimeAsync(1);
                await pending;
            } finally { vi.useRealTimers(); }
        }
        expect(moviePage.mock.calls.map(([, , options]) => options.pageUrl)).toEqual([undefined, pageLink(2), pageLink(3)].slice(0, pages));
        const works = (await state.getActressWorkIndex()).actors.a.works;
        expect(works).toEqual([...new Set([...(known ? [known] : []), "NEW-101", "SAVED-901", "DISMISSED-902",
            ...["KNOWN-002", "OLDER-003"].slice(0, pages - 1)])]);
        const inbox = (await state.getFavoriteActressList())[0].newVideoList.map(item => item.carNum ?? item);
        expect(inbox).toContain("INBOX-001");
        if (known === "NEW-101") expect(inbox).not.toContain("NEW-101");
        else expect(inbox).toContain("NEW-101");
        expect(inbox).not.toContain("SAVED-901");
        expect(inbox).not.toContain("DISMISSED-902");
        scope.dispose();
    });

    it("does not commit a partial incremental scan when the second actor page times out", async () => {
        const moviePage = vi.fn().mockResolvedValueOnce(actorPage(["NEW-101"], 2))
            .mockRejectedValueOnce(new JhsError("TIMEOUT", "timeout", { details: { transport: "gm-xhr" } }));
        const { controller, state, scope } = workIndexFixture(moviePage);
        await state.mergeActressWorkIndex(actor.starId, ["KNOWN-002"]);
        const before = await state.getFavoriteActressList(), index = await state.getActressWorkIndex();
        const result = await controller.scanActresses({ ...scanOptions, isNetworkBlocked: () => false });
        expect(result).toMatchObject({ success: 0, networkFailed: 1, timedOut: 1, parseFailed: 0, fatal: false, blockedError: null });
        expect(moviePage.mock.calls.map(([, , options]) => options.pageUrl)).toEqual([undefined, pageLink(2)]);
        expect(await state.getFavoriteActressList()).toEqual(before);
        expect(await state.getActressWorkIndex()).toEqual(index);
        expect(controller.onNewItems).not.toHaveBeenCalled();
        scope.dispose();
    });

    it("stops work-index requests after a timeout without recording a site restriction or losing the resume page", async () => {
        const moviePage = vi.fn().mockResolvedValueOnce(actorPage(["OLD-101"], 2)).mockRejectedValueOnce(new JhsError("TIMEOUT", "timeout"));
        const { controller, state, scope, status } = workIndexFixture(moviePage);
        await state.addFavoriteActressList([{ starId: "b", name: "Later" }]);
        const rememberRestriction = vi.fn();
        const result = await controller.triggerWorkIndexBackfill({ baseUrl, delayMs: 0, rememberRestriction });
        expect(result).toMatchObject({ total: 2, completed: 0, blocked: false, timedOut: true });
        expect(moviePage).toHaveBeenCalledTimes(2);
        expect(rememberRestriction).not.toHaveBeenCalled();
        expect(status.text).toHaveBeenLastCalledWith(expect.stringContaining("超时"));
        expect((await state.getActressWorkIndex()).actors.a).toMatchObject({ works: ["OLD-101"], nextUrl: pageLink(2), nextPage: 2, backfilled: false });
        scope.dispose();
    });

    it.each(["RATE_LIMITED", "CF_BLOCKED", "abort"])("commits each backfill page and resumes after %s", async reason => {
        const caller = new LifecycleScope("dialog");
        const moviePage = vi.fn()
            .mockResolvedValueOnce(actorPage(["OLD-101"], 2))
            .mockImplementationOnce(async () => {
                if (reason === "abort") { caller.dispose(); return actorPage(["UNSAVED-003"]); }
                throw new JhsError(reason, "paused");
            })
            .mockResolvedValueOnce(actorPage(["OLD-102"]));
        const { controller, state, scope, events, status, backgroundWork } = workIndexFixture(moviePage);
        const result = await controller.triggerWorkIndexBackfill({ baseUrl, delayMs: 0, scope: caller });
        if (reason === "abort") expect(result).toBeNull();
        else {
            expect(result).toMatchObject({ completed: 0, blocked: true });
            expect(status.text).toHaveBeenLastCalledWith(expect.stringContaining("已保存进度"));
        }
        expect((await state.getActressWorkIndex()).actors.a).toMatchObject({ works: ["OLD-101"], nextUrl: pageLink(2), nextPage: 2, backfilled: false });
        expect(events.emit).toHaveBeenCalledWith("actress-changed", { reason: "favorite-work-index-backfill" });
        await expect(controller.triggerWorkIndexBackfill({ baseUrl, delayMs: 0 })).resolves.toMatchObject({ completed: 1, blocked: false });
        expect(moviePage.mock.lastCall[2]).toMatchObject({ pageUrl: pageLink(2), page: 2 });
        expect(backgroundWork.waitForTurn).toHaveBeenCalledTimes(3);
        expect((await state.getActressWorkIndex()).actors.a).toMatchObject({ works: ["OLD-101", "OLD-102"], nextUrl: null, backfilled: true });
        expect((await state.getFavoriteActressList())[0].newVideoList).toEqual(["INBOX-001"]);
        caller.dispose();
        scope.dispose();
    });

    it("counts an unavailable source separately from work aborted by network blocking", async () => {
        const state = { getFavoriteActressList: async () => [{ starId: "a" }, { starId: "b" }, { starId: "c" }], getBlacklistCarList: async () => [] };
        const unavailable = Object.assign(new Error("missing"), { code: "NOT_FOUND" });
        const blocked = Object.assign(new Error("blocked"), { code: "CF_BLOCKED" });
        const movies = vi.fn().mockRejectedValueOnce(unavailable).mockRejectedValueOnce(blocked);
        const controller = new NewVideoScanController({ state, readTitleKeywords: async () => [], actressInfo: { movies }, onNewItems() {} });
        await expect(controller.scanActresses({ ...scanOptions, isNetworkBlocked: error => error === blocked }))
            .resolves.toMatchObject({ unavailable: 1, networkFailed: 1, aborted: 1, fatal: true });
    });

    it.each(["rejected request", "disposed scope"])("treats %s as cancellation before classifying a network failure", async cause => {
        const state = { getFavoriteActressList: async () => [{ starId: "a" }], getBlacklistCarList: async () => [], updateFavoriteActress: vi.fn() };
        const scope = new LifecycleScope("cancel-scan"), isNetworkBlocked = vi.fn(() => true);
        const movies = vi.fn(async () => {
            if (cause === "rejected request") throw Object.assign(new Error("aborted"), { code: "ABORTED" });
            scope.dispose();
            return [];
        });
        const controller = new NewVideoScanController({ state, scope, readTitleKeywords: async () => [], actressInfo: { movies }, onNewItems() {} });
        await expect(controller.scanActresses({ ...scanOptions, isNetworkBlocked })).rejects.toMatchObject({ code: "ABORTED" });
        expect(isNetworkBlocked).not.toHaveBeenCalled();
        expect(state.updateFavoriteActress).not.toHaveBeenCalled();
        scope.dispose();
    });

    it("keeps an already queued work after it is saved when queue decisions are independent", async () => {
        const state = {
            getCarMap: async () => new Map([["ABC-123", {}], ["ABC-456", {}]]),
            getNewVideoDecisions: async () => ({}),
            getFavoriteActressList: async () => [{ starId: "actor", newVideoList: ["ABC-123"] }],
            updateFavoriteActress: vi.fn(async () => true),
        };
        const controller = new NewVideoScanController({
            state, preserveNewVideo: true, getTimestamp: () => "2026-11-21", onNewItems: vi.fn(),
        });
        await expect(controller.parseActorMovies([{ carNum: "ABC-123" }, { carNum: "ABC-456" }], "actor", "Actor", [], new Set())).resolves.toBe(0);
        expect(state.updateFavoriteActress.mock.lastCall[0].newVideoList.map(item => item.carNum)).toEqual(["ABC-123"]);
    });

    it("does not wait for another background permit after its final actor completed", async () => {
        const state = { getFavoriteActressList: async () => [{ starId: "a1", name: "Actor" }], getBlacklistCarList: async () => [], updateFavoriteActress: async () => true };
        let permits = 0;
        const controller = new NewVideoScanController({ state, readTitleKeywords: async () => [], actressInfo: { movies: async () => [] }, scope: {}, getTimestamp: () => "2026-10-24", onNewItems() {}, backgroundWork: { waitForTurn: async () => { if (++permits > 1) throw new Error("empty batch requested a permit"); } } });
        await expect(controller.scanActresses({ baseUrl: "https://javdb.com", concurrency: 1, sleepMs: 0, intervalHours: 12, ruleHours: 8760, force: false, isUnnecessaryCheck: () => false, isNetworkBlocked: () => false, sleep: async () => {} })).resolves.toMatchObject({ success: 1 });
        expect(permits).toBe(1);
    });

    it("filters persisted candidates and reports only undiscovered, non-dismissed works", async () => {
        const carMap = new Map([["SEEN-004", { carNum: "SEEN-004" }]]);
        const state = {
            getCarMap: vi.fn(async () => carMap),
            getNewVideoDecisions: vi.fn(async () => ({ "DISMISSED-005": { action: "dismissed" } })),
            updateFavoriteActress: vi.fn(async () => true),
        };
        const onNewItems = vi.fn(), controller = new NewVideoScanController({ state, getTimestamp: () => "2026-09-27 15:00:00", onNewItems });
        const items = [
            { carNum: "ABC-123", title: "New release", publishTime: "2026-09-20", score: "4.5", voteCount: "22", url: "/v/abc-123" },
            { carNum: "BLOCK-002", title: "Blocked", publishTime: "2026-09-22" },
            { carNum: "FILTER-003", title: "Special keyword", publishTime: "2026-09-23" },
            { carNum: "SEEN-004", title: "Already known", publishTime: "2026-09-24" },
            { carNum: "DISMISSED-005", title: "Dismissed", publishTime: "2026-09-25" },
        ];

        await expect(controller.parseActorMovies(items, "actor-1", "Actor One", ["keyword"], new Set(["BLOCK-002"]))).resolves.toBe(1);
        expect(state.updateFavoriteActress).toHaveBeenCalledWith({
            starId: "actor-1", lastCheckTime: "2026-09-27 15:00:00", lastPublishTime: "2026-09-25",
            newVideoList: [
                { carNum: "ABC-123", coverUrl: "", title: "New release", publishTime: "2026-09-20", score: 4.5, voteCount: 22, url: "/v/abc-123" },
                { carNum: "DISMISSED-005", coverUrl: "", title: "Dismissed", publishTime: "2026-09-25", score: 0, voteCount: 0, url: "" },
            ],
        }, { scan: true });
        expect(onNewItems).toHaveBeenCalledWith("Actor One", 1);
    });

    it("clears a previously stored list when the actor has no works", async () => {
        const state = { updateFavoriteActress: vi.fn(async () => true) };
        const controller = new NewVideoScanController({ state, getTimestamp: () => "2026-09-27 15:00:00", onNewItems: vi.fn() });

        await expect(controller.parseActorMovies([], "actor-1", "Actor One", [], new Set())).resolves.toBe(0);
        expect(state.updateFavoriteActress).toHaveBeenCalledWith({ starId: "actor-1", lastCheckTime: "2026-09-27 15:00:00", newVideoList: [] }, { scan: true });
    });

    it.each([[[]], [[{ carNum: "ABC-123", title: "New release" }]]])("does not report new work when another tab removed the actor before persistence: %j", async items => {
        const state = {
            getCarMap: vi.fn(async () => new Map()), getNewVideoDecisions: vi.fn(async () => ({})),
            updateFavoriteActress: vi.fn(async () => false),
        };
        const onNewItems = vi.fn();
        const controller = new NewVideoScanController({ state, getTimestamp: () => "2026-09-29", onNewItems });

        await expect(controller.parseActorMovies(items, "removed", "Removed Actor", [], new Set())).rejects.toThrow("演员记录已不存在");
        expect(state.updateFavoriteActress).toHaveBeenCalledOnce();
        expect(onNewItems).not.toHaveBeenCalled();
    });

    it("counts a concurrent actor removal as a failed save instead of a successful scan", async () => {
        const state = {
            getFavoriteActressList: vi.fn(async () => [{ starId: "removed", name: "Removed Actor", lastPublishTime: "2026-09-22" }]),
            getBlacklistCarList: vi.fn(async () => []), getCarMap: vi.fn(async () => new Map()),
            getNewVideoDecisions: vi.fn(async () => ({})), updateFavoriteActress: vi.fn(async () => false),
        };
        const controller = new NewVideoScanController({
            state, readTitleKeywords: vi.fn(async () => []),
            actressInfo: { movies: vi.fn(async () => [{ carNum: "ABC-123" }]) }, scope: {},
            logger: { html: vi.fn(), error: vi.fn(), warn: vi.fn() }, getTimestamp: () => "2026-09-29", onNewItems: vi.fn(),
        });

        const result = await controller.scanActresses({
            baseUrl: "https://javdb.com", concurrency: 1, sleepMs: 0, intervalHours: 12, ruleHours: 8760, force: true,
            isUnnecessaryCheck: () => false, isNetworkBlocked: () => false, sleep: async () => {},
        });
        expect(result).toMatchObject({ success: 0, parseFailed: 1, networkFailed: 0 });
    });

    it("does not write a scan result after the controller is disposed during reads", async () => {
        let resolveCarMap;
        const state = {
            getCarMap: () => new Promise((resolve) => { resolveCarMap = resolve; }),
            getNewVideoDecisions: async () => ({}),
            updateFavoriteActress: vi.fn(),
        };
        const controller = new NewVideoScanController({ state, getTimestamp: () => "2026-09-27", onNewItems: vi.fn() });
        const pending = controller.parseActorMovies([{ carNum: "ABC-123" }], "actor-1", "Actor One", [], new Set());
        controller.dispose();
        resolveCarMap(new Map());

        await expect(pending).rejects.toMatchObject({ name: "AbortError" });
        expect(state.updateFavoriteActress).not.toHaveBeenCalled();
    });

    it.each([
        [[], 0], [[{ carNum: "ABC-001" }], 1],
    ])("keeps a committed actor scan when the feature closes during the storage write: %j", async (items, count) => {
        let finishWrite;
        const state = {
            getCarMap: async () => new Map(), getNewVideoDecisions: async () => ({}),
            updateFavoriteActress: vi.fn(() => new Promise(resolve => { finishWrite = resolve; })),
        };
        const onNewItems = vi.fn();
        const controller = new NewVideoScanController({ state, getTimestamp: () => "2026-09-29", onNewItems });
        const pending = controller.parseActorMovies(items, "actor", "Actor", [], new Set());
        await vi.waitFor(() => expect(finishWrite).toBeTypeOf("function"));
        controller.dispose();
        finishWrite(true);

        await expect(pending).resolves.toBe(count);
        expect(state.updateFavoriteActress).toHaveBeenCalledOnce();
        expect(onNewItems).not.toHaveBeenCalled();
    });

    it("owns actor ordering, interval and stopped filters, concurrent fetches, and result writes", async () => {
        const state = {
            getFavoriteActressList: vi.fn(async () => [
                { starId: "old", name: "Old", lastPublishTime: "2010-01-01", newVideoList: Array(99).fill({}) },
                { starId: "interval", name: "Interval", lastPublishTime: "2026-09-20", lastCheckTime: "recent", newVideoList: Array(10).fill({}) },
                { starId: "secondary", name: "Secondary", lastPublishTime: "2026-09-21", newVideoList: [{}] },
                { starId: "primary", name: "Primary", lastPublishTime: "2026-09-22", newVideoList: [{}, {}] },
            ]),
            getBlacklistCarList: vi.fn(async () => [{ carNum: "BLOCK-001" }]),
            getCarMap: vi.fn(async () => new Map()), getNewVideoDecisions: vi.fn(async () => ({})),
            updateFavoriteActress: vi.fn(async () => true),
        };
        const requested = [], actressInfo = { movies: vi.fn(async (_provider, { actorId }) => {
            requested.push(actorId);
            return [{ carNum: `${actorId}-001` }, { carNum: "BLOCK-001" }];
        }) };
        const logger = { html: vi.fn(), error: vi.fn(), warn: vi.fn() }, sleep = vi.fn(async () => {});
        const controller = new NewVideoScanController({
            state, readTitleKeywords: vi.fn(async () => []), actressInfo, scope: {}, logger,
            getTimestamp: () => "2026-09-27 15:00:00", onNewItems: vi.fn(),
        });

        const result = await controller.scanActresses({
            baseUrl: "https://javdb.com", concurrency: 1, sleepMs: 0, intervalHours: 12, ruleHours: 8760, force: false,
            isUnnecessaryCheck: (_date, interval) => interval === 12,
            isNetworkBlocked: () => false, sleep,
        });

        expect(requested).toEqual(["primary", "secondary"]);
        expect(result).toMatchObject({ actressCount: 4, eligibleCount: 2, success: 2, skippedInterval: 1, skippedStopped: 1, networkFailed: 0, parseFailed: 0 });
        expect(state.getBlacklistCarList).toHaveBeenCalledOnce();
        expect(state.updateFavoriteActress).toHaveBeenCalledTimes(2);
        expect(state.updateFavoriteActress).toHaveBeenCalledWith(expect.objectContaining({ starId: "primary", newVideoList: [expect.objectContaining({ carNum: "primary-001" })] }), { scan: true });
        expect(sleep).toHaveBeenCalledWith(0);
    });

    it("stops claiming actors after a blocked request and reports the unstarted remainder", async () => {
        const state = {
            getFavoriteActressList: vi.fn(async () => [
                { starId: "one", lastPublishTime: "2026-09-22" },
                { starId: "two", lastPublishTime: "2026-09-21" },
                { starId: "three", lastPublishTime: "2026-09-20" },
            ]),
            getBlacklistCarList: vi.fn(async () => []), getCarMap: vi.fn(async () => new Map()),
            getNewVideoDecisions: vi.fn(async () => ({})), updateFavoriteActress: vi.fn(),
        };
        const blocked = Object.assign(new Error("blocked"), { code: "CF_BLOCKED" });
        const actressInfo = { movies: vi.fn(async () => { throw blocked; }) };
        const controller = new NewVideoScanController({
            state, readTitleKeywords: vi.fn(async () => []), actressInfo, scope: {},
            logger: { html: vi.fn(), error: vi.fn(), warn: vi.fn() }, getTimestamp: () => "2026-09-27",
            onNewItems: vi.fn(),
        });

        const result = await controller.scanActresses({
            baseUrl: "https://javdb.com", concurrency: 1, sleepMs: 0, intervalHours: 12, ruleHours: 8760, force: true,
            isUnnecessaryCheck: () => false, isNetworkBlocked: error => error?.code === "CF_BLOCKED", sleep: async () => {},
        });

        expect(actressInfo.movies).toHaveBeenCalledOnce();
        expect(result).toMatchObject({ fatal: true, networkFailed: 1, aborted: 2, blockedError: blocked });
    });

    it("routes manual single-actress rechecks through injected services and keeps the record schema", async () => {
        const scope = {}, state = {
            getBlacklistCarList: vi.fn(async () => [{ carNum: "BLOCK-001" }]),
            getCarMap: vi.fn(async () => new Map()), getNewVideoDecisions: vi.fn(async () => ({})),
            updateFavoriteActress: vi.fn(async () => true),
        };
        const actressInfo = { movies: vi.fn(async () => [{ carNum: "ACTOR-001", title: "Synthetic title" }]) };
        const readTitleKeywords = vi.fn(async () => []), onActorStart = vi.fn();
        const controller = new NewVideoScanController({
            state, readTitleKeywords, actressInfo, scope, logger: { warn: vi.fn() },
            getTimestamp: () => "2026-09-27 15:00:00", onNewItems: vi.fn(),
        });

        await expect(controller.scanActress({ starId: "actor-1", name: "Actor One" }, { baseUrl: "https://javdb.com", onActorStart })).resolves.toBe(1);
        expect(onActorStart).toHaveBeenCalledWith({ starId: "actor-1", name: "Actor One" }, "https://javdb.com/actors/actor-1?t=d");
        expect(actressInfo.movies).toHaveBeenCalledWith("javdb", { actorId: "actor-1", baseUrl: "https://javdb.com" }, { scope, ttlMs: 0 });
        expect(state.updateFavoriteActress).toHaveBeenCalledWith({
            starId: "actor-1", lastCheckTime: "2026-09-27 15:00:00", lastPublishTime: null,
            newVideoList: [{ carNum: "ACTOR-001", coverUrl: "", title: "Synthetic title", publishTime: "", score: 0, voteCount: 0, url: "" }],
        }, { scan: true });
    });

    it("keeps migrated works through manual and scheduled scans, sync, and an in-flight removal", async () => {
        const favoriteActresses = [
            { starId: "old", name: "Actor", newVideoList: ["OLD-001", "AMBIGUOUS", { carNum: "LIVE-003", title: "Old title" }] },
            { starId: "new", name: "Actor", newVideoList: ["TARGET-002"] },
            { starId: "normal", name: "Other", newVideoList: ["NORMAL-004"] },
        ];
        const values = new Map([["favorite_actresses", favoriteActresses]]);
        const storage = storageFromForage({
            getItem: async key => structuredClone(values.get(key) ?? null),
            setItem: async (key, value) => values.set(key, value),
        }, memoryAtomicStorage(values));
        const state = new StateService(storage, {});
        vi.stubGlobal("utils", { getNowStr: () => "2026-11-18 10:00:00" });
        try {
            const { actress } = await state.rebindFavoriteActress({ fromStarId: "old", toStarId: "new" });
            const movies = vi.fn(async () => [{ carNum: "LIVE-003", title: "Updated title" }]);
            const controller = new NewVideoScanController({
                state, readTitleKeywords: async () => [], actressInfo: { movies },
                scope: new LifecycleScope("rebind-scan"), getTimestamp: utils.getNowStr, onNewItems: vi.fn(),
            });
            await controller.scanActress(actress, { baseUrl: "https://javdb.com" });
            const getActors = () => values.get("favorite_actresses");
            const getVideos = () => getActors().find(actor => actor.starId === "new").newVideoList;
            expect(getVideos()).toEqual([
                expect.objectContaining({ carNum: "LIVE-003", title: "Updated title", retainedAfterRebind: true }),
                { carNum: "OLD-001", retainedAfterRebind: true },
                { carNum: "AMBIGUOUS", retainedAfterRebind: true },
            ]);

            const replica = "aa4bd732-dfaa-4dfa-8e17-6dec447c1dfe";
            const backup = normalizePortableData({ data_version: 4, favorite_actresses: getActors() }).data;
            const { model } = versionSyncDiff(emptySyncModel(), {}, projectSyncData(backup), [1, replica]);
            values.set("favorite_actresses", materializeSyncData(validateSyncState(model), backup).favorite_actresses);
            values.set("new_video_decisions", { "OLD-001": { action: "dismissed" }, "NORMAL-004": { action: "dismissed" } });
            movies.mockResolvedValueOnce([{ carNum: "NORMAL-004" }]);
            const normal = getActors().find(actor => actor.starId === "normal");
            await controller.scanActress(normal, { baseUrl: "https://javdb.com" });
            expect(getActors().find(actor => actor.starId === "normal").newVideoList)
                .toEqual([expect.objectContaining({ carNum: "NORMAL-004" })]);

            movies.mockResolvedValue([]);
            await controller.scanActresses({
                baseUrl: "https://javdb.com", concurrency: 1, sleepMs: 0, intervalHours: 12,
                ruleHours: 8760, force: true, isUnnecessaryCheck: () => false,
                isNetworkBlocked: () => false, sleep: async () => {},
            });
            expect(getVideos().map(movie => movie.carNum).sort()).toEqual(["AMBIGUOUS", "LIVE-003", "OLD-001"]);
            expect(getActors().find(actor => actor.starId === "normal").newVideoList).toEqual([]);

            let finishFetch;
            movies.mockImplementationOnce(() => new Promise(resolve => { finishFetch = resolve; }));
            const scanning = controller.scanActress(actress, { baseUrl: "https://javdb.com" });
            await vi.waitFor(() => expect(finishFetch).toBeTypeOf("function"));
            await state.updateFavoriteActress({ starId: "new", newVideoList: getVideos().filter(movie => movie.carNum !== "OLD-001") });
            finishFetch([{ carNum: "OLD-001", title: "Still on the server" }]);
            await scanning;
            expect(getVideos().map(movie => movie.carNum).sort()).toEqual(["AMBIGUOUS", "LIVE-003"]);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("syncs every collection page before writing the merged actress list", async () => {
        const state = { addFavoriteActressList: vi.fn(async () => true) };
        const fetched = [];
        const actressInfo = { collection: vi.fn(async (_provider, { pageUrl }) => {
            fetched.push(pageUrl);
            expect(state.addFavoriteActressList).not.toHaveBeenCalled();
            return pageUrl.includes("page=2")
                ? { state: "valid", actors: [{ starId: "actor-2", name: "Actor Two" }], nextUrl: null, isEmpty: false }
                : { state: "valid", actors: [{ starId: "actor-1", name: "Actor One" }], nextUrl: "/users/collection_actors?page=2", isEmpty: false };
        }) };
        const controller = new NewVideoScanController({ state, actressInfo, scope: {}, logger: {}, getTimestamp: () => "2026-09-27", onNewItems: vi.fn() });

        await expect(controller.syncFavoriteActresses({ baseUrl: "https://javdb.com", startUrl: "https://javdb.com/users/collection_actors" }))
            .resolves.toEqual({ actors: [{ starId: "actor-1", name: "Actor One" }, { starId: "actor-2", name: "Actor Two" }], pages: 2 });
        expect(fetched).toEqual([
            "https://javdb.com/users/collection_actors",
            "https://javdb.com/users/collection_actors?page=2",
        ]);
        expect(state.addFavoriteActressList).toHaveBeenCalledOnce();
        expect(state.addFavoriteActressList).toHaveBeenCalledWith([
            { starId: "actor-1", name: "Actor One" }, { starId: "actor-2", name: "Actor Two" },
        ]);
    });

    it.each([
        ["empty page with a next link", (_url) => ({ state: "valid", actors: [], nextUrl: "?page=2", isEmpty: true })],
        ["invalid page state", (_url) => ({ state: "invalid", actors: [], nextUrl: null, isEmpty: false })],
        ["cross-path pagination", (_url) => ({ state: "valid", actors: [{ starId: "uncommitted" }], nextUrl: "/actors/other", isEmpty: false })],
        ["pagination cycle", (url) => ({ state: "valid", actors: [{ starId: "uncommitted" }], nextUrl: url, isEmpty: false })],
    ])("does not commit a partial actress list after %s", async (_label, makePage) => {
        const state = { addFavoriteActressList: vi.fn(async () => true) };
        const actressInfo = { collection: vi.fn(async (_provider, { pageUrl }) => makePage(pageUrl)) };
        const controller = new NewVideoScanController({ state, actressInfo, scope: {}, logger: {}, getTimestamp: () => "2026-09-27", onNewItems: vi.fn() });

        await expect(controller.syncFavoriteActresses({ baseUrl: "https://javdb.com", startUrl: "https://javdb.com/users/collection_actors" }))
            .rejects.toMatchObject({ _taskParse: true });
        expect(state.addFavoriteActressList).not.toHaveBeenCalled();
    });

    it("stops collection pagination at 200 pages without committing", async () => {
        const state = { addFavoriteActressList: vi.fn() };
        const actressInfo = { collection: vi.fn(async (_provider, { pageUrl }) => {
            const current = Number(new URL(pageUrl).searchParams.get("page") || 1);
            return { state: "valid", actors: [{ starId: `actor-${current}` }], nextUrl: `?page=${current + 1}`, isEmpty: false };
        }) };
        const controller = new NewVideoScanController({ state, actressInfo, scope: {}, logger: {}, getTimestamp: () => "2026-09-27", onNewItems: vi.fn() });

        await expect(controller.syncFavoriteActresses({ baseUrl: "https://javdb.com", startUrl: "https://javdb.com/users/collection_actors" }))
            .rejects.toMatchObject({ _taskParse: true, message: "收藏演员分页超过 200 页" });
        expect(actressInfo.collection).toHaveBeenCalledTimes(200);
        expect(state.addFavoriteActressList).not.toHaveBeenCalled();
    });

    it("classifies collection request failures for the existing retry result", async () => {
        const state = { addFavoriteActressList: vi.fn() };
        const networkError = Object.assign(new Error("offline"), { code: "TIMEOUT" });
        const actressInfo = { collection: vi.fn(async () => { throw networkError; }) };
        const controller = new NewVideoScanController({ state, actressInfo, scope: {}, logger: {}, getTimestamp: () => "2026-09-27", onNewItems: vi.fn() });

        await expect(controller.syncFavoriteActresses({ baseUrl: "https://javdb.com", startUrl: "https://javdb.com/users/collection_actors" }))
            .rejects.toMatchObject({ _taskNetwork: true, code: "TIMEOUT" });
        expect(state.addFavoriteActressList).not.toHaveBeenCalled();
    });

    it("does not commit a collection response that returns after the Feature closes", async () => {
        let resolvePage;
        const state = { addFavoriteActressList: vi.fn() };
        const actressInfo = { collection: () => new Promise((resolve) => { resolvePage = resolve; }) };
        const controller = new NewVideoScanController({ state, actressInfo, scope: {}, logger: {}, getTimestamp: () => "2026-09-27", onNewItems: vi.fn() });
        const pending = controller.syncFavoriteActresses({ baseUrl: "https://javdb.com", startUrl: "https://javdb.com/users/collection_actors" });
        await vi.waitFor(() => expect(resolvePage).toBeTypeOf("function"));
        controller.dispose();
        resolvePage({ state: "valid", actors: [{ starId: "late-actor" }], nextUrl: null, isEmpty: false });

        await expect(pending).rejects.toMatchObject({ name: "AbortError" });
        expect(state.addFavoriteActressList).not.toHaveBeenCalled();
    });

    it("keeps a committed collection sync when the feature closes during the storage write", async () => {
        let finishWrite;
        const state = { addFavoriteActressList: vi.fn(() => new Promise(resolve => { finishWrite = resolve; })) };
        const actressInfo = { collection: vi.fn(async () => ({ state: "valid", actors: [{ starId: "actor" }], nextUrl: null, isEmpty: false })) };
        const controller = new NewVideoScanController({ state, actressInfo, scope: {}, logger: {}, getTimestamp: () => "2026-09-29" });
        const pending = controller.syncFavoriteActresses({ baseUrl: "https://javdb.com", startUrl: "https://javdb.com/users/collection_actors" });
        await vi.waitFor(() => expect(finishWrite).toBeTypeOf("function"));
        controller.dispose();
        finishWrite(true);

        await expect(pending).resolves.toEqual({ actors: [{ starId: "actor" }], pages: 1 });
        expect(state.addFavoriteActressList).toHaveBeenCalledOnce();
    });

    it("keeps a committed actress result when the optional count notification fails", async () => {
        const state = { getCarMap: vi.fn(async () => new Map()), getNewVideoDecisions: vi.fn(async () => ({})), updateFavoriteActress: vi.fn(async () => true) };
        const logger = { warn: vi.fn() }, controller = new NewVideoScanController({
            state, readTitleKeywords: async () => [], actressInfo: {}, scope: {}, logger, getTimestamp: () => "2026-09-27", onNewItems: () => { throw new Error("toast failed"); },
        });

        await expect(controller.parseActorMovies([{ carNum: "ABC-001" }], "actor", "Actor", [], new Set())).resolves.toBe(1);
        expect(state.updateFavoriteActress).toHaveBeenCalledOnce();
        expect(logger.warn).toHaveBeenCalledOnce();
    });

    it("does not turn a saved scan into a failure when both the count notification and its warning fail", async () => {
        const state = { getCarMap: vi.fn(async () => new Map()), getNewVideoDecisions: vi.fn(async () => ({})), updateFavoriteActress: vi.fn(async () => true) };
        const logger = { warn: vi.fn(() => deliverFeedback(() => { throw new Error("logger unavailable"); })) };
        const controller = new NewVideoScanController({
            state, logger, getTimestamp: () => "2026-09-29", onNewItems: () => { throw new Error("toast unavailable"); },
        });

        await expect(controller.parseActorMovies([{ carNum: "ABC-001" }], "actor", "Actor", [], new Set())).resolves.toBe(1);
        expect(state.updateFavoriteActress).toHaveBeenCalledOnce();
        expect(logger.warn).toHaveBeenCalledOnce();
    });
});

describe("favorite actress profile backfill", () => {
    function profile(name, height = "160cm") {
        return { url: new URL("/wiki/" + name, "https://ja.wikipedia.org").href, height, matchedName: name };
    }
    function createBackfill(actresses, { initial, beforeWrite, lookup = async ([name]) => ({ info: profile(name), matchedName: name }) } = {}) {
        const data = new Map([["favorite_actresses", actresses]]);
        if (initial) data.set(ACTRESS_PROFILE_BACKFILL_KEY, initial);
        const storage = storageFromForage({ getItem: async key => data.get(key) ?? null }, memoryAtomicStorage(data, { beforeWrite }));
        const state = new StateService(storage, {}, new StorageMutationCoordinator({ lockManager: null }), { actorClock: () => "2026-11-25 12:00:00" });
        const lookupAny = vi.fn(lookup);
        const logger = { warn: vi.fn() };
        const controller = (scope = new LifecycleScope("test:backfill")) => new NewVideoScanController({
            state, scope, logger, actressInfo: { lookupAny }, getTimestamp: () => "",
            onNewItems: () => {},
        });
        return { data, state, controller, lookupAny };
    }
    const actresses = (...names) => names.map(name => ({ starId: name.toLowerCase(), name }));

    it("respects positive and negative cooldowns, preserves unchanged profiles, and prunes removed actors", async () => {
        const records = actresses("Recent", "Missing", "Same", "Kept", "New");
        for (const index of [0, 2, 3]) {
            const saved = profile(records[index].name);
            Object.assign(records[index], { actressProfile: saved, actressProfileVerifiedUrl: saved.url });
        }
        const now = CACHE_TTL.actressInfoNegative + 1500;
        const writes = [];
        const h = createBackfill(records, {
            initial: { ...createActressProfileBackfillState(), initialized: true, entries: { recent: 1000, missing: now - 100, removed: 500 } },
            beforeWrite: async key => writes.push(key),
            lookup: async ([name]) => name === "Kept" ? null : { info: profile(name), matchedName: name },
        });
        const onProgress = vi.fn();
        const ctrl = h.controller();
        const summary = await ctrl.backfillFavoriteProfiles({ now, delayMs: 0, onProgress });
        expect(summary).toEqual({ total: 3, updated: 1, unchanged: 2, failed: 0, rateLimited: 0 });
        expect(h.lookupAny.mock.calls.map(([names]) => names[0])).toEqual(["Same", "Kept", "New"]);
        expect(onProgress).toHaveBeenCalledTimes(3);
        expect(writes).toContain("favorite_actresses");
        expect(h.data.get("favorite_actresses")).toEqual([
            ...records.slice(0, 4), expect.objectContaining({
                starId: "new", actressProfile: expect.objectContaining(profile("New")), actressProfileVerifiedUrl: profile("New").url,
            }),
        ]);
        expect((await h.state.getActressProfileBackfillState()).entries).toEqual({
            recent: 1000, missing: now - 100, same: now, kept: now, new: now,
        });
        writes.length = 0;
        await ctrl.backfillFavoriteProfiles({ now: now + 1, starIds: ["same"], force: true, refresh: true, delayMs: 0 });
        expect(writes).toEqual([ACTRESS_PROFILE_BACKFILL_KEY]);
        expect(h.lookupAny).toHaveBeenLastCalledWith(["Same"], { scope: ctrl.scope, refresh: true });
    });

    it("keeps the first sweep pending after targeted success and resumes after a committed batch and cancellation", async () => {
        const scope = new LifecycleScope("test:closed-page");
        let interrupt = true;
        const h = createBackfill(actresses("Alice", "Bella", "Cara"), {
            lookup: async ([name], { scope: requestScope }) => {
                if (name === "Cara" && interrupt) {
                    scope.dispose();
                    throw requestScope.signal.reason;
                }
                return { info: profile(name), matchedName: name };
            },
        });
        await h.controller().backfillFavoriteProfiles({ now: 1000, starIds: ["alice"], force: true, delayMs: 0 });
        expect(await h.controller().needsProfileBackfillInit()).toBe(true);
        await expect(h.controller(scope).backfillFavoriteProfiles({
            now: 2000, concurrency: 1, commitBatchSize: 1, delayMs: 0,
        })).rejects.toMatchObject({ name: "AbortError" });
        expect(await h.state.getActressProfileBackfillState()).toMatchObject({
            initialized: false, entries: { alice: 1000, bella: 2000 },
        });
        interrupt = false;
        h.lookupAny.mockClear();
        const reopened = h.controller();
        expect(await reopened.needsProfileBackfillInit()).toBe(true);
        await reopened.backfillFavoriteProfiles({ now: 3000, delayMs: 0 });
        expect(h.lookupAny).toHaveBeenCalledExactlyOnceWith(["Cara"], { scope: reopened.scope });
        expect(await h.state.getActressProfileBackfillState()).toMatchObject({
            initialized: true, entries: { alice: 1000, bella: 2000, cara: 3000 },
        });
    });

    it.each([
        ["a fresh ledger", undefined],
        ["a legacy ledger", { schema: 3, entries: { obsolete: 1000 } }],
    ])("marks an empty untargeted run complete with %s", async (_label, initial) => {
        const h = createBackfill([], { initial });
        const ctrl = h.controller();
        const write = vi.spyOn(h.state, "batchUpdateFavoriteActressProfiles");
        expect(await ctrl.needsProfileBackfillInit()).toBe(true);
        await ctrl.backfillFavoriteProfiles({ starIds: ["missing"] });
        expect(await ctrl.needsProfileBackfillInit()).toBe(true);
        await expect(ctrl.backfillFavoriteProfiles()).resolves.toMatchObject({ total: 0 });
        expect(h.lookupAny).not.toHaveBeenCalled();
        expect(write).toHaveBeenLastCalledWith([], expect.objectContaining({ completeInitialRun: true }));
        expect(await h.state.getActressProfileBackfillState()).toMatchObject({ initialized: true, entries: {} });
        expect(await ctrl.needsProfileBackfillInit()).toBe(false);
    });

    it("leaves the initial run pending when every lookup fails and completes after a successful retry", async () => {
        const h = createBackfill(actresses("Alice", "Bella"), { lookup: async () => { throw new Error("temporarily unavailable"); } });
        const controller = h.controller();
        await expect(controller.backfillFavoriteProfiles({ delayMs: 0 })).resolves.toMatchObject({ total: 2, failed: 2 });
        expect(await controller.needsProfileBackfillInit()).toBe(true);
        h.lookupAny.mockResolvedValue(null);
        await expect(controller.backfillFavoriteProfiles({ delayMs: 0 })).resolves.toMatchObject({ total: 2, unchanged: 2, failed: 0 });
        expect(await controller.needsProfileBackfillInit()).toBe(false);
    });

    it("rejects future cooling data before any lookup or mutation", async () => {
        const future = { schema: 5, entries: { other: 1000 } };
        const h = createBackfill(actresses("Alice"), { initial: future });
        await expect(h.controller().backfillFavoriteProfiles()).rejects.toThrow("来自更新版本");
        expect(h.lookupAny).not.toHaveBeenCalled();
        expect(h.data.get(ACTRESS_PROFILE_BACKFILL_KEY)).toEqual(future);
    });

    it("keeps rate-limited sweeps pending and leaves failed actors eligible after a fully attempted sweep", async () => {
        let limited = true;
        const h = createBackfill(actresses("Alice", "Bella", "Cara"), {
            lookup: async ([name]) => {
                if (name === "Bella" && limited) throw Object.assign(new Error("limited"), { code: "RATE_LIMITED" });
                if (name === "Bella") throw new Error("offline");
                return { info: profile(name), matchedName: name };
            },
        });
        const ctrl = h.controller();
        expect(await ctrl.backfillFavoriteProfiles({ now: 1000, concurrency: 1, delayMs: 0 })).toMatchObject({ updated: 1, rateLimited: 1 });
        expect(h.lookupAny).toHaveBeenCalledTimes(2);
        expect(await h.state.getActressProfileBackfillState()).toMatchObject({ initialized: false, entries: { alice: 1000 } });
        limited = false;
        expect(await ctrl.backfillFavoriteProfiles({ now: 2000, delayMs: 0 })).toMatchObject({ total: 2, updated: 1, failed: 1 });
        expect(await h.state.getActressProfileBackfillState()).toMatchObject({ initialized: true, entries: { alice: 1000, cara: 2000 } });
    });

    it("keeps committed batches and rolls the failed actor and its cooldown back together", async () => {
        const h = createBackfill(actresses("Alice", "Bella", "Cara"), {
            beforeWrite: async (key, value) => {
                if (key === "favorite_actresses" && value[1].actressProfile) throw new Error("IndexedDB quota exceeded");
            },
        });
        await expect(h.controller().backfillFavoriteProfiles({ now: 1000, concurrency: 1, commitBatchSize: 1, delayMs: 0 }))
            .rejects.toThrow("IndexedDB quota exceeded");
        expect(h.lookupAny).toHaveBeenCalledTimes(2);
        expect(await h.state.getActressProfileBackfillState()).toMatchObject({ initialized: false, entries: { alice: 1000 } });
        expect(h.data.get("favorite_actresses")).toEqual([
            expect.objectContaining({ actressProfile: expect.objectContaining(profile("Alice")) }),
            { starId: "bella", name: "Bella" },
            { starId: "cara", name: "Cara" },
        ]);
    });

    it("stops concurrent workers from retrying a failed batch", async () => {
        let release;
        const blocked = new Promise(resolve => { release = resolve; });
        const beforeWrite = vi.fn(async () => { throw new Error("write failed"); });
        const h = createBackfill(actresses("Alice", "Bella"), {
            beforeWrite, lookup: async ([name]) => {
                if (name === "Bella") await blocked;
                return { info: profile(name), matchedName: name };
            },
        });
        const running = h.controller().backfillFavoriteProfiles({ delayMs: 0, commitBatchSize: 1 });
        await vi.waitFor(() => expect(beforeWrite).toHaveBeenCalledTimes(1));
        release();
        await expect(running).rejects.toThrow("write failed");
        expect(beforeWrite).toHaveBeenCalledTimes(1);
        expect(h.data.has(ACTRESS_PROFILE_BACKFILL_KEY)).toBe(false);
    });

    it("invalidates only cleared actors, including completed lookups waiting for their batch", async () => {
        let release;
        const blocked = new Promise(resolve => { release = resolve; });
        const h = createBackfill(actresses("Alice", "Bella", "Cara", "Recent"), {
            initial: { ...createActressProfileBackfillState(), entries: { recent: 950 } },
            lookup: async ([name]) => {
                if (name === "Bella") return null;
                if (name === "Cara") await blocked;
                return { info: profile(name), matchedName: name };
            },
        });
        const running = h.controller().backfillFavoriteProfiles({ now: 1000, concurrency: 1, delayMs: 0 });
        await vi.waitFor(() => expect(h.lookupAny).toHaveBeenCalledTimes(3));
        await h.state.clearActressProfileBackfillAttempts(["alice", "bella"]);
        release();
        await expect(running).resolves.toEqual({ total: 3, updated: 1, unchanged: 2, failed: 0, rateLimited: 0 });
        expect(await h.state.getActressProfileBackfillState()).toMatchObject({
            initialized: false, entries: { recent: 950, cara: 1000 },
        });
        expect(Object.keys((await h.state.getActressProfileBackfillState()).entries).sort()).toEqual(["cara", "recent"]);
        expect(h.data.get("favorite_actresses").slice(0, 2)).toEqual(actresses("Alice", "Bella"));
    });
});

describe("actor movie scan write protection", () => {
    it.each([
        ['<div class="movie-list"><div class="movie-card"></div></div>', "PARSE_ERROR", "schema-drift"],
        ['<div class="movie-list"></div>', "PARSE_ERROR", "unconfirmed-empty"],
        ['<form action="/login"></form>', "AUTH_REQUIRED"],
        ['<form action="/users/sign_in"></form>', "AUTH_REQUIRED"],
        ['<div data-need-vip></div>', "VIP_REQUIRED"],
        ["need_vip", "VIP_REQUIRED"],
        [null, "UNAVAILABLE"],
        ["legacy page", "PARSE_ERROR", "unconfirmed-empty"],
    ])("preserves the inbox and timestamp for %s", async (html, code, reason) => {
        const service = new ActressInfoService({ list: () => [] });
        const { controller, state, scope } = workIndexFixture(() => {
            if (html === null) return service.moviePage("javdb", {});
            if (html === "legacy page") return actorPage([]);
            return host.parseActorMoviePage(html, baseUrl);
        });
        await state.updateFavoriteActress({ starId: "a", lastCheckTime: "2026-10-01" });
        const before = structuredClone(await state.getFavoriteActressList());
        const write = vi.spyOn(state, "updateFavoriteActress");
        await expect(controller.scanActress(actor, { baseUrl })).rejects.toMatchObject({ code, ...(reason && { details: { reason } }) });
        expect(write).not.toHaveBeenCalled();
        expect(await state.getFavoriteActressList()).toEqual(before);
        scope.dispose();
    });

    it.each(['<div class="empty-message"></div>', '<div class="movie-list">No movies</div>'])("accepts confirmed empty results for %s", async html => {
        const page = host.parseActorMoviePage(html, baseUrl);
        expect(page).toMatchObject({ state: "confirmed-empty", confirmedEmpty: true, items: [], nextUrl: null });
        const { controller, state, scope } = workIndexFixture(() => page);
        await expect(controller.scanActress(actor, { baseUrl })).resolves.toBe(0);
        expect((await state.getFavoriteActressList())[0].lastCheckTime).toBe("2026-12-01");
        scope.dispose();
    });

    const dom = new JSDOM("", { url: baseUrl });
    const host = new JavDbHostAdapter(dom.window.document, dom.window.location);
    beforeAll(() => vi.stubGlobal("DOMParser", dom.window.DOMParser));
    afterAll(() => { vi.unstubAllGlobals(); dom.window.close(); });
});

describe("fair actor retry scheduling and work-index backfill guard", () => {
    it("rotates past persistently failing or incomplete top-5 actors without altering lastCheckTime", async () => {
        const local = new Map();
        const storage = { getLocal: key => local.get(key) ?? null, setLocal: (key, value) => local.set(key, String(value)) };
        let clock = 1_700_000_000_000;
        const actresses = Array.from({ length: 10 }, (_, i) => ({ starId: `a${i + 1}`, name: `Actor ${i + 1}` }));
        const state = {
            getFavoriteActressList: vi.fn(async () => actresses),
            getBlacklistCarList: vi.fn(async () => []),
            getCarMap: vi.fn(async () => new Map()),
            getNewVideoDecisions: vi.fn(async () => ({})),
            updateFavoriteActress: vi.fn(async update => {
                const target = actresses.find(item => item.starId === update.starId);
                if (target) Object.assign(target, update);
                return true;
            }),
        };
        const movies = vi.fn(async (_provider, { actorId }) => {
            if (["a1", "a2", "a3"].includes(actorId)) throw new JhsError("PARSE_ERROR", "broken page");
            if (["a4", "a5"].includes(actorId)) return [{ carNum: "INVALID", stateEligibility: { eligible: false, reason: "conflicting" } }];
            return [{ carNum: `${actorId.toUpperCase()}-001`, title: "Valid" }];
        });
        const controller = new NewVideoScanController({
            state, readTitleKeywords: async () => [], actressInfo: { movies },
            scope: new LifecycleScope("fair-retry"), logger: { html: vi.fn(), warn: vi.fn(), error: vi.fn() },
            sourceHealth: { storage, clock: () => clock, isDeferred: () => false, clear: vi.fn(), unavailable: vi.fn() },
            getTimestamp: () => new Date(clock).toISOString(), onNewItems: vi.fn(),
        });

        const baseScan = {
            baseUrl, concurrency: 1, sleepMs: 0, batchSize: 5, intervalHours: 12, ruleHours: 8760,
            force: false, storage, isUnnecessaryCheck: () => false, isNetworkBlocked: () => false, sleep: async () => {},
        };

        const batch1 = await controller.scanActresses(baseScan);
        expect(batch1).toMatchObject({ parseFailed: 3, success: 2, remaining: 5 });
        for (const id of ["a1", "a2", "a3", "a4", "a5"]) {
            expect(actresses.find(item => item.starId === id).lastCheckTime).toBeUndefined();
        }
        const savedAttempts = JSON.parse(local.get("jhs_new_video_actor_attempts_v1"));
        expect(savedAttempts.schema).toBe(1);
        expect(Object.keys(savedAttempts.entries)).toHaveLength(5);

        clock += 300_001;
        movies.mockClear();
        const batch2 = await controller.scanActresses(baseScan);
        expect(movies.mock.calls.map(([, ref]) => ref.actorId)).toEqual(["a6", "a7", "a8", "a9", "a10"]);
        expect(batch2).toMatchObject({ success: 5, parseFailed: 0, remaining: 5 });
        for (const id of ["a6", "a7", "a8", "a9", "a10"]) {
            expect(actresses.find(item => item.starId === id).lastCheckTime).toBeDefined();
        }

        // Future schema versions must be rejected instead of overwritten.
        local.set("jhs_new_video_actor_attempts_v1", JSON.stringify({ schema: 2, entries: {} }));
        await expect(controller.scanActresses(baseScan)).rejects.toThrow("更新版本");

        // Corrupt records self-heal to schema 1.
        local.set("jhs_new_video_actor_attempts_v1", "{bad-json");
        expect(controller.readActorAttempts(storage)).toEqual({});
        expect(JSON.parse(local.get("jhs_new_video_actor_attempts_v1"))).toEqual({ schema: 1, entries: {} });
    });

    it("stops concurrent work-index backfill on AUTH_REQUIRED and persists pause state", async () => {
        const local = new Map();
        const storage = { getLocal: key => local.get(key) ?? null, setLocal: (key, value) => local.set(key, String(value)) };
        const values = new Map([
            ["favorite_actresses", [
                { starId: "a1", name: "A1" },
                { starId: "a2", name: "A2" },
                { starId: "a3", name: "A3" },
                { starId: "a4", name: "A4" },
            ]],
        ]);
        const atomicStorage = storageFromForage({
            getItem: async key => structuredClone(values.get(key) ?? null),
            setItem: async (key, value) => values.set(key, value),
        }, memoryAtomicStorage(values));
        const state = new StateService(atomicStorage, {});
        const scope = new LifecycleScope("backfill-auth-test");
        const status = { text: vi.fn() };
        const moviePage = vi.fn()
            .mockRejectedValueOnce(new JhsError("AUTH_REQUIRED", "请先登录"))
            .mockRejectedValueOnce(new JhsError("AUTH_REQUIRED", "请先登录"))
            .mockResolvedValue(actorPage(["NEVER-1"]));
        const controller = new NewVideoScanController({
            state, scope, jquery: () => status,
            readTitleKeywords: async () => [], actressInfo: { moviePage },
            sourceHealth: { storage, clock: () => 1_700_000_000_000 },
            getTimestamp: () => "2026-12-01", onNewItems: vi.fn(),
        });

        const first = await controller.triggerWorkIndexBackfill({ baseUrl, delayMs: 0, concurrency: 2, storage });
        expect(first).toEqual({ total: 4, completed: 0, blocked: true });
        expect(moviePage.mock.calls.length).toBeLessThanOrEqual(2);
        expect(Number(local.get("jhs_javdb_scan_pause_until"))).toBeGreaterThan(1_700_000_000_000);
        expect(local.get("jhs_time_checkNewVideo_next")).toBe(local.get("jhs_javdb_scan_pause_until"));
        expect(status.text).toHaveBeenLastCalledWith(expect.stringContaining("访问受限"));

        // Subsequent backfill while paused makes zero requests.
        moviePage.mockClear();
        const second = await controller.triggerWorkIndexBackfill({ baseUrl, delayMs: 0, storage });
        expect(second).toEqual({ total: 0, completed: 0, blocked: true });
        expect(moviePage).not.toHaveBeenCalled();
        scope.dispose();
    });

    it("blocks work-index backfill immediately when the page contains a JavDB suspension notice", async () => {
        const local = new Map();
        const storage = { getLocal: key => local.get(key) ?? null, setLocal: (key, value) => local.set(key, String(value)) };
        const dom = new JSDOM("<body></body>", { url: baseUrl });
        Object.defineProperty(dom.window.document.body, "innerText", {
            configurable: true,
            value: "您的帳號已被臨時停用，將於 2099-01-01 12:00 (UTC+08:00) 解除",
        });
        const moviePage = vi.fn(async () => actorPage(["NEVER-1"]));
        const controller = new NewVideoScanController({
            state: { getFavoriteActressList: vi.fn(async () => [{ starId: "a1" }]), getActressWorkIndex: vi.fn(async () => ({ schema: 1, actors: {} })) },
            scope: new LifecycleScope("backfill-suspended-dom"),
            window: dom.window,
            sourceHealth: { storage, clock: () => Date.now() },
            readTitleKeywords: async () => [], actressInfo: { moviePage },
            getTimestamp: () => "2026-12-01", onNewItems: vi.fn(),
        });

        const result = await controller.backfillActorWorkIndex({ baseUrl, delayMs: 0, storage });
        expect(result).toEqual({ total: 0, completed: 0, blocked: true });
        expect(moviePage).not.toHaveBeenCalled();
        expect(Number(local.get("jhs_javdb_scan_pause_until"))).toBeGreaterThan(Date.now());
        dom.window.close();
    });
});
