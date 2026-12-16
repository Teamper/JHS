// @ts-check
import { normalizeCarNum, assertMovieStateEligible } from "../core/movie-identity.js";
import { matches115FileName, normalize115Keyword } from "../core/one-one-five-file-identity.js";

/** @typedef {{ accountId: string | null, carNum: string, stage: number, offset: number, matches: any[] }} MatchContinuation */
/** @typedef {{ matches: any[], complete: boolean, continuation: MatchContinuation | null }} MatchResult */

/** Shared matching for cards, details and account-bound subtitle destinations. */
export class OneOneFiveMatchService {
    /** @param {any} offline */
    constructor(offline) {
        this.offline = offline;
        /** @type {Map<string, {expires: number, accountId: string | null, result: MatchResult}>} */ this.cache = new Map();
        this.generation = 0;
        /** @type {Set<string>} */ this.activeRenames = new Set();
    }

    clear() { this.cache.clear(); this.generation++; }

    /** Reserve through confirmation and keep the lock until the request settles.
     * @param {{fileId: string, name: string, accountId?: string | null}} file
     * @param {string} nextName @param {any} scope @param {string | null} [expectedAccountId]
     */
    reserveRename({ fileId, name, accountId }, nextName, scope, expectedAccountId = accountId) {
        if (scope.disposed || this.activeRenames.has(fileId)) return null;
        this.activeRenames.add(fileId);
        let pending = true;
        return {
            cancel: () => {
                if (pending) this.activeRenames.delete(fileId);
                pending = false;
            },
            execute: async () => {
                if (!pending) throw new Error("重命名确认已失效");
                pending = false;
                try {
                    scope.assertActive();
                    const result = await this.offline.renameFile("one115", fileId, nextName, { scope, expectedAccountId, expectedName: name });
                    this.clear();
                    return result;
                } finally {
                    this.activeRenames.delete(fileId);
                }
            },
        };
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
        const tail = carNum.match(/(?:-|^)(\d+)$/)?.[1];
        const keywords = [...new Set([keyword, keyword.replaceAll("-", ""), ...(tail ? [tail.replace(/^0+(?=\d)/, "")] : [])])];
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
            if (page.hasMore) {
                if (!(page.nextOffset > offset)) throw new Error("115 分页未推进");
                offset = page.nextOffset;
            } else if (!matches.size && stage + 1 < keywords.length) {
                stage++; offset = 0;
            } else {
                finished = true;
                complete = !(page.scanned === 0 && page.total > offset);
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
