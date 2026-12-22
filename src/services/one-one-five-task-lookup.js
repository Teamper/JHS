// @ts-check
import { parseEd2kFile } from "../core/info-hash.js";
import { throwIfAborted } from "../core/jhs-error.js";

/** @typedef {{taskId:string, infoHash:string, resourceUrl?:string, directoryId:string, parentId:string, statusCode:string|number}} Task */

/** A source hash identifies a resource. A distinct submission receipt identifies the particular job.
 * @param {import("./offline-service.js").OfflineService} offline
 * @param {{taskId?:string, ed2kSize?:number}} input @param {string} hash @param {any} scope
 * @returns {Promise<Task | "MULTIPLE_TASKS" | "TASK_UNVERIFIED" | null>} */
export async function findSubmitted115Task(offline, input, hash, scope) {
    const ed2k = input.ed2kSize !== undefined;
    const receipt = input.taskId?.toUpperCase();
    let conflict = false;
    for (let number = 1; number <= 3; number++) {
        const page = await offline.listTasks("one115", { scope, page: number, verify: true, ...(ed2k && { includeEvidence: true }) });
        throwIfAborted(scope?.signal);
        /** @type {Task[]} */
        const matches = [];
        for (const item of page.items) {
            const taskHash = item.infoHash?.toUpperCase();
            const byReceipt = receipt && (item.taskId === input.taskId || ed2k && taskHash === receipt);
            if (ed2k && item.resourceUrl) {
                const source = parseEd2kFile(item.resourceUrl);
                if (source?.hash !== hash || source.size !== input.ed2kSize) continue;
            } else if (taskHash !== hash && !(ed2k && byReceipt)) continue;
            if (receipt && receipt !== hash && !byReceipt) {
                conflict = true;
                continue;
            }
            matches.push(item);
        }
        if (matches.length > 1) return "MULTIPLE_TASKS";
        if (matches.length) return matches[0];
        if (!page.hasMore || !page.items.length) break;
    }
    return conflict ? "TASK_UNVERIFIED" : null;
}
