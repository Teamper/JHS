// @ts-check
import { normalizeCarNum, assertMovieStateEligible } from "../core/movie-identity.js";
import { matches115FileName, normalize115Keyword, has115DiscMarker, preview115Rename } from "../core/one-one-five-file-identity.js";

/** @typedef {{ accountId: string | null, carNum: string, stage: number, offset: number, matches: any[] }} MatchContinuation */
/** @typedef {{ matches: any[], complete: boolean, continuation: MatchContinuation | null }} MatchResult */

/** @param {string} carNum */
export function build115SearchKeywords(carNum) {
    const keyword = normalize115Keyword(carNum);
    if (!keyword) return [];
    const tail = keyword.match(/^(?=[A-Z0-9]*[A-Z])[A-Z0-9]+-(\d+)$/)?.[1].replace(/^0+/, "");
    return [...new Set([keyword, keyword.replaceAll("-", ""), ...(tail && tail.length >= 5 ? [tail] : [])])];
}

/** Shared matching for cards, details and account-bound subtitle destinations. */
export class OneOneFiveMatchService {
    /** @param {any} offline */
    constructor(offline) {
        this.offline = offline;
        /** @type {Map<string, {expires: number, accountId: string | null, result: MatchResult}>} */ this.cache = new Map();
        this.generation = 0;
        /** @type {Set<string>} */ this.activeRenames = new Set();
    }

    /** @param {string | undefined} carNum */
    invalidate(carNum) {
        this.generation++;
        return this.cache.delete(normalizeCarNum(carNum) || "");
    }

    clear() { this.cache.clear(); this.generation++; }

    /** Reserve through confirmation and keep the lock until the request settles.
     * @param {{fileId: string, name: string, accountId?: string | null}} file
     * @param {string} nextName @param {any} scope @param {string | null} [expectedAccountId] @param {() => boolean} [canRename]
     */
    reserveRename({ fileId, name, accountId }, nextName, scope, expectedAccountId = accountId, canRename = undefined) {
        if (scope.disposed || this.activeRenames.has(fileId)) return null;
        this.activeRenames.add(fileId);
        let pending = true;
        const releasePending = () => {
            if (pending) this.activeRenames.delete(fileId);
            pending = false;
        };
        const releaseScope = typeof scope.addCleanup === "function" ? scope.addCleanup(releasePending) : null;
        return {
            cancel: () => {
                releasePending();
                releaseScope?.();
            },
            execute: async () => {
                if (!pending) throw new Error("重命名确认已失效");
                pending = false;
                releaseScope?.();
                try {
                    scope.assertActive();
                    const result = await this.offline.renameFile("one115", fileId, nextName, { scope, expectedAccountId, expectedName: name, ...(canRename && { canRename }) });
                    // Automatic verification invalidates its own title before publishing.
                    if (!canRename) this.clear();
                    return result;
                } finally {
                    this.activeRenames.delete(fileId);
                }
            },
        };
    }

    /** Only files from a completed, fully enumerated task are eligible.
     * @param {{videos: {fileId: string, name: string}[], names: Set<string>, namesComplete?: boolean, carNum: string, accountId: string, template: string, title?: string, actors?: string}} input
     * @param {any} scope @param {() => boolean} active */
    async renameVerifiedVideos(input, scope, active) {
        const { videos, names, carNum, accountId, template, title, actors } = input;
        if (!videos.length || !carNum || !accountId || videos.length > 1 && videos.some(file => !has115DiscMarker(file.name, carNum))) {
            return { renameCode: "AMBIGUOUS", renameWarning: true, renameSummary: "文件归属或分卷不明确，已跳过改名" };
        }
        const plan = videos.map(file => {
            const next = preview115Rename(file.name, carNum, { template, title, actors, preserveDisc: true });
            return { file, next, key: next.normalize("NFKC").toLowerCase() };
        });
        if (plan.some(({ file, next }) => has115DiscMarker(file.name, carNum) && !has115DiscMarker(next, carNum))) {
            return { renameCode: "DISC", renameWarning: true, renameSummary: "无法保留分卷号，已跳过改名" };
        }
        if (new Set(plan.map(item => item.key)).size !== plan.length ||
            plan.some(({ file, next, key }) => file.name !== next && names.has(key))) {
            return { renameCode: "COLLISION", renameWarning: true, renameSummary: "存在同名文件，已跳过改名" };
        }
        if (input.namesComplete === false && plan.some(({ file, next }) => file.name !== next)) {
            return { renameCode: "COLLISION_UNVERIFIED", renameWarning: true, renameSummary: "无法完整排查同名文件，已跳过重命名" };
        }
        let renamed = 0;
        for (const { file, next } of plan) {
            if (file.name === next) continue;
            if (!active()) return { renameCode: "DISABLED", renameWarning: true, renameSummary: "设置已变更，已停止改名" };
            const rename = this.reserveRename(file, next, scope, accountId, active);
            if (!rename) return { renameCode: "BUSY", renameWarning: true, renameSummary: "文件正在处理，已停止改名" };
            try {
                await rename.execute();
                renamed++;
            } catch (error) {
                scope.assertActive();
                const accountChanged = ["AUTH_REQUIRED", "LOGIN_REQUIRED"].includes(/** @type {any} */ (error)?.code);
                return { renameCode: accountChanged ? "ACCOUNT_CHANGED" : "UNCONFIRMED", renameWarning: true,
                    renameSummary: `已确认改名 ${renamed} 个，其余结果请在 115 确认` };
            }
        }
        return { renameCode: renamed ? "RENAMED" : "UNCHANGED", renameWarning: false,
            renameSummary: renamed ? `已重命名 ${renamed} 个视频` : "文件名已符合模板" };
    }

