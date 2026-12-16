// @ts-check
import { waitForSettlement } from "../core/async-settlement.js";
import { decryptData, encryptData } from "../core/credential-crypto.js";
import { sha256Digest } from "../core/serialized-data.js";
export const CREDENTIAL_KEYS = Object.freeze({
    installationSecret: "jhs_credential_install_secret",
    webDavPassword: "jhs_webdav_password",
    javdbToken: "jhs_appAuthorization",
    javdbDeviceSession: "jhs_javdb_app_device",
});

/** Same-realm fallback when Web Locks is unavailable. */
const connectionQueues = new Map();
const REVISION_DEPTH = 5, REVISION_PRUNE_LIMIT = 24;

/** @typedef {Array<string | null>} RevisionParents */
/** @typedef {{schema: number, parents: RevisionParents, value: string, revision: string}} DecodedRevision */
/** @typedef {{parents: RevisionParents, record?: any, decoded?: DecodedRevision}} RevisionNode */
/** @typedef {{nodes: Map<string, RevisionParents>, head: string | null, orphanIndexes: string[]}} RevisionMetadata */

/** @param {unknown} parents @param {string} revision */
function validRevisionParents(parents, revision) {
    return Array.isArray(parents) && parents.every(parent => parent === null || typeof parent === "string") && !parents.includes(revision);
}

