// @ts-check
import { extractInfoHash, parseEd2kFile } from "../core/info-hash.js";
import { JhsError } from "../core/jhs-error.js";
import { OFFLINE_PROVIDER_INTEGRATIONS, isOfflineSubmissionPending } from "../core/offline-submission-state.js";
import { readTaskEvidence } from "./offline-task-query-service.js";

/** @typedef {import("../core/lifecycle-scope.js").LifecycleScope} LifecycleScope */
/** @typedef {{id:string, providerId:string, resource:string, resourceId?:string, status?:string, submissionOutcome?:string, errorCode?:string}} HistoryRecord */
/** @typedef {{binding:string, accountId?:string, token?:string}} SubmissionAccount */
/** @typedef {{providerId:string, identity:string, active:()=>boolean, readOnly?:boolean}} AutomaticCheck */
/** @typedef {{identity?:string, pages:Map<number, Promise<any>>}} AccountPages */
/** @typedef {{session:number|null|undefined, cloudState?:Record<string, any>, providers:Map<string, AccountPages>}} SubmissionBatch */

/** @param {string} resource */
export function canonicalSubmissionResource(resource) {
    const value = resource.trim(), hash = /^magnet:/i.test(value) ? extractInfoHash(value) : null;
    return hash ? `magnet:?xt=urn:btih:${hash.toLowerCase()}` : value;
}

/** @param {HistoryRecord} item */
function isSubmitted123(item) {
    return item.providerId === "123" && item.status === "submitted"
        && (!item.submissionOutcome || ["submitted", "exists"].includes(item.submissionOutcome));
}

/** Repeated keys are ambiguous even when both tasks have the same status.
 * @template T @param {T[]} rows @param {(row:T)=>string|undefined} key */
function uniqueIndex(rows, key) {
    /** @type {Map<string,T|null>} */ const index = new Map();
    for (const row of rows) {
        const id = key(row);
        if (id) index.set(id, index.has(id) ? null : row);
    }
    return index;
}

/** Keep the cloud evidence scoped to one check while serializing receipt changes per resource. */
export class OfflineSubmissionVerificationService {
    SUBMISSION_RECEIPT_MS = 24 * 60 * 60 * 1000;

    /** @param {{window:any, offline:any, state:any, receipts:any, pan123Credential:any, inFlight:Set<string>,
     * onConfirmed115?:(attempt:{attemptId:string,resource:string},scope:LifecycleScope,session:number|null|undefined)=>Promise<void>,
     * session:()=>number|null|undefined, active:()=>boolean, canRefresh123?:()=>boolean, canRefresh115?:()=>boolean}} deps */
    constructor(deps) {
        this.window = deps.window;
        this.offline = deps.offline;
        this.state = deps.state;
        this.submissionReceipts = deps.receipts;
        this.pan123Credential = deps.pan123Credential;
        this.inFlight = deps.inFlight;
        this.onConfirmed115 = deps.onConfirmed115;
        this.canRefresh123 = deps.canRefresh123 ?? (() => true);
        this.canRefresh115 = deps.canRefresh115 ?? (() => true);
        this.session = deps.session;
        this.active = deps.active;
    }

    /** @param {string} subject */
    async getSubmissionDigest(subject) {
        const crypto = this.window.crypto;
        if (!crypto?.subtle || !this.window.TextEncoder) return null;
        const digest = await crypto.subtle.digest("SHA-256", new this.window.TextEncoder().encode(subject));
        return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    }

    /** @param {string} resource */
    async getSubmissionLockName(resource) {
        const canonical = canonicalSubmissionResource(resource);
        return `jhs_offline_submit_v1:${await this.getSubmissionDigest(canonical) ?? canonical}`;
    }

    /** Keep the old resource key for lookup and use the same pruning and recovery prefix for new writes.
     * @param {string} resource @param {string} [providerId] */
    async getSubmissionReceiptKeys(resource, providerId) {
        const digest = this.submissionReceipts && await this.getSubmissionDigest(canonicalSubmissionResource(resource));
        if (!digest) return null;
        const legacyKey = `jhs_offline_receipt_v1:${digest}`;
        return { legacyKey, writeKey: providerId ? `${legacyKey}:${providerId}` : legacyKey };
    }