    /** @param {string} carNum @param {any} scope */
    async readCache(carNum, scope) {
        const entry = this.cache.get(carNum);
        if (!entry || entry.expires <= Date.now()) return null;
        let identity;
        try {
            // A live search may omit the account. Verify its exact files before reusing that snapshot.
            identity = entry.accountId
                ? await this.offline.getAccountIdentity("one115", { scope })
                : await this.offline.confirmFileAccount("one115", entry.result.matches, { scope });
        } catch {
            scope?.assertActive();
        }
        scope?.assertActive();
        if (this.cache.get(carNum) !== entry || entry.expires <= Date.now()) return null;
        if (!identity || (entry.accountId && entry.accountId !== identity.accountId)) {
            this.cache.delete(carNum);
            return null;
        }
        entry.accountId = identity.accountId;
        const result = structuredClone(entry.result);
        for (const file of result.matches) file.accountId = identity.accountId;
        return result;
    }

    /** @param {{carNum?: unknown}} movie @param {{scope?: any, ttlMs?: number, force?: boolean, requireAccount?: boolean, continuation?: MatchContinuation | null}} [options] @returns {Promise<MatchResult>} */
    async matchMovie(movie, options = {}) {
        assertMovieStateEligible(movie);
        const carNum = /** @type {string} */ (normalizeCarNum(movie.carNum));
        const keyword = /** @type {string} */ (normalize115Keyword(carNum));
        options.scope?.assertActive();
        if (typeof this.offline.searchFilePage !== "function") {
            const files = await this.offline.searchFiles("one115", keyword, options);
            return { matches: files.filter((/** @type {any} */ file) => matches115FileName(file.name, carNum)), complete: true, continuation: null };
        }
        if (options.force) { this.cache.delete(carNum); this.generation++; }
        const generation = this.generation;
        const cursor = options.continuation;
        if (!options.requireAccount && !options.force && !cursor && this.cache.has(carNum)) {
            const cached = await this.readCache(carNum, options.scope);
            if (cached) return cached;
        }
        const accountOptions = { scope: options.scope };
        const accountId = options.requireAccount || cursor?.accountId
            ? (await this.offline.getAccountIdentity("one115", accountOptions)).accountId
            : null;
        options.scope?.assertActive();
        if (cursor && (cursor.accountId !== accountId || cursor.carNum !== carNum)) throw new Error("115 账号或影片已变化，请重新匹配");
        if (cursor && (!Number.isInteger(cursor.stage) || cursor.stage < 0 || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0)) throw new TypeError("115 匹配进度无效");
        const keywords = build115SearchKeywords(carNum);
        if (cursor && cursor.stage >= keywords.length) throw new TypeError("115 匹配进度无效");
        let stage = cursor?.stage ?? 0, offset = cursor?.offset ?? 0;
        const matches = new Map((cursor?.matches || []).map(file => [file.fileId || `${file.folderId}:${file.name}`, file]));
        const seenPages = new Set();
        let complete = false, finished = false;
        for (let pages = 0; pages < 10; pages++) {
            options.scope?.assertActive();
            const page = await this.offline.searchFilePage("one115", keywords[stage], { scope: options.scope, offset, limit: 100, force: options.force });
            options.scope?.assertActive();
            const fingerprint = `${stage}:` + JSON.stringify(page.items.map((/** @type {any} */ file) => file.fileId || `${file.folderId}:${file.name}`));
            if (page.items.length && seenPages.has(fingerprint)) throw new Error("115 返回了重复分页，请稍后重试");
            seenPages.add(fingerprint);
            for (const file of page.items) if (matches115FileName(file.name, carNum)) matches.set(file.fileId || `${file.folderId}:${file.name}`, { ...file, ...(accountId && { accountId }) });
            if (page.scanned === 0 && page.total > offset) { finished = true; break; }
            if (page.hasMore) {
                if (!(page.nextOffset > offset)) throw new Error("115 分页未推进");
                offset = page.nextOffset;
            } else if (!matches.size && stage + 1 < keywords.length) {
                stage++; offset = 0;
            } else {
                finished = true;
                complete = true;
                break;
            }
        }
        if (accountId) {
            const current = await this.offline.getAccountIdentity("one115", accountOptions);
            options.scope?.assertActive();
            if (current.accountId !== accountId) { this.clear(); throw new Error("115 账号已切换，请重新匹配"); }
        }
        const result = { matches: [...matches.values()], complete, continuation: finished ? null : { accountId, carNum, stage, offset, matches: [...matches.values()] } };
        const ttl = Math.min(86_400_000, Math.max(0, options.ttlMs ?? 3_600_000));
        if (!accountId && complete && ttl > 0 && result.matches.length && result.matches.every(file => file.fileId) && generation === this.generation) {
            this.cache.set(carNum, { expires: Date.now() + ttl, accountId, result: structuredClone(result) });
            while (this.cache.size > 1000) this.cache.delete(/** @type {string} */ (this.cache.keys().next().value));
        }
        return result;
    }
}
