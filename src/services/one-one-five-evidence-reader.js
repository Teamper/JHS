// @ts-check
import { matches115FileName, is115Preview, is115VideoFileName } from "../core/one-one-five-file-identity.js";
import { build115SearchKeywords } from "./one-one-five-match-service.js";
import { matches115Ed2kCandidate } from "./one-one-five-verification-policy.js";
import { JhsError, throwIfAborted } from "../core/jhs-error.js";

/** @typedef {import("./one-one-five-verification-policy.js").Evidence} Evidence */
/** @typedef {import("./one-one-five-verification-policy.js").Target & {accountId:string}} Submission */
/** @typedef {{directoryId:string, parentId:string, resourceUrl?:string}} Task */

/** @typedef {{fileId:string, folderId:string, name:string, size:number}} Candidate */

/** @param {Task} task @param {string} [submittedName] */
function sourceFileName(task, submittedName) {
    try { return decodeURIComponent(submittedName || task.resourceUrl?.split("|")[2] || ""); }
    catch { return ""; }
}

/** One reader per submission. Only reads cloud metadata; retries share the same scan budget. */
export class One115EvidenceReader {
    #remaining = 30;
    /** @param {import("./offline-service.js").OfflineService} offline */
    constructor(offline) { this.offline = offline; }

    /** @param {Task} task @param {Submission} input @param {any} scope
     * @param {string[]} downloadFolders @param {boolean} allowSearch @param {number} [minimum] @returns {Promise<Evidence>} */
    async read(task, input, scope, downloadFolders, allowSearch, minimum = 0) {
        if (!/^[1-9]\d*$/.test(task.directoryId)) return { kind: "unavailable", code: "FILE_ID_MISSING" };
        const evidence = input.ed2kSize === undefined
            ? await this.#readMagnet(task, input, scope, minimum)
            : await this.#resolveSingleFile(task, input, scope, downloadFolders);
        if (typeof evidence !== "string") return evidence;
        if (input.ed2kSize !== undefined && input.carNum && allowSearch
            && ["PARENT_SELF", "PARENT_MISSING", "FILE_NOT_FOUND"].includes(evidence)) {
            const located = await this.#locateFile(task, input, scope, input.carNum);
            if (typeof located !== "string") return located;
            return { kind: "unavailable", code: located };
        }
        return { kind: "unavailable", code: evidence };
    }

    /** @param {Submission} input @param {any} scope @returns {Promise<Evidence>} */
    async readExisting(input, scope) {
        if (!input.carNum?.trim()) return { kind: "unavailable", code: "MOVIE_CODE_MISSING" };
        const hit = await this.#locateFile({ directoryId: "", parentId: "" }, input, scope, input.carNum);
        return typeof hit === "string" ? { kind: "unavailable", code: hit } : hit;
    }