    /** Older installations keyed by canonical resource or by the original URL alone.
     * Only migrate a legacy receipt for the requested provider, after a successful write.
     * @param {string} resource @param {string} providerId */
    async readSubmissionReceipt(resource, providerId) {
        const keys = await this.getSubmissionReceiptKeys(resource, providerId);
        if (!keys) return null;
        const { writeKey, legacyKey } = keys;
        const receipts = this.submissionReceipts;
        const canonicalRaw = await receipts.getRaw(writeKey);
        const receipt = await receipts.read(writeKey, this.SUBMISSION_RECEIPT_MS);
        if (receipt) {
            if (receipt.providerId !== providerId) throw new Error("离线回执与所选云盘不符");
            return { writeKey, key: writeKey, raw: canonicalRaw, canonicalRaw, receipt };
        }
        const original = resource.trim();
        const legacyKeys = [legacyKey];
        if (original !== canonicalSubmissionResource(original)) {
            legacyKeys.push(`jhs_offline_receipt_v1:${await this.getSubmissionDigest(original)}`);
        }
        for (const key of legacyKeys) {
            const raw = await receipts.getRaw(key);
            if (!raw) continue;
            const legacy = await receipts.read(key, this.SUBMISSION_RECEIPT_MS);
            if (legacy?.providerId === providerId) return { writeKey, key, raw, canonicalRaw, receipt: legacy };
        }
        return { writeKey, key: writeKey, raw: canonicalRaw, canonicalRaw, receipt: null };
    }

    /** @param {string} key @param {{key:string,raw:string|null}} previous */
    async retireLegacyReceipt(key, previous) {
        if (key !== previous.key && await this.submissionReceipts.getRaw(previous.key) === previous.raw) {
            await this.submissionReceipts.restore(previous.key, null);
        }
    }

    /** @param {string} providerId @param {LifecycleScope} scope @returns {Promise<SubmissionAccount>} */
    async getSubmissionAccount(providerId, scope) {
        const accountId = providerId === "115" ? (await this.offline.getAccountIdentity("one115", { scope })).accountId : undefined;
        const token = providerId === "123" ? await this.pan123Credential.getStoredToken() : undefined;
        const identity = accountId || token;
        if (!identity) throw new JhsError("AUTH_REQUIRED", "请先登录所选云盘");
        const binding = await this.getSubmissionDigest(JSON.stringify(["offline-account-v1", providerId, identity]));
        if (!binding) throw new Error("无法保存云盘账号核对信息");
        return { binding, accountId, token };
    }

    /** @param {string | undefined} recorded @param {string | undefined} current */
    assertSubmissionAccount(recorded, current) {
        if (!recorded) throw Object.assign(new Error("旧提交缺少原账号信息，请打开云盘核对"), { code: "SUBMISSION_ACCOUNT_UNVERIFIED" });
        if (recorded !== current) throw Object.assign(new Error("当前云盘授权与提交时不同，请用原账号核对"), { code: "SUBMISSION_ACCOUNT_CHANGED" });
    }

    /** @param {LifecycleScope} scope @param {number|null|undefined} session @param {AutomaticCheck} [automatic] */
    assertActive(scope, session, automatic) {
        scope.assertActive();
        if (!this.active() || session === null || this.session() !== session || automatic && !automatic.active()) {
            throw new JhsError("ABORTED", "云盘登录已变化，请重新核对");
        }
    }

    /** @param {HistoryRecord[]} records @param {LifecycleScope} scope @param {{cloudState?: Record<string, any>}} [options] */
    async checkBatch(records, scope, { cloudState } = {}) {
        const session = this.session();
        const batch = { session, cloudState, providers: new Map() };
        const results = [];
        let confirmed = 0, failures = 0;
        this.assertActive(scope, session);
        for (const record of records) {
            if ((record.status || record.submissionOutcome) && !isOfflineSubmissionPending(record)) continue;
            const { id, providerId, resource, resourceId } = record;
            let result = null;
            try {
                result = await this.check(resource, scope, id, { providerId, resolutionId: resourceId }, undefined, batch);
            } catch {
                // One failed provider or stale receipt must not prevent checking the others.
            }
            this.assertActive(scope, session);
            results.push(result && { id, providerId, found: result.found });
            if (result?.found) confirmed++;
            else if (!result) failures++;
        }
        return { confirmed, failures, results };
    }

