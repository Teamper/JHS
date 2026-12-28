// @ts-check
import { parseEd2kFile } from "../core/info-hash.js";
import { throwIfAborted } from "../core/jhs-error.js";
import { sha256Hex } from "../core/serialized-data.js";

/** @typedef {{taskId:string, infoHash:string, resourceUrl?:string, directoryId:string, parentId:string, statusCode:string|number}} Task */
/** @typedef {{items:Task[], hasMore?:boolean, total?:number, pageCount?:number, reportedPage?:number}} Page */
/** @typedef {{page:number, pages:number, total:number, scanned:number, head:string, matchPage:number, conflict:boolean}} TaskScan */

/** Exclude changing download progress, names and URLs from the list identity. @param {Page} page */
function pageIdentity(page) {
    return sha256Hex(JSON.stringify(page.items.map(item => [item.taskId, item.infoHash])));
}

/** A source hash identifies a resource. A distinct submission receipt identifies the particular job.
 * @param {import("./offline-service.js").OfflineService} offline
 * @param {{taskId?:string, taskIdIsHash?:boolean, ed2kSize?:number, existingTask?:boolean}} input @param {string} hash @param {any} scope
 * @param {{singleStep?:boolean, scan?:TaskScan, enabled?:()=>boolean, requireUniqueFailedHash?:boolean}} [options]
 * @returns {Promise<Task | {scan:TaskScan} | "WAIT_TASK" | "DISABLED" | "MULTIPLE_TASKS" | "TASK_UNVERIFIED" | "TASK_SCAN_INCOMPLETE" | null>} */
export async function findSubmitted115Task(offline, input, hash, scope, { singleStep, scan, enabled, requireUniqueFailedHash } = {}) {
    const ed2k = input.ed2kSize !== undefined;
    const receipt = input.taskId?.toUpperCase();
    const byId = receipt && receipt !== hash && !input.taskIdIsHash
        && !(ed2k && input.taskIdIsHash === undefined && /^[A-F0-9]{40}$/.test(receipt));
    const batchSize = input.existingTask || !receipt ? 5 : 3;
    /** @param {number} number @returns {Promise<Page>} */
    const read = async number => {
        throwIfAborted(scope?.signal);
        const page = await offline.listTasks("one115", { scope, page: number, verify: true, ...(ed2k && { includeEvidence: true }) });
        throwIfAborted(scope?.signal);
        return page;
    };
    let conflict = scan?.conflict ?? false;
    /** @param {Page} page */
    const matches = page => page.items.filter(item => {
        const taskHash = item.infoHash?.toUpperCase();
        const byReceipt = receipt && (byId ? item.taskId === input.taskId : ed2k && taskHash === receipt);
        if (ed2k && item.resourceUrl) {
            const source = parseEd2kFile(item.resourceUrl);
            if (source?.hash !== hash || source.size !== input.ed2kSize) return false;
        } else if (taskHash !== hash && !(ed2k && byReceipt)) return false;
        if (byId && !byReceipt) {
            conflict = true;
            return false;
        }
        return true;
    });
    let matchPage = scan?.matchPage ?? 0, scanned = scan?.scanned ?? 0;
    let pages = scan?.pages ?? 0, total = scan?.total ?? 0;
    const start = scan ? scan.page + 1 : 1;
    if (scan && (!Number.isSafeInteger(start) || start <= 1 || start > pages
        || !Number.isSafeInteger(matchPage) || matchPage < 0 || matchPage >= start)) return "TASK_SCAN_INCOMPLETE";
    /** @param {Page} page @param {number} number */
    const consistent = (page, number) => (page.reportedPage === undefined || page.reportedPage === number)
        && (page.pageCount ?? 0) === pages && (page.total ?? 0) === total
        && (!pages || Boolean(page.hasMore) === (number < pages))
        && (page.items.length > 0 || !page.hasMore && number === 1);
    let head = scan?.head ?? "", match;
    for (let number = start; ; number++) {
        if (enabled?.() === false) return "DISABLED";
        const page = await read(number);
        if (number === 1) {
            pages = page.pageCount ?? 0;
            total = page.total ?? 0;
            if (!Number.isSafeInteger(pages) || pages < 0 || !Number.isSafeInteger(total) || total < 0) return "TASK_SCAN_INCOMPLETE";
        }
        if (!consistent(page, number)) return "TASK_SCAN_INCOMPLETE";
        scanned += page.items.length;
        const hits = matches(page);
        if (hits.length > 1 || hits.length && matchPage) return "MULTIPLE_TASKS";
        if (hits.length) {
            match = hits[0];
            // task_del accepts only a hash, even when we have an exact task receipt.
            if (byId && !(requireUniqueFailedHash && [-1, "-1"].includes(match.statusCode))) return match;
            // A running hash match only postpones work. It never authorizes a write.
            if (page.hasMore && [0, 1, "0", "1"].includes(match.statusCode)) return "WAIT_TASK";
            matchPage = number;
        }
        if (!page.hasMore) break;
        if (singleStep && number === 1 && pages > batchSize) head = await pageIdentity(page);
        if (number - start + 1 >= batchSize) {
            if (!pages) return "TASK_SCAN_INCOMPLETE";
            if (singleStep) {
                return { scan: { page: number, pages, total, scanned, head, matchPage, conflict } };
            }
            if (number >= 100) return "TASK_SCAN_INCOMPLETE";
        }
    }
    if (total && scanned !== total) return "TASK_SCAN_INCOMPLETE";
    if (scan) {
        // Pages may have shifted while the queue yielded. Re-read the head and the candidate
        // from 115, never use a persisted job or file ID as permission to mutate.
        if (enabled?.() === false) return "DISABLED";
        const first = await read(1);
        if (!consistent(first, 1) || await pageIdentity(first) !== scan.head) return "TASK_SCAN_INCOMPLETE";
        if (matchPage && !match) {
            if (enabled?.() === false) return "DISABLED";
            const source = matchPage === 1 ? first : await read(matchPage);
            if (!consistent(source, matchPage)) return "TASK_SCAN_INCOMPLETE";
            const hits = matches(source);
            if (hits.length !== 1) return hits.length ? "MULTIPLE_TASKS" : "TASK_SCAN_INCOMPLETE";
            match = hits[0];
        }
    }
    if (match && requireUniqueFailedHash && [-1, "-1"].includes(match.statusCode)) {
        if (conflict) return "MULTIPLE_TASKS";
        if (!pages && !total) return "TASK_SCAN_INCOMPLETE";
    }
    if (match) return match;
    return conflict || byId && input.existingTask ? "TASK_UNVERIFIED" : null;
}