    /** Search only supplies location hints. A known destination cannot be overridden.
     * @param {Task} task @param {Submission} input @param {any} scope @param {string} carNum */
    async #locateFile(task, input, scope, carNum) {
        const id = task.directoryId;
        const destination = input.folderId || (task.parentId !== "0" ? task.parentId : "");
        const bound = destination && destination !== id ? destination : "";
        const source = sourceFileName(task, input.ed2kName);
        /** @type {Map<string,Candidate>} */
        const candidates = new Map();
        let sawVideos = false, truncated = false;
        for (const keyword of build115SearchKeywords(carNum)) {
            let offset = 0;
            for (let page = 0; page < 3; page++) {
                if (this.#remaining-- <= 0) return "SCAN_LIMIT";
                const data = await this.offline.searchFilePage("one115", keyword, { scope, offset, limit: 100, force: true });
                throwIfAborted(scope?.signal);
                sawVideos ||= data.items.length > 0;
                const hits = data.items.filter(item => id && item.fileId === id);
                if (hits.length > 1) return "FILE_CONFLICT";
                const [hit] = hits;
                if (hit) {
                    if (hit.size !== input.ed2kSize) return "SIZE_CONFLICT";
                    if (!/^\d+$/.test(hit.folderId) || hit.folderId === id) return "PARENT_MISSING";
                    if (bound && bound !== hit.folderId) return "TASK_FOLDER_CONFLICT";
                    const file = await this.#readSingleFile({ ...task, parentId: hit.folderId }, input, scope, "fileOnly");
                    return file === "FILE_NOT_FOUND" ? "SEARCH_DIRECTORY_MISS" : file;
                }
                // A task ID may name the containing folder. Outside that folder
                // require the exact original ED2K filename as independent evidence.
                for (const item of data.items) {
                    const fid = item.fileId;
                    if (!fid || !/^[1-9]\d*$/.test(fid) || !/^\d+$/.test(item.folderId)
                        || item.folderId === fid) continue;
                    if (!id) {
                        if (!this.#matchesExisting(item, input) || bound && item.folderId !== bound) continue;
                    } else if (!matches115Ed2kCandidate(item, input)) continue;
                    if (id && item.folderId !== id && (item.name !== source || bound && item.folderId !== bound)) continue;
                    const previous = candidates.get(fid);
                    if (previous && (previous.name !== item.name || previous.folderId !== item.folderId || previous.size !== item.size)) return "FILE_CONFLICT";
                    candidates.set(fid, { ...item, fileId: fid });
                }
                if (!data.hasMore) {
                    if (data.total != null && data.nextOffset < data.total) truncated = true;
                    break;
                }
                if (page === 2) truncated = true;
                if (!Number.isSafeInteger(data.nextOffset) || data.nextOffset <= offset) return "PAGE_INVALID";
                offset = data.nextOffset;
            }
        }
        if (truncated) return "SCAN_LIMIT";
        if (candidates.size > 1) return "VIDEO_AMBIGUOUS";
        const [candidate] = candidates.values();
        if (candidate) {
            const file = await this.#readSingleFile(task, input, scope, "fileOnly", candidate);
            return file === "FILE_NOT_FOUND" ? "SEARCH_DIRECTORY_MISS" : file;
        }
        return sawVideos ? "SEARCH_ID_MISS" : "SEARCH_EMPTY";
    }

    /** @param {{name:string,size:number}} item @param {Submission} input */
    #matchesExisting(item, input) {
        return input.ed2kSize !== undefined ? matches115Ed2kCandidate(item, input)
            : is115VideoFileName(item.name) && !is115Preview(item.name) && matches115FileName(item.name, input.carNum);
    }

    /** @param {{directoryId:string, parentId:string, resourceUrl?:string}} task @param {Submission} input
     * @param {any} scope @param {string[]} downloadFolders @returns {Promise<string | Extract<Evidence,{kind:"file"}>>} */
    async #resolveSingleFile(task, input, scope, downloadFolders) {
        const id = task.directoryId;
        const folder = input.folderId || task.parentId;
        const bound = folder !== id && /^\d+$/.test(folder) && (folder !== "0" || Boolean(input.folderId));
        if (bound) {
            const found = await this.#readSingleFile({ ...task, parentId: folder }, input, scope);
            if (found !== "FILE_NOT_FOUND") return found;
        } else if (input.folderId && input.folderId !== id) return "TASK_FOLDER_CONFLICT";