    /** A resource ID can occur in several distinct tasks. Only a complete list proves uniqueness.
     * @param {string|undefined} token @param {LifecycleScope} scope @param {()=>void} active
     * @param {number} limit @param {SubmissionBatch} [batch] */
    async read123Tasks(token, scope, active, limit, batch) {
        const seen = new Set();
        /** @type {any[]} */ const items = [];
        let total;
        for (let number = 1; number <= limit; number++) {
            if (!this.canRefresh123() || !token || token !== await this.pan123Credential.getStoredToken()) return null;
            active();
            if (!this.canRefresh123()) return null;
            const page = await this.readPage("pan123", number, scope, token, true, batch);
            active();
            if (!this.canRefresh123() || !Array.isArray(page?.items) || !Number.isSafeInteger(page.total)
                || page.page != null && page.page !== number || total != null && page.total !== total) return null;
            total = page.total;
            for (const task of page.items) {
                if (task?.id && seen.has(task.id)) return null;
                if (task?.id) seen.add(task.id);
                items.push(task);
            }
            if (items.length === total) return uniqueIndex(items, task => task?.resourceId);
            if (!page.items.length || items.length > total) return null;
        }
        return null;
    }

    /** A submitted receipt is installation-local. Never accept an imported history row as account evidence.
     * @param {HistoryRecord[]} records @param {LifecycleScope} scope @param {{cloudState?: Record<string, any>}} [options] */
    async refreshSubmitted123Statuses(records, scope, { cloudState } = {}) {
        const session = this.session();
        const active = () => this.assertActive(scope, session);
        active();
        const submitted = records.filter(isSubmitted123);
        const result = { updated: 0, completed: 0, failed: 0, running: 0, unresolved: submitted.length };
        const cloud = cloudState?.pan123;
        if (!submitted.length || !this.submissionReceipts || !this.canRefresh123() || cloud?.enabled === false || cloud?.needsLogin || cloud?.failures > 0 || cloud?.reason) return result;
        if (!submitted.some(item => item.resourceId)) return result;
        let account, tasks;
        try {
            account = await this.getSubmissionAccount("123", scope);
            active();
            const batch = { session, cloudState, providers: new Map() };
            tasks = await this.read123Tasks(account.token, scope, active, 10, batch);
        } catch {
            active();
            return result;
        }
        active();
        if (!tasks || !this.canRefresh123()) return result;
        // The history dialog's snapshot may have been replaced, pruned, or updated during the POST.
        /** @type {HistoryRecord[]} */ const history = await this.state.getOfflineHistory?.() ?? records;
        active();
        const current = uniqueIndex(history, item => item.id);
        const resources = uniqueIndex(submitted, item => item.resourceId);
        const liveResources = uniqueIndex(history.filter(isSubmitted123), item => item.resourceId);
        const { binding, token } = account;
        for (const record of submitted) {
            const { id, resource, resourceId } = record;
            const live = current.get(id);
            if (!id || !resource || !resourceId || !live || live.resource !== resource || live.resourceId !== resourceId
                || resources.get(resourceId) !== record || liveResources.get(resourceId) !== live) continue;
            const task = tasks.get(resourceId);
            const status = task?.statusCode ?? task?.status;
            const completed = [2, "2", "已完成", "完成", "success"].includes(status);
            const running = [0, 1, "0", "1", "排队中", "下载中"].includes(status);
            if (!running && !completed && ![3, "3", "失败", "下载失败", "failed"].includes(status)) continue;
            const commit = async () => {
                active();
                if (this.inFlight.has(canonicalSubmissionResource(resource))) return false;
                const previous = await this.readSubmissionReceipt(resource, "123");
                if (!previous) return false;
                const key = previous.writeKey;
                const receipt = previous.receipt;
                const repair = receipt?.state === "pending" && receipt.resolutionId === resourceId;
                if ((!repair && receipt?.state !== "submitted") || receipt.providerId !== "123" || receipt.attemptId !== id
                    || receipt.accountBinding !== binding || receipt.resolutionId != null && receipt.resolutionId !== resourceId) return false;
                if (token !== await this.pan123Credential.getStoredToken() || await this.submissionReceipts.getRaw(key) !== previous.canonicalRaw
                    || (key !== previous.key && await this.submissionReceipts.getRaw(previous.key) !== previous.raw)) return false;
                active();
                if (!this.canRefresh123()) return false;
                // A crash or storage error can leave a confirmed history row with a pending receipt.
                // Promote only this local attempt after a unique cloud match and an account check.
                if (repair) {
                    await this.submissionReceipts.write(key, "submitted", {
                        attemptId: id, providerId: "123", accountBinding: binding, resolutionId: resourceId,
                    }, previous.canonicalRaw);
                    await this.retireLegacyReceipt(key, previous);
                    active();
                    if (!this.canRefresh123() || await this.pan123Credential.getStoredToken() !== token) return false;
                    active();
                }
                if (running) return true;
                const verification = completed
                    ? { status: "verified", code: "VERIFIED", summary: "123 云盘下载已完成" }
                    : { status: "failed", code: "TASK_FAILED", summary: "123 云盘下载失败" };
                return this.state.updateOfflineVerification({ attemptId: id, resource, expected123ResourceId: resourceId, verification });
            };
            try {
                const locks = this.window.navigator?.locks;
                const saved = locks?.request ? await locks.request(await this.getSubmissionLockName(resource), { ifAvailable: true },
                    (/** @type {any} */ lock) => lock ? commit() : false) : await commit();
                if (saved) {
                    result.unresolved--;
                    if (running) result.running++;
                    else {
                        result.updated++;
                        if (completed) result.completed++;
                        else result.failed++;
                    }
                }
            } catch {
                // A stale receipt or one failed history update leaves only that row unresolved.
            }
            active();
        }
        return result;
    }