/** @param {any} record @param {string} revision @param {Array<string | null>} parents */
async function revisionFingerprint(record, revision, parents) {
    const value = typeof record === "string" ? record : [record.schema, record.id, record.secret, record.ciphertext];
    const digest = await sha256Digest(JSON.stringify([revision, value, parents]));
    return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export class CredentialService extends EventTarget {
    /** @param {{getValue: (key: string, fallback?: unknown) => unknown, setValue: (key: string, value: unknown) => unknown, removeValue: (key: string) => unknown, listValues?: () => any, listenValue?: (key: string, callback: () => void) => any, unlistenValue?: (listener: any) => void}} storage @param {Storage} [legacyPageStorage] */
    constructor(storage, legacyPageStorage = globalThis.localStorage) {
        super();
        this.storage = storage;
        this.legacyPageStorage = legacyPageStorage;
        this.listener = storage.listenValue?.(CREDENTIAL_KEYS.javdbToken, () => { void this.notifyChanged(CREDENTIAL_KEYS.javdbToken); });
        /** @type {Map<string, string>} */ this.cleanupValues = new Map();
        /** @type {Map<string, string>} */ this.cleanupTargets = new Map();
        /** @type {Map<string, RevisionMetadata>} */ this.revisionMetadata = new Map();
    }
    /** Read the legacy key without replacing shared key material. */
    async installationSecret() {
        return String(await this.storage.getValue(CREDENTIAL_KEYS.installationSecret, "") || this.legacyPageStorage?.getItem?.(CREDENTIAL_KEYS.installationSecret) || "x7k9p3");
    }
    generateSecret() { return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))); }

    /** 历史密文认证失败不能降格为明文。 @param {string} value @param {string} [secret] */
    async decodeLegacy(value, secret) {
        const payload = value.replace(/^AES:/, "");
        let candidate = value.startsWith("AES:");
        try { candidate ||= /^[A-Za-z0-9+/]+={0,2}$/.test(payload) && atob(payload).length >= 28; } catch { /* Malformed Base64 can still be a legacy plaintext credential. */ }
        if (!candidate) return value;
        return decryptData(payload, secret || await this.installationSecret());
    }

    /** @param {any} record @returns {Promise<string>} */
    async decode(record) {
        if (record && typeof record === "object") {
            if (record.schema === 2 && typeof record.id === "string" && record.deleted === true && !Object.hasOwn(record, "secret") && !Object.hasOwn(record, "ciphertext")) return "";
            if (record.schema !== 2 || typeof record.id !== "string" || typeof record.secret !== "string" || typeof record.ciphertext !== "string") throw new Error("凭证格式无效");
            return decryptData(record.ciphertext, record.secret, false);
        }
        const value = String(record || "");
        if (!value) return "";
        return this.decodeLegacy(value);
    }
    /** @param {string} key @returns {Promise<string>} */
    async get(key) {
        try { return await this.decode(await this.storage.getValue(key, "")); }
        catch { return ""; }
    }
    /** Read the value and its non-secret revision from the same GM record. @param {string} key @returns {Promise<{exists: boolean, value: string, revision: string | null}>} */
    async readEntry(key) {
        const record = await this.storage.getValue(key, undefined);
        if (record !== undefined && typeof record !== "string" && (!record || typeof record !== "object")) throw new Error("凭证格式无效");
        const revision = record && typeof record === "object" && /** @type {any} */ (record).schema === 2 ? String(/** @type {any} */ (record).id || "") || null : null;
        return record === undefined ? { exists: false, value: "", revision: null } : { exists: true, value: await this.decode(record), revision };
    }
    /** @param {any} record @param {string} revision */
    async decodeRevision(record, revision) {
        if (typeof record !== "string" && (!record || typeof record !== "object")) throw new Error("凭证格式无效");
        const value = await this.decode(record);
        if (!value) return null;
        const node = JSON.parse(value);
        if (node?.schema !== 1 || !validRevisionParents(node.parents, revision) || typeof node.value !== "string") {
            throw new Error("连接修订版本不受支持");
        }
        return { schema: 1, parents: node.parents, value: node.value, revision };
    }

    /** Read immutable encrypted connection revisions, retaining concurrent branches. @param {string} key */
    async readVersioned(key) {
        return this.readRevisionGraph(key);
    }

    /** @param {string} key @param {boolean} [rebuild] @returns {Promise<{exists: boolean, value: string, revision: string | null}>} */
    async readRevisionGraph(key, rebuild = false) {
        const prefix = `${key}:revision:`, indexPrefix = `${key}:revision-index:`;
        // GM has no cross-origin transaction or prefix lookup. Enumerating keys discovers forks
        // from both current and legacy tabs, while validated immutable ancestry stays cached.
        const names = /** @type {string[]} */ (await this.storage.listValues?.() || []);
        const revisions = new Set(names.filter(name => name.startsWith(prefix)));
        const previous = rebuild ? undefined : this.revisionMetadata.get(key)?.nodes;
        /** @type {Map<string, RevisionNode>} */ const nodes = new Map();
        const retry = () => {
            if (!rebuild) return this.readRevisionGraph(key, true);
            throw new Error("连接修订关系已变化或无效，请重新读取");
        };
        for (const name of revisions) {
            const revision = name.slice(prefix.length);
            const cached = previous?.get(revision);
            if (cached) { nodes.set(revision, { parents: cached }); continue; }
            const record = /** @type {any} */ (await this.storage.getValue(name, undefined));
            if (record === undefined) return retry();
            const indexKey = indexPrefix + revision;
            // Membership comes from immutable revision keys. Missing or stale indexes are disposable.
            if (!rebuild) {
                try {
                    const index = /** @type {any} */ (await this.storage.getValue(indexKey, undefined));
                    if (index?.schema === 1 && validRevisionParents(index.parents, revision)
                        && index.fingerprint === await revisionFingerprint(record, revision, index.parents)) {
                        nodes.set(revision, { parents: index.parents, record });
                        continue;
                    }
                } catch { /* An index failure falls through to authenticated decoding. */ }
            }
            const decoded = await this.decodeRevision(record, revision);
            if (!decoded) continue;
            nodes.set(revision, { parents: decoded.parents, decoded });
            try {
                const fingerprint = await revisionFingerprint(record, revision, decoded.parents);
                await this.storage.setValue(indexKey, { schema: 1, parents: decoded.parents, fingerprint });
            } catch { /* The index is optional and never replaces the encrypted record. */ }
        }
        const parents = new Set([...nodes.values()].flatMap(node => node.parents));
        const heads = [...nodes.keys()].filter(revision => !parents.has(revision));
        if (nodes.size && !heads.length) return retry();
        const candidates = [];
        for (const revision of heads) {
            const head = /** @type {RevisionNode} */ (nodes.get(revision));
            const record = head.decoded ? null : head.record ?? await this.storage.getValue(prefix + revision, undefined);
            if (record === undefined) return retry();
            const node = head.decoded ?? await this.decodeRevision(record, revision);
            if (!node || JSON.stringify(node.parents) !== JSON.stringify(head.parents)) return retry();
            candidates.push(node);
        }
        this.revisionMetadata.set(key, {
            nodes: new Map([...nodes].map(([revision, node]) => [revision, node.parents])),
            head: candidates.length === 1 ? candidates[0].revision : null,
            orphanIndexes: names.filter(name => name.startsWith(indexPrefix) && !revisions.has(prefix + name.slice(indexPrefix.length))),
        });
        if (!candidates.length) return this.readEntry(key);
        if (candidates.length > 1) throw Object.assign(new Error("连接配置存在并发冲突，请选择保留的版本"), { code: "CONFIG_CONFLICT", candidates });
        return { exists: true, value: candidates[0].value, revision: candidates[0].revision };
    }

    /** Retire only authenticated ancestors, removing parents before their children. @param {string} key @param {string} head */
    async pruneRevisions(key, head) {
        const metadata = this.revisionMetadata.get(key);
        if (metadata?.head !== head) return;
        const { nodes, orphanIndexes } = metadata;
        const prefix = `${key}:revision:`, indexPrefix = `${key}:revision-index:`;
        const keep = new Set([head]);
        let frontier = [head];
        for (let depth = 1; depth < REVISION_DEPTH && frontier.length; depth++) {
            const next = [];
            for (const revision of frontier) for (const parent of nodes.get(revision) ?? []) {
                if (!parent || keep.has(parent) || !nodes.has(parent)) continue;
                keep.add(parent);
                next.push(parent);
            }
            frontier = next;
        }

        let budget = REVISION_PRUNE_LIMIT;
        if (nodes.size > keep.size) {
            const remaining = new Set(nodes.keys());
            /** @type {Map<string, string[]>} */ const children = new Map();
            const available = (/** @type {string | null} */ revision) => revision !== null && remaining.has(revision);
            const roots = [];
            for (const [revision, parents] of nodes) {
                if (!parents.some(available)) roots.push(revision);
                for (const parent of parents) {
                    if (parent === null || !remaining.has(parent)) continue;
                    const successors = children.get(parent) ?? [];
                    successors.push(revision);
                    children.set(parent, successors);
                }
            }
            for (let index = 0; index < roots.length && budget; index++) {
                const revision = roots[index], successors = children.get(revision);
                if (keep.has(revision) || !successors?.length) continue;
                const record = await this.storage.getValue(prefix + revision, undefined);
                if (record !== undefined) {
                    const original = await this.decodeRevision(record, revision);
                    const child = await this.storage.getValue(prefix + successors[0], undefined);
                    if (!original || JSON.stringify(original.parents) !== JSON.stringify(nodes.get(revision)) || child === undefined) continue;
                    const witness = await this.decodeRevision(child, successors[0]);
                    if (!witness?.parents.includes(revision)) continue;
                    await this.storage.removeValue(prefix + revision);
                    if (await this.storage.getValue(prefix + revision, undefined) !== undefined) continue;
                }
                remaining.delete(revision);
                await this.storage.removeValue(indexPrefix + revision);
                budget--;
                for (const successor of successors) if (!nodes.get(successor)?.some(available)) roots.push(successor);
            }
        }
        for (const indexKey of orphanIndexes.slice(0, budget)) {
            const revisionKey = prefix + indexKey.slice(indexPrefix.length);
            if (await this.storage.getValue(revisionKey, undefined) === undefined) await this.storage.removeValue(indexKey);
        }
    }
    /** Compare inside the origin lock; immutable siblings preserve cross-origin races. @param {string} key @param {string} value @param {string | null | string[]} expected */
    async setVersioned(key, value, expected) {
        const save = async () => {
            let revisions;
            try {
                const entry = await this.readVersioned(key);
                revisions = [entry.revision];
            } catch (error) {
                if (!Array.isArray(expected) || /** @type {any} */ (error)?.code !== "CONFIG_CONFLICT") throw error;
                revisions = /** @type {any} */ (error).candidates.map((/** @type {any} */ node) => node.revision);
            }
            const parents = Array.isArray(expected) ? expected : [expected];
            if (JSON.stringify([...revisions].sort()) !== JSON.stringify([...parents].sort())) {
                throw Object.assign(new Error("连接已被其他页面修改，当前草稿已保留"), { code: "CONFIG_CONFLICT" });
            }
            const revision = crypto.randomUUID();
            await this.set(`${key}:revision:${revision}`, JSON.stringify({ schema: 1, parents, value }));
            // The immutable revision is authoritative if the compatibility mirror fails.
            try { await this.set(key, value); }
            catch { await this.notifyChanged(key); }
            const current = await this.readVersioned(key);
            if (current.revision !== revision) throw Object.assign(new Error("连接配置已变化，请重新读取"), { code: "CONFIG_CONFLICT" });
            try { await this.pruneRevisions(key, revision); }
            catch { /* Maintenance can resume on the next confirmed write. */ }
            return current;
        };
        const locks = /** @type {any} */ (globalThis.navigator?.locks);
        if (locks?.request) return locks.request(`jhs_connection:${key}`, save);
        const pending = waitForSettlement(connectionQueues.get(key)).then(save);
        connectionQueues.set(key, pending);
        try { return await pending; }
        finally { if (connectionQueues.get(key) === pending) connectionQueues.delete(key); }
    }
    /** Notifications never contain the credential value. @param {string} key */
    async notifyChanged(key) {
        try {
            const record = /** @type {any} */ (await this.storage.getValue(key, undefined));
            this.dispatchEvent(new CustomEvent("credentials.changed", { detail: { key, revision: record?.schema === 2 ? record.id : null } }));
        } catch { /* A successful credential write must keep its result. */ }
    }
    dispose() { if (this.listener != null) this.storage.unlistenValue?.(this.listener); }
    /** Replace explicitly supplied credentials, restoring the protected original record if the related operation fails. Caller serializes access to this key. @template T @param {string} key @param {string} value @param {() => Promise<T>} operation @returns {Promise<T>} */
    async replaceWithRollback(key, value, operation) {
        const previous = await this.storage.getValue(key, undefined);
        try {
            await this.set(key, value);
            return await operation();
        } catch (error) {
            try {
                if (previous === undefined) await this.storage.removeValue(key);
                else await this.storage.setValue(key, previous);
                if (JSON.stringify(await this.storage.getValue(key, undefined)) !== JSON.stringify(previous)) throw new Error("凭证恢复回读校验失败");
            } catch (rollbackError) {
                throw new AggregateError([error, rollbackError], "凭证保存失败，原记录恢复失败，请重新保存连接信息");
            }
            throw error;
        }
    }
    /** @param {string} key @param {string} value */
    async set(key, value, options = /** @type {{assertActive?: () => void}} */ ({})) {
        options.assertActive?.();
        const plaintext = String(value || "");
        if (!plaintext) { await this.remove(key); return ""; }
        const secret = this.generateSecret();
        const record = { schema: 2, id: crypto.randomUUID(), secret, ciphertext: await encryptData(plaintext, secret) };
        options.assertActive?.();
        await this.storage.setValue(key, record);
        const actual = await this.storage.getValue(key, "");
        if (JSON.stringify(actual) !== JSON.stringify(record) || await this.decode(actual) !== plaintext) throw new Error("凭证存储回读校验失败");
        await this.notifyChanged(key);
        return plaintext;
    }
    /** @param {string} key */
    async remove(key) {
        const record = { schema: 2, id: crypto.randomUUID(), deleted: true };
        await this.storage.setValue(key, record);
        const actual = await this.storage.getValue(key, "");
        if (JSON.stringify(actual) !== JSON.stringify(record) || await this.decode(actual) !== "") throw new Error("凭证删除回读校验失败");
        await this.notifyChanged(key);
    }

    /** @param {any} settings @param {{deferCleanup?: boolean}} [options] */
    async migrateLegacy(settings, options = {}) {
        const legacySecret = this.legacyPageStorage?.getItem?.(CREDENTIAL_KEYS.installationSecret) || "";
        const decodeLegacy = (/** @type {string} */ value) => this.decodeLegacy(value, legacySecret);
        const issues = [];
        /** @type {Record<string, string>} */ const settingValues = {};
        /** @type {string[]} */ const pageKeys = [];
        const snapshot = settings?.snapshot?.() || {};
        const token = this.legacyPageStorage?.getItem?.(CREDENTIAL_KEYS.javdbToken) || "";
        const password = String(snapshot.webDavPassword || "");
        for (const [key, source] of [[CREDENTIAL_KEYS.javdbToken, token], [CREDENTIAL_KEYS.webDavPassword, password]]) {
            let stored;
            try { stored = await this.storage.getValue(key, ""); }
            catch { issues.push({key, code:"CREDENTIAL_MIGRATION_READ_FAILED"}); continue; }
            if (!stored && !source) continue;
            if (stored && typeof stored === "object" && (key === CREDENTIAL_KEYS.javdbToken || !source || /** @type {any} */ (stored).deleted === true)) continue;
            let value, sourceValue;
            try {
                value = stored ? await this.decode(stored) : await decodeLegacy(source);
                if (stored && typeof stored === "string" && key === CREDENTIAL_KEYS.javdbToken) value = await decodeLegacy(value);
                sourceValue = source ? await decodeLegacy(source) : "";
            } catch {
                issues.push({ key, code: "LEGACY_CREDENTIAL_UNREADABLE" });
                continue;
            }
            try { if (!stored || typeof stored === "string") await this.set(key, value); }
            catch { issues.push({key, code:"CREDENTIAL_MIGRATION_WRITE_FAILED"}); continue; }
            // Different origins may have different legacy values; preserve conflicts.
            if (source && value === sourceValue && await this.get(key) === value) {
                this.cleanupTargets.set(key, value);
                if (key === CREDENTIAL_KEYS.webDavPassword) settingValues.webDavPassword = source;
            }
        }
        const cleanup = await this.validateLegacyCleanup({ settingKeys: Object.keys(settingValues), settingValues, pageKeys });
        if (!options.deferCleanup) {
            if (cleanup.settingKeys.length && settings?.update) await settings.update((/** @type {Record<string, unknown>} */ draft) => {
                for (const key of cleanup.settingKeys) if (draft[key] === settingValues[key]) delete draft[key];
            });
            await this.cleanupLegacyPageStorage(cleanup.pageKeys, settings);
        }
        return { migrated: Boolean(token || password || legacySecret), cleanup, issues };
    }
    /** Revalidate destinations immediately before the deferred settings cleanup. @param {any} cleanup */
    async validateLegacyCleanup(cleanup) {
        /** @type {string[]} */
        const settingKeys = [];
        if (!globalThis.navigator?.locks?.request) return { ...cleanup, settingKeys };
        for (const key of cleanup.settingKeys || []) {
            if (key === "webDavPassword" && this.cleanupTargets.has(CREDENTIAL_KEYS.webDavPassword) && await this.get(CREDENTIAL_KEYS.webDavPassword) === this.cleanupTargets.get(CREDENTIAL_KEYS.webDavPassword)) settingKeys.push(key);
        }
        return { ...cleanup, settingKeys };
    }
    /** 保留不可原子比较删除的页面旧源及其密钥，仅释放本次迁移的内存凭证。 */
    async cleanupLegacyPageStorage(/** @type {string[]} */ keys = [], /** @type {any} */ settings = null) {
        this.cleanupValues.clear();
        this.cleanupTargets.clear();
    }
}