        const details = await this.offline.get115TaskFileDetails(id, { scope });
        throwIfAborted(scope?.signal);
        if (details?.accountId != null && details.accountId !== input.accountId) return "ACCOUNT_CHANGED";
        const parent = details?.parentId;
        if (bound && parent && parent !== folder) return "TASK_FOLDER_CONFLICT";
        const file = details?.video;
        if (file && file.fileId !== id) return "FILE_CONFLICT";
        // Prefer a complete listing for collision checks. Do not rescan a known destination.
        const candidates = bound || file && !parent ? [] : parent ? [parent] : [...new Set([...downloadFolders, folder])];
        let reason = bound ? "FILE_NOT_FOUND" : folder === id ? "PARENT_SELF" : "PARENT_MISSING";
        for (const candidate of candidates) {
            if (!candidate || candidate === id || !/^\d+$/.test(candidate)) continue;
            const files = await this.#readSingleFile({ ...task, parentId: candidate }, input, scope);
            if (files !== "FILE_NOT_FOUND") return files;
            reason = files;
        }
        // Per-file metadata may be current before the directory index catches up.
        if (file && (!bound || parent === folder)) {
            return { kind: "file", file, names: new Set(), namesComplete: false };
        }
        return reason;
    }

    /** A shared ED2K destination is not a task-owned torrent directory. Only the exact
     * task file supplies video evidence. Other entries supply names for collision checks.
     * @param {{directoryId:string, parentId:string, resourceUrl?:string}} task @param {Submission} input @param {any} scope
     * @param {"destination"|"inside"|"fileOnly"} [mode] @param {Candidate} [candidate]
     * @returns {Promise<string | Extract<Evidence,{kind:"file"}>>} */
    async #readSingleFile(task, input, scope, mode = "destination", candidate = undefined) {
        const inside = mode === "inside";
        const id = candidate?.fileId ?? task.directoryId;
        const folder = candidate?.folderId ?? (inside ? id : task.parentId || input.folderId);
        if (!folder) return "PARENT_MISSING";
        // Only a source bound to the cloud task can authorize a rename inside a subfolder.
        const sourceName = inside ? sourceFileName(task) : "";
        if (inside && !sourceName) return "TASK_SUBFOLDER";
        const expectedParent = input.folderId || (task.parentId !== "0" ? task.parentId : "");
        let foundFolder = false;
        const names = new Set();
        let offset = 0, total = null, file;
        for (let page = 0; page < 10; page++) {
            if (this.#remaining-- <= 0) return "SCAN_LIMIT";
            let data;
            try {
                data = await this.offline.listDirectory("one115", folder, { scope, offset, limit: 100, verify: true, order: inside ? undefined : "newest", verifyFileId: inside ? undefined : id });
            } catch (error) {
                throwIfAborted(scope?.signal);
                if (error instanceof JhsError && error.code === "ABORTED") throw error;
                return "LIST_FAILED";
            }
            throwIfAborted(scope?.signal);
            if (candidate && (data.directoryId !== folder || folder === task.directoryId
                && expectedParent && expectedParent !== folder && data.parentId !== expectedParent)) return "FILE_CONFLICT";
            if (inside && data.parentId && data.parentId !== (task.parentId || input.folderId)) return "FILE_CONFLICT";
            if (data.directoryId != null && data.directoryId !== folder || data.total == null || !Number.isSafeInteger(data.total)
                || total !== null && total !== data.total || data.nextOffset !== offset + data.items.length
                || data.nextOffset > data.total || data.hasMore !== (data.nextOffset < data.total)
                || data.hasMore && !data.items.length) return "PAGE_INVALID";
            total = data.total;
            for (const item of data.items) {
                if (!item.name) return "PAGE_INVALID";
                names.add(item.name.normalize("NFKC").toLowerCase());
                if (item.isFolder) {
                    if (!inside && item.directoryId === id && item.folderId === folder && !item.conflictingParent) foundFolder = true;
                    continue;
                }
                if (candidate) {
                    if (item.fileId === task.directoryId) return "FILE_CONFLICT";
                    if (item.fileId !== id && this.#matchesExisting(item, input)) return "VIDEO_AMBIGUOUS";
                    if (item.fileId === id && (item.name !== candidate.name || item.size !== candidate.size)) return "FILE_CONFLICT";
                }
                if (inside ? item.name !== sourceName : item.fileId !== id) continue;
                if (file || !/^[1-9]\d*$/.test(item.fileId) || item.fileId === folder
                    || item.folderId !== folder || item.conflictingParent) return "FILE_CONFLICT";
                file = item;
            }
            if (foundFolder && (file || mode === "fileOnly")) return "FILE_CONFLICT";
            if (!candidate && !inside && file && data.total - data.nextOffset > 100 * Math.min(9 - page, this.#remaining)) {
                return { kind: "file", file, names, namesComplete: false };
            }
            if (!data.hasMore) {
                if (foundFolder) return this.#readSingleFile({ ...task, parentId: folder }, input, scope, "inside");
                if (!file) return inside ? "TASK_SUBFOLDER" : "FILE_NOT_FOUND";
                return { kind: "file", file, names, namesComplete: true, indirect: Boolean(candidate && task.directoryId) };
            }
            offset = data.nextOffset;
        }
        return "SCAN_LIMIT";
    }

    /** @param {Task} task @param {Submission} input @param {any} scope @param {number} minimum */
    async #readMagnet(task, input, scope, minimum) {
        // A torrent can resolve to a file. Never treat its shared parent as a cleanup target.
        try {
            const directory = await this.#readDirectory(task, input, scope);
            if (directory && typeof directory !== "string") {
                const children = directory.entries.filter(item => item.isFolder);
                if (!children.length || children.length > 3 || directory.entries.some(item => !item.isFolder &&
                    item.size >= minimum && is115VideoFileName(item.name) && !is115Preview(item.name)
                    && matches115FileName(item.name, input.carNum))) return directory;
                const folders = new Map();
                for (const child of children) {
                    const id = child.directoryId;
                    if (!id || !/^[1-9]\d*$/.test(id) || folders.has(id) || child.conflictingParent ||
                        child.folderId && child.folderId !== directory.folder || id === directory.folder || id === task.parentId) return "DIRECTORY_UNVERIFIED";
                    const sub = await this.#readDirectory({ directoryId: id, parentId: directory.folder },
                        { ...input, folderId: directory.folder }, scope);
                    if (typeof sub === "string") return sub;
                    if (!sub) continue;
                    if (sub.entries.some(item => item.conflictingParent || !item.isFolder && item.folderId !== id)) return "DIRECTORY_UNVERIFIED";
                    folders.set(id, sub.directoryName || child.name);
                    directory.entries.push(...sub.entries);
                }
                return folders.size ? { ...directory, folders } : directory;
            }
            if (directory !== undefined) return directory;
        } catch (error) {
            throwIfAborted(scope?.signal);
            if (error instanceof JhsError && error.code === "ABORTED") throw error;
            if (!(error instanceof TypeError)) throw error;
        }
        const parent = await this.offline.get115TaskFileParent(task.directoryId, { scope });
        throwIfAborted(scope?.signal);
        if (!parent) return "INDEX_PENDING";
        if (task.parentId && task.parentId !== parent || input.folderId && input.folderId !== parent) return "TASK_FOLDER_CONFLICT";
        return this.#readSingleFile({ ...task, parentId: parent }, input, scope);
    }

    /** @param {Task} task @param {Submission} input @param {any} scope
     * @returns {Promise<Extract<Evidence,{kind:"directory"}> | string | undefined>} */
    async #readDirectory(task, input, scope) {
        /** @type {import("./one-one-five-verification-policy.js").Entry[]} */
        const entries = [];
        let directoryName = "";
        const folder = task.directoryId;
        if (!/^[1-9]\d*$/.test(folder) || folder === input.folderId) return "DIRECTORY_UNVERIFIED";
        let offset = 0, total = null, expectedParent = input.folderId || task.parentId;
        for (let page = 0; page < 10; page++) {
            if (this.#remaining-- <= 0) return "SCAN_LIMIT";
            const data = await this.offline.listDirectory("one115", folder, { scope, offset, limit: 100, verify: true });
            throwIfAborted(scope?.signal);
            if (data.directoryId != null && data.directoryId !== folder) return "DIRECTORY_UNVERIFIED";
            if (page === 0 && data.total === 0 && !data.items.length && !data.hasMore) return undefined;
            const parent = data.parentId || task.parentId;
            if (!/^\d+$/.test(parent) || parent === folder || expectedParent && parent !== expectedParent
                || task.parentId && task.parentId !== parent
                || data.total == null || !Number.isSafeInteger(data.total) || total !== null && data.total !== total
                || !data.items.length || data.nextOffset !== offset + data.items.length || data.nextOffset > data.total
                || data.hasMore !== (data.nextOffset < data.total)) return "DIRECTORY_UNVERIFIED";
            // Only the final path entry for this exact task ID can identify anonymous files.
            if (!page) directoryName = data.directoryId === folder ? data.directoryName ?? "" : "";
            else if (data.directoryId !== folder || data.directoryName !== directoryName) directoryName = "";
            expectedParent = parent;
            total = data.total;
            if (data.items.some(item => !item.isFolder && item.folderId !== folder)) return "DIRECTORY_UNVERIFIED";
            entries.push(...data.items);
            if (!data.hasMore) return { kind: "directory", folder, directoryName, entries };
            offset = data.nextOffset;
        }
        return "SCAN_LIMIT";
    }
}