    /** @param {string} integrationId @param {number} page @param {LifecycleScope} scope
     * @param {string|undefined} identity @param {boolean} includeEvidence @param {SubmissionBatch} [batch] */
    async readPage(integrationId, page, scope, identity, includeEvidence, batch) {
        const token = integrationId === "pan123" ? identity : undefined;
        if (!batch) return this.offline.listTasks(integrationId, { token, page, scope, includeEvidence });
        // Pin each provider to its first account. A change invalidates the evidence for this run.
        let account = batch.providers.get(integrationId);
        if (!account) {
            account = { identity, pages: new Map() };
            batch.providers.set(integrationId, account);
        } else if (account.identity !== identity) {
            throw new JhsError("ABORTED", "云盘登录已变化，请重新核对");
        }
        // Cache the promise, including a rejected page. Never retry the same POST for each record.
        if (!account.pages.has(page)) {
            const load = async () => {
                const cloud = batch.cloudState?.[integrationId];
                if (page === 1 && Array.isArray(cloud?.items) && (cloud.page ?? 1) === 1) return readTaskEvidence(cloud, identity);
                return this.offline.listTasks(integrationId, { token, page, scope, includeEvidence: true });
            };
            account.pages.set(page, load());
        }
        return account.pages.get(page);
    }

    /** @param {string} resource @param {LifecycleScope} scope @param {string} [attemptId]
     * @param {{providerId:string,resolutionId?:string}} [legacyAttempt] @param {AutomaticCheck} [automatic]
     * @param {SubmissionBatch} [batch] */
    async check(resource, scope, attemptId, legacyAttempt, automatic, batch) {
        const session = batch ? batch.session : this.session();
        this.assertActive(scope, session, automatic);
        const providerId = automatic?.providerId ?? legacyAttempt?.providerId;
        let previous;
        if (providerId) previous = await this.readSubmissionReceipt(resource, providerId);
        else {
            // Older callers supply only an attempt ID. Never guess between two matching clouds.
            const entries = await Promise.all([...OFFLINE_PROVIDER_INTEGRATIONS.keys()].map(id => this.readSubmissionReceipt(resource, id)));
            const matches = entries.filter(entry => entry?.receipt && (!attemptId || entry.receipt.attemptId === attemptId));
            if (matches.length !== 1) return null;
            previous = matches[0];
        }
        if (!previous) return null;
        const { writeKey: key, raw, receipt } = previous;
        if (receipt && (receipt.state !== "pending" || (attemptId && receipt.attemptId !== attemptId)
            || legacyAttempt && receipt.providerId !== legacyAttempt.providerId)) return null;
        const pending = receipt ?? (legacyAttempt && attemptId ? { ...legacyAttempt, attemptId } : null);
        const integrationId = pending && OFFLINE_PROVIDER_INTEGRATIONS.get(pending.providerId);
        if (!integrationId || automatic && (!receipt || receipt.providerId !== automatic.providerId || !attemptId)) return null;
        const cloud = batch?.cloudState?.[integrationId];
        if (cloud && (cloud.enabled === false || cloud.needsLogin || cloud.failures > 0 || cloud.reason)) return null;
        const enabled = integrationId === "pan123" ? this.canRefresh123 : this.canRefresh115;
        if (!enabled()) return null;
        const assertActive = () => {
            this.assertActive(scope, session, automatic);
            if (!enabled()) throw new JhsError("ABORTED", "离线服务已关闭");
        };
        assertActive();
        const readIdentity = async (force = false) => integrationId === "one115"
            ? (await this.offline.getAccountIdentity("one115", { scope, force })).accountId
            : await this.pan123Credential.getStoredToken();
        /** @type {string | undefined} */ let identity;
        // A resolution ID is scoped to the authorization that created it, including on userscript hosts.
        if (integrationId === "pan123" || !automatic?.readOnly && (automatic || session !== undefined || pending.accountBinding)) {
            const account = await this.getSubmissionAccount(pending.providerId, scope);
            this.assertSubmissionAccount(receipt?.accountBinding, account.binding);
            identity = account.accountId || account.token;
            if (automatic) this.assertSubmissionAccount(automatic.identity, identity);
        } else if (automatic) {
            identity = automatic.identity;
            this.assertSubmissionAccount(identity, await readIdentity());
        } else if (batch && this.offline.getAccountIdentity) {
            identity = await readIdentity();
        }
        assertActive();
        const ed2k = integrationId === "one115" ? parseEd2kFile(resource)?.hash : null;
        const hash = integrationId === "one115" ? ed2k ?? extractInfoHash(resource) : null;
        const resolutionId = integrationId === "pan123" ? pending.resolutionId : null;
        let found = false;
        if (resolutionId) {
            const tasks = await this.read123Tasks(identity, scope, assertActive, automatic ? 2 : 10, batch);
            found = Boolean(tasks?.get(resolutionId));
        } else if (hash) {
            let seen = 0;
            for (let page = 1; page <= (automatic ? 2 : 10); page++) {
                const { items, total } = await this.readPage(integrationId, page, scope, identity, Boolean(ed2k), batch);
                assertActive();
                seen += items.length;
                found = items.some((/** @type {{id:string,resourceUrl?:string}} */ task) =>
                    task.id?.toUpperCase() === hash || (ed2k && parseEd2kFile(task.resourceUrl ?? "")?.hash === ed2k));
                if (found || !items.length || seen >= total || !Number.isFinite(total)) break;
            }
        }
        if (!found) return { raw, receipt, found: false };
        assertActive();
        let confirmed115 = false;
        const commit = async () => {
            assertActive();
            if ((!automatic || automatic.readOnly) && this.inFlight.has(canonicalSubmissionResource(resource))) return false;
            if (await this.submissionReceipts.getRaw(key) !== previous.canonicalRaw
                || (previous.key !== key && await this.submissionReceipts.getRaw(previous.key) !== raw)) return false;
            assertActive();
            if (identity) this.assertSubmissionAccount(identity, await readIdentity(true));
            assertActive();
            if (automatic?.readOnly) return true;
            const attempt = { attemptId: pending.attemptId, providerId: pending.providerId, accountBinding: pending.accountBinding,
                ...(resolutionId && { resolutionId }) };
            const updated = await this.state.confirmOfflineSubmission({ ...attempt, resource });
            if (!updated && !receipt) return false;
            // Finish the local compare-and-set even if the dialog closed during the history write.
            // The caller's scope still gates all subsequent UI and cloud work.
            await this.submissionReceipts.write(key, "submitted", attempt, previous.canonicalRaw);
            await this.retireLegacyReceipt(key, previous);
            confirmed115 = updated && integrationId === "one115" && Boolean(receipt?.accountBinding);
            return true;
        };
        const locks = this.window.navigator?.locks;
        const saved = locks?.request ? await locks.request(await this.getSubmissionLockName(resource), { ifAvailable: true },
            (/** @type {any} */ lock) => lock ? commit() : false) : await commit();
        if (!saved) throw new Error("提交状态已更新，请重新核对");
        assertActive();
        // The live submitter already owns its payload and button. Only later checks restore it from history.
        if (confirmed115 && !this.inFlight.has(canonicalSubmissionResource(resource))) {
            await this.onConfirmed115?.({ attemptId: receipt.attemptId, resource }, scope, session);
        }
        return { raw, receipt, found: true };
    }
}
