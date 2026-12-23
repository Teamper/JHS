// @ts-check
import { handoffVerification, listenForVerification } from "./offline-verification-handoff.js";
import { openOwnedDialog } from "../../core/dialog-shell.js";
import { offlineErrorLabel } from "../../core/offline-error-label.js";
import { OFFLINE_PROVIDER_INTEGRATIONS } from "../../core/offline-submission-state.js";

import { PRODUCT_NAMES } from "../../core/product-names.js";
import { isAbortError, JhsError } from "../../core/jhs-error.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";

import { parseBooleanSetting } from "../../core/feature-helpers.js";
import { readListItem } from "../../core/list-item-reader.js";
import { resolveMovieContext } from "../../core/movie-context.js";
import { extractInfoHash, parseEd2kFile, requireTorrentHash } from "../../core/info-hash.js";
import { normalizeCloudSetting } from "../../services/resource-settings-service.js";
import { getDetailResourceAdapter } from "../../ui/detail/detail-resource-adapter.js";
import { OFFLINE_FILES_CSS, open115OfflineFilesDialog } from "../../ui/detail/one115-offline-files-dialog.js";
import { OfflineProviderRegistry } from "./offline-provider-registry.js";

/** @typedef {import("../../contracts/offline-files.js").OfflineSelection} OfflineSelection */
/** @typedef {any} JQueryHandle */
/** @typedef {{provider: any, availability: any}} OfflineCandidate */
/** @typedef {{binding:string, accountId?:string, token?:string}} SubmissionAccount */
/** @typedef {{isActive?:()=>boolean, onMutationDispatch?:()=>void, onResolved?:(id:string)=>Promise<void>, selection?:OfflineSelection, account?:SubmissionAccount|null}} ProviderSubmitOptions */

/** @param {string} resource */
function canonicalSubmissionResource(resource) {
    const value = resource.trim(), hash = /^magnet:/i.test(value) ? extractInfoHash(value) : null;
    return hash ? `magnet:?xt=urn:btih:${hash.toLowerCase()}` : value;
}

/** @param {string} resource */
function ed2kHash(resource) {
    return parseEd2kFile(resource)?.hash ?? null;
}

/** Owns offline providers, detail controls, and submission state inside the External Bridge Feature. */
export class UnifiedOfflineController {
    /** @param {{document?:Document, window?:any, storage?:import("../../services/storage-service.js").StorageService, route?:string, site?:string, hostAdapter:any, offline:any, verify?:any, submissionReceipts?:any, submissionSession?:()=>number|null, dialog:any, state:any, settings:any, styles:any, events:any, pan123Credential:any, ui:any, notifications:any, diagnostics:any, scope:any}} options */
    constructor(options) {
        this.document = options.document ?? globalThis.document;
        this.window = options.window ?? this.document?.defaultView ?? globalThis.window;
        this.route = options.route ?? "unknown";
        this.site = options.site ?? options.hostAdapter?.site ?? "unknown";
        this.hostAdapter = options.hostAdapter;
        this.offline = options.offline;
        this.storage = options.storage;
        this.verify = options.verify ?? null;
        this.submissionReceipts = options.submissionReceipts;
        this.submissionSession = options.submissionSession;
        this.dialog = options.dialog;
        this.state = options.state;
        this.settings = options.settings;
        this.styles = options.styles;
        this.events = options.events;
        this.pan123Credential = options.pan123Credential;
        this.ui = options.ui;
        this.notifications = options.notifications;
        this.diagnostics = options.diagnostics;
        this.scope = options.scope;
        this.registry = new OfflineProviderRegistry();
        this.BUTTON_COOLDOWN_MS = 1800;
        this.SUBMISSION_RECEIPT_MS = 24 * 60 * 60 * 1000;
        this.started = false;
        this.disposed = false;
        this.managedByFeature = true;
        this._legacyPluginsReady = false;
        this._ownedNativeButtons = new Set();
        this._pendingButtonTimers = new Set();
        this._cleanupReleases = new Set();
        this._inFlightResources = new Set();
        this._submittedResources = new Set();
        this._loginLinks = new Map();
    }

    getName() { return "UnifiedOfflinePlugin"; }
    get lifecycleScope() { return this.scope; }
    set lifecycleScope(value) { this.scope = value; }

    /** Register a cleanup with the Feature scope and retain an early-dispose handle. */
    /** @param {() => void} cleanup */
    ownCleanup(cleanup) {
        const release = this.scope.addCleanup(() => {
            this._cleanupReleases.delete(release);
            cleanup();
        });
        this._cleanupReleases.add(release);
        return release;
    }

    /** Preserve the narrow service reads used by existing history UI and diagnostics. */
    /** @param {string} name */
    getRuntimeService(name) {
        const services = /** @type {Record<string, any>} */ ({ settings: this.settings, state: this.state, offline: this.offline, pan123Credential: this.pan123Credential, dialog: this.dialog, events: this.events, scope: () => this.scope });
        if (!Object.prototype.hasOwnProperty.call(services, name)) throw new Error(`UnifiedOfflinePlugin 未声明运行时依赖 ${name}`);
        return services[name];
    }

    getJQuery() { return this.ui?.jquery; }

    /** @param {string} source @param {unknown} error */
    recordError(source, error) {
        this.diagnostics?.recordError?.({ source, featureId: "external-bridge", message: error instanceof Error ? error.message : String(error) });
    }

    /** Start providers and listeners after the Feature scope has been created. */
    start() {
        this.scope.assertActive();
        if (this.started) return true;
        if (!["javdb", "javbus"].includes(this.site)) return false;
        this.started = true;
        this.disposed = false;
        this.scope.addCleanup(() => this.dispose());
        try {
            const removeStyle = this.styles?.register?.("jhs-external-bridge-offline-feature", this.initCss());
            if (typeof removeStyle === "function") this.ownCleanup(removeStyle);
            this.registerProviders();
            this.offline.login115?.start(this.window, this.settings, this.scope,
                (/** @type {LifecycleScope} */ scope) => this.offline.checkAccount("one115", { scope }));
            this.bindSubmit();
            if (this.route === "list" && this.verify?.afterSubmit) {
                const stop = listenForVerification(this.window, this.storage, (payload, movie) => {
                    if (this.disposed || this.scope.disposed) return;
                    const settings = this.settings.snapshot();
                    if (settings.enable115Offline !== true || settings.enable115OfflineVerify !== true) return;
                    void this.runPostSubmitVerify(payload, movie);
                    const prefix = movie?.carNum ? `${movie.carNum} · ` : "";
                    this.notifications?.info?.(`${prefix}115 离线任务已转到列表页核验，可关闭详情弹窗`);
                });
                if (stop) this.ownCleanup(stop);
            }
            if (typeof this.settings?.addEventListener === "function") {
                this.ownCleanup(this.scope.listen(this.settings, "settings.changed", (/** @type {any} */ event) => {
                    if (event.detail?.names?.some((/** @type {string} */ name) => ["enable123Offline", "enable115Offline"].includes(name)) && this._legacyPluginsReady) this.injectNativeButtons();
                    if (event.detail?.names?.includes("enable115LoginRedirect") && !parseBooleanSetting(this.getSetting("enable115LoginRedirect", false), false)) this.clear115LoginLinks();
                }));
            }
            this.ownCleanup(() => this.getJQuery()?.(this.document).off("click.jhsUnifiedOffline", ".jhs-offline-btn"));
            if (this.route === "detail") {
                this.ownCleanup(this.events?.on?.("magnet-items-updated", () => {
                    if (this._legacyPluginsReady) this.injectNativeButtons();
                }) ?? (() => {}));
                this.ownCleanup(this.events?.on?.("jhs-features-ready", () => {
                    this._legacyPluginsReady = true;
                    this.injectNativeButtons();
                }) ?? (() => {}));
            }
            return true;
        } catch (error) {
            this.dispose();
            throw error;
        }
    }

    initCss() {
        return '.jhs-offline-btn.loading,.jhs-offline-btn[aria-busy="true"]{cursor:wait}.jhs-offline-btn[aria-disabled="true"]{cursor:not-allowed}.jhs-offline-native{margin-left:var(--jhs-space-2);padding:var(--jhs-space-1) var(--jhs-space-2)}.jhs-offline-chooser-actions{justify-content:flex-end;margin-top:var(--jhs-space-3)}' + OFFLINE_FILES_CSS;
    }

    registerProviders() {
        const credential = this.pan123Credential;
        this.registry.register({
            id: "123", name: PRODUCT_NAMES.pan123, capabilities: ["magnet"], retryPolicy: { automaticAttempts: 0 },
            isEnabled: () => parseBooleanSetting(this.getSetting("enable123Offline", true), false),
            getAvailability: async () => await credential.getStoredToken()
                ? { available: true, authState: "ready", reason: "授权已同步" }
                : { available: false, authState: "token-missing", reason: "尚未同步 123 授权" },
            submit: async (/** @type {string} */ resource, /** @type {any} */ _info, /** @type {ProviderSubmitOptions} */ options = {}) => {
                const token = options.account?.token ?? await credential.getStoredToken();
                if (this.scope.disposed || options.isActive?.() === false) throw Object.assign(new Error("界面已关闭，未提交任务"), { code: "SUBMIT_CANCELLED" });
                if (!parseBooleanSetting(this.getSetting("enable123Offline", true), false)) throw Object.assign(new Error("123 离线服务已关闭，未提交任务"), { code: "SERVICE_DISABLED" });
                if (!token) throw Object.assign(new Error("尚未同步 123 授权"), { code: "TOKEN_MISSING" });
                return this.offline.submitWithIntegration("pan123", resource, { token, scope: this.scope, onResolved: options.onResolved, onMutationDispatch: () => {
                    if (!parseBooleanSetting(this.getSetting("enable123Offline", true), false)) throw new JhsError("ABORTED", "123 离线服务已关闭，未提交任务");
                    options.onMutationDispatch?.();
                } });
            },
            openUrl: () => this.offline.getIntegrationHomeUrl("pan123"),
        });
        this.registry.register({
            id: "115", name: PRODUCT_NAMES.one115, capabilities: ["magnet", "ed2k"], retryPolicy: { automaticAttempts: 0 },
            isEnabled: () => parseBooleanSetting(this.getSetting("enable115Offline", false), false),
            getAvailability: async () => this.offline.login115?.state === "ready"
                ? { available: true, authState: "ready", reason: "最近已确认登录" }
                : { available: true, authState: "unknown", reason: "提交时确认登录状态" },
            submit: (/** @type {string} */ resource, /** @type {any} */ _info, /** @type {ProviderSubmitOptions} */ options = {}) => {
                if (this.scope.disposed || options.isActive?.() === false) throw Object.assign(new Error("界面已关闭，未提交任务"), { code: "SUBMIT_CANCELLED" });
                if (!parseBooleanSetting(this.getSetting("enable115Offline", false), false)) throw Object.assign(new Error("115 离线服务已关闭，未提交任务"), { code: "SERVICE_DISABLED" });
                const assertSelection = () => {
                    if (this.needsFileSelection(resource) !== Boolean(options.selection)) {
                        throw new JhsError("ABORTED", "文件选择设置已变化，请重新提交");
                    }
                };
                assertSelection();
                const folderId = normalizeCloudSetting("oneOneFiveOfflineFolderId", this.getSetting("oneOneFiveOfflineFolderId", ""));
                return this.offline.submitWithIntegration("one115", resource, {
                    scope: this.scope, expectedAccountId: options.account?.accountId,
                    ...(folderId && { folderId }), ...(options.selection && { selection: options.selection }),
                    onMutationDispatch: () => {
                        assertSelection();
                        if (!parseBooleanSetting(this.getSetting("enable115Offline", false), false)) throw new JhsError("ABORTED", "115 离线服务已关闭，未提交任务");
                        options.onMutationDispatch?.();
                    },
                });
            },
            openUrl: () => this.offline.getIntegrationHomeUrl("one115"),
        });
        this.window.offlineProviderRegistry = this.registry;
    }

    /** @param {string} key @param {unknown} fallback */
    getSetting(key, fallback) {
        const value = this.settings?.snapshot?.()[key];
        return value === undefined ? fallback : value;
    }

    /** Resolve only the built-in 115 login origin. */
    get115LoginUrl() {
        try {
            const url = new URL(this.offline.getIntegrationHomeUrl("one115"));
            return url.protocol === "https:" && !url.username && !url.password ? url.origin : null;
        } catch { return null; }
    }

    /** Remove login guidance owned by this feature. */
    clear115LoginLinks() {
        for (const link of this._loginLinks.values()) link.remove();
        this._loginLinks.clear();
    }

    /** Show a safe login link beside the failed submission control. @param {Element | null | undefined} button @param {string} url @param {string} [name] */
    show115LoginLink(button, url, name = /** @type {string} */ (PRODUCT_NAMES.one115)) {
        if (!button?.isConnected || this.scope.disposed) return;
        const link = this.document.createElement("a");
        link.className = "jhs-btn jhs-btn--ghost jhs-115-login-link";
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = `登录 ${name}`;
        link.title = url;
        button.insertAdjacentElement("afterend", link);
        this._loginLinks.set(button, link);
    }

    bindSubmit() {
        const $ = this.getJQuery();
        if (!$) return;
        $(this.document).off("click.jhsUnifiedOffline", ".jhs-offline-btn").on("click.jhsUnifiedOffline", ".jhs-offline-btn", async (/** @type {any} */ event) => {
            event.preventDefault();
            event.stopPropagation();
            const button = $(event.currentTarget), resource = button.attr("data-resource") || button.attr("data-magnet") || button.closest(".magnet-result,.item,td").find('a[href^="magnet:"],a[href^="ed2k:"]').first().attr("href");
            resource ? await this.submitResource(event, resource, button) : this.notifications.error("未找到可提交资源");
        });
    }

    injectNativeButtons() {
        const $ = this.getJQuery(), adapter = getDetailResourceAdapter(this.hostAdapter, { jquery: $, isDetailPage: this.route === "detail" });
        if (!$ || !adapter || this.scope.disposed) return;
        const enable115 = parseBooleanSetting(this.getSetting("enable115Offline", false), false);
        if (!parseBooleanSetting(this.getSetting("enable123Offline", true), true) && !enable115) {
            for (const button of this._ownedNativeButtons) button.remove();
            this._ownedNativeButtons.clear();
            return;
        }
        adapter.rows().forEach((/** @type {Element} */ row) => {
            const resource = adapter.getResource(row), target = adapter.getActionTarget(row);
            if (!target?.length || $(row).closest(".magnet-container,.jhs-review-panel,.movie-detail-container").length) return;
            const owner = `native-${adapter.site}`;
            let button = $(row).find(`.jhs-offline-btn[data-jhs-offline-owner="${owner}"]`).first();
            $(row).find(`.jhs-offline-btn[data-jhs-offline-owner="${owner}"]`).not(button).remove();
            if (!resource || (!enable115 && /^ed2k:/i.test(resource))) {
                if (button.length) {
                    this._ownedNativeButtons.delete(button[0]);
                    button.remove();
                }
                return;
            }
            if (!button.length) {
                button = $('<button type="button" class="jhs-btn jhs-btn--secondary jhs-offline-btn jhs-offline-native">离线</button>').attr("data-jhs-offline-owner", owner);
                this._ownedNativeButtons.add(button[0]);
            }
            button.attr("data-resource", resource);
            target.append(button);
        });
    }

    /** @param {unknown} event @param {any[]} candidates @returns {Promise<any|null>} */
    async chooseCandidate(event, candidates) {
        if (candidates.length === 1) return candidates[0];
        if (this.scope.disposed) return null;
        const mode = this.getSetting("offlineProviderMode", "ask"), preferred = candidates.find((candidate) => candidate.provider.id === mode);
        if (preferred) return preferred;
        const $ = this.getJQuery();
        const dialogScope = new LifecycleScope("offline-choose-candidate");
        const releaseParent = this.ownCleanup(() => dialogScope.dispose());
        return new Promise((resolve, reject) => {
            const content = $('<div class="jhs-form-dialog jhs-ui"><div class="jhs-toolbar"></div><div class="jhs-toolbar jhs-offline-chooser-actions"></div></div>');
            const toolbar = content.find(".jhs-toolbar").eq(0);
            const footer = content.find(".jhs-toolbar").eq(1);
            let settled = false;
            /** @type {Array<() => void>} */
            const unsubscribes = [];
            /** @param {any|null} value */
            const finish = (value) => {
                if (settled) return;
                settled = true;
                while (unsubscribes.length) unsubscribes.pop()?.();
                releaseParent();
                dialogScope.dispose();
                resolve(value);
            };
            dialogScope.addCleanup(() => finish(null));
            const authLabel = (/** @type {any} */ availability) => {
                if (availability?.authState === "ready") return "已就绪";
                if (availability?.authState === "token-missing") return "未授权";
                if (availability?.authState === "login-required") return "未登录";
                return "状态未知";
            };
            candidates.forEach(candidate => {
                const button = $('<button type="button" class="jhs-btn jhs-btn--secondary"></button>').on("click", () => finish(candidate));
                const show = (/** @type {string} */ label) => button.text(`${candidate.provider.name} · ${label}`);
                if (candidate.provider.id === "115" && this.offline.login115) {
                    const unsub = this.offline.login115.subscribe(show);
                    if (typeof unsub === "function") unsubscribes.push(unsub);
                } else show(authLabel(candidate.availability));
                toolbar.append(button);
            });
            const cancelBtn = $('<button type="button" class="jhs-btn jhs-btn--ghost">取消</button>').on("click", () => finish(null));
            footer.append(cancelBtn);
            content.hide().appendTo(this.document.body);
            try {
                openOwnedDialog(this.dialog, dialogScope, {
                    root: content[0], type: 1, title: "选择离线服务", content, scrollbar: false,
                    ui: { size: "compact", body: "scroll" },
                    success: (/** @type {unknown} */ _root, /** @type {number} */ id) => {
                        content.show();
                        this.ui.setupEscClose?.(id);
                    },
                    end: () => finish(null),
                });
            } catch (error) {
                content.remove();
                releaseParent();
                dialogScope.dispose();
                reject(error);
            }
        });
    }

    /** @param {string} resource */
    needsFileSelection(resource) {
        return /^magnet:/i.test(resource) && parseBooleanSetting(this.getSetting("enable115OfflineFileSelection", false), false);
    }

    /** @param {string} resource @param {() => boolean} active @returns {Promise<OfflineSelection | null>} */
    async choose115Files(resource, active) {
        let infoHash;
        try { infoHash = requireTorrentHash(resource); }
        catch {
            this.notifications.error("磁力链接需要唯一有效的 BTIH，未提交任务");
            return null;
        }
        const scope = new LifecycleScope("one115-offline-selection");
        const release = this.ownCleanup(() => scope.dispose());
        const enabled = () => active() && this.needsFileSelection(resource) && parseBooleanSetting(this.getSetting("enable115Offline", false), false);
        /** @type {OfflineSelection["files"]} */
        let files = [];
        let cancelLoad = () => {};
        /** @param {File} [file] */
        const load = async (file) => {
            cancelLoad();
            scope.assertActive();
            if (!enabled()) throw new JhsError("ABORTED", "离线服务已关闭");
            const request = new LifecycleScope("one115-offline-metadata");
            const cancel = scope.addCleanup(() => request.dispose());
            cancelLoad = cancel;
            try {
                const result = await this.offline.load115OfflineFiles(resource, { scope: request, file });
                request.assertActive();
                if (!enabled()) throw new JhsError("ABORTED", "离线服务已关闭");
                files = result;
                return files;
            } finally { cancel(); }
        };
        try {
            if (this.settings?.addEventListener) scope.listen(this.settings, "settings.changed", () => { if (!enabled()) release(); });
            const indices = await open115OfflineFilesDialog({
                document: this.document, jquery: this.getJQuery(), ui: this.ui, dialog: this.dialog, scope,
                loadOnline: () => load(), loadLocal: load,
            });
            return indices?.length && files.length && !scope.disposed && enabled() ? { infoHash, files, indices } : null;
        } finally { release(); }
    }

    /** @param {JQueryHandle} button @param {any} [explicitContext] */
    getVideoInfo(button, explicitContext = null) {
        const trigger = button?.[0] || button;
        const item = this.hostAdapter?.locateListItems?.().find((/** @type {Element} */ card) => trigger && card.contains(trigger));
        const result = resolveMovieContext({
            explicitContext, trigger,
            listResolver: () => item ? readListItem(item) : null,
            nativeResolver: () => this.route === "detail" ? this.hostAdapter?.readMovieInfo?.() ?? this.hostAdapter?.readMovieRef?.() : null,
            legacyResolver: () => this.hostAdapter?.readMovieInfo?.() ?? this.hostAdapter?.readMovieRef?.(),
            logger: (message, context) => this.diagnostics?.recordError?.({ source: "offline-movie-context", featureId: "external-bridge", message, context }),
        });
        return result.context;
    }

    /** @param {Element|null} root */
    getOwningLayerIndex(root) {
        let node = root;
        while (node) {
            const match = /^layui-layer(\d+)$/.exec(node.id || "");
            if (match) return Number(match[1]);
            node = node.parentElement;
        }
        return null;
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

    /** Keep a cross-tab receipt outside the IndexedDB history write that may fail after cloud success. */
    /** @param {string} resource */
    async getSubmissionReceiptKey(resource) {
        const digest = this.submissionReceipts && await this.getSubmissionDigest(canonicalSubmissionResource(resource));
        return digest ? `jhs_offline_receipt_v1:${digest}` : null;
    }

    /** Read active receipts written by older installations using the original URL.
     * @param {string} key @param {string} resource */
    async readSubmissionReceipt(key, resource) {
        const receipts = this.submissionReceipts;
        const canonicalRaw = await receipts.getRaw(key);
        const receipt = await receipts.read(key, this.SUBMISSION_RECEIPT_MS);
        const original = resource.trim();
        if (!receipt && original !== canonicalSubmissionResource(original)) {
            const legacyKey = `jhs_offline_receipt_v1:${await this.getSubmissionDigest(original)}`;
            const raw = await receipts.getRaw(legacyKey);
            if (raw) {
                const legacy = await receipts.read(legacyKey, this.SUBMISSION_RECEIPT_MS);
                if (legacy) return { key: legacyKey, raw, canonicalRaw, receipt: legacy };
            }
        }
        return { key, raw: canonicalRaw, canonicalRaw, receipt };
    }

    /** @param {string} key @param {{key:string,raw:string|null}} previous */
    async retireLegacyReceipt(key, previous) {
        if (key !== previous.key && await this.submissionReceipts.getRaw(previous.key) === previous.raw) {
            await this.submissionReceipts.restore(previous.key, null);
        }
    }

    /** @param {string} providerId @param {import("../../core/lifecycle-scope.js").LifecycleScope} scope @returns {Promise<SubmissionAccount>} */
    async getSubmissionAccount(providerId, scope) {
        const accountId = providerId === "115" ? (await this.offline.getAccountIdentity("one115", { scope })).accountId : undefined;
        const token = providerId === "123" ? await this.pan123Credential.getStoredToken() : undefined;
        const identity = accountId || token;
        if (!identity) throw new JhsError("AUTH_REQUIRED", "请先登录所选云盘");
        const binding = await this.getSubmissionDigest(JSON.stringify(["offline-account-v1", providerId, identity]));
        if (!binding) throw new Error("无法保存云盘账号核对信息");
        return { binding, accountId, token };
    }

    /** @param {number|null|undefined} captured */
    isSubmissionSession(captured) {
        return captured !== null && this.submissionSession?.() === captured;
    }

    /** @param {string | undefined} recorded @param {string | undefined} current */
    assertSubmissionAccount(recorded, current) {
        if (!recorded) throw Object.assign(new Error("旧提交缺少原账号信息，请打开云盘核对"), { code: "SUBMISSION_ACCOUNT_UNVERIFIED" });
        if (recorded !== current) throw Object.assign(new Error("当前云盘授权与提交时不同，请用原账号核对"), { code: "SUBMISSION_ACCOUNT_CHANGED" });
    }

    /** @param {string} resource @param {import("../../core/lifecycle-scope.js").LifecycleScope} scope @param {string} [attemptId] @param {{providerId:string,resolutionId?:string}} [legacyAttempt] */
    async checkPendingSubmission(resource, scope, attemptId, legacyAttempt) {
        const session = this.submissionSession?.();
        const assertActive = () => {
            scope.assertActive();
            if (!this.isSubmissionSession(session)) throw new JhsError("ABORTED", "云盘登录已变化，请重新核对");
        };
        const key = await this.getSubmissionReceiptKey(resource);
        if (!key) return null;
        const previous = await this.readSubmissionReceipt(key, resource);
        const { raw, receipt } = previous;
        if (receipt && (receipt.state !== "pending" || (attemptId && receipt.attemptId !== attemptId))) return null;
        const pending = receipt ?? (legacyAttempt && attemptId ? { ...legacyAttempt, attemptId } : null);
        const integrationId = pending && OFFLINE_PROVIDER_INTEGRATIONS.get(pending.providerId);
        if (!integrationId) return null;
        assertActive();
        let token;
        if (this.submissionSession) {
            if (!pending.accountBinding) this.assertSubmissionAccount(pending.accountBinding, undefined);
            const account = await this.getSubmissionAccount(pending.providerId, scope);
            this.assertSubmissionAccount(pending.accountBinding, account.binding);
            token = account.token;
        } else if (integrationId === "pan123") token = await this.pan123Credential.getStoredToken();
        assertActive();
        const ed2k = integrationId === "one115" ? ed2kHash(resource.trim()) : null;
        const hash = integrationId === "one115" ? ed2k ?? extractInfoHash(resource) : null;
        const resolutionId = integrationId === "pan123" ? pending.resolutionId : null;
        let found = false;
        if (hash || resolutionId) {
            let seen = 0;
            for (let page = 1; page <= 10; page++) {
                const { items, total } = await this.offline.listTasks(integrationId, { token, page, scope, includeEvidence: Boolean(resolutionId || ed2k) });
                assertActive();
                seen += items.length;
                found = items.some((/** @type {{id:string,resourceId?:string,resourceUrl?:string}} */ task) => resolutionId
                    ? task.resourceId === resolutionId : task.id.toUpperCase() === hash || (ed2k && ed2kHash(task.resourceUrl ?? "") === ed2k));
                if (found || !items.length || seen >= total || !Number.isFinite(total)) break;
            }
        }
        if (!found) {
            return { raw, receipt, found: false };
        }
        const commit = async () => {
            assertActive();
            if (this._inFlightResources.has(canonicalSubmissionResource(resource)) || await this.submissionReceipts.getRaw(key) !== previous.canonicalRaw
                || (previous.key !== key && await this.submissionReceipts.getRaw(previous.key) !== raw)) return false;
            assertActive();
            const attempt = { attemptId: pending.attemptId, providerId: pending.providerId, accountBinding: pending.accountBinding };
            const updated = await this.state.confirmOfflineSubmission({ ...attempt, resource });
            if (!updated && !receipt) return false;
            await this.submissionReceipts.write(key, "submitted", attempt, previous.canonicalRaw);
            await this.retireLegacyReceipt(key, previous);
            return true;
        };
        const locks = this.window.navigator?.locks;
        const saved = locks?.request ? await locks.request(await this.getSubmissionLockName(resource), { ifAvailable: true },
            (/** @type {any} */ lock) => lock ? commit() : false) : await commit();
        if (!saved) throw new Error("提交状态已更新，请重新核对");
        return { raw, receipt, found: true };
    }

    /** @param {any} provider @returns {Promise<boolean>} */
    confirmRetry(provider) {
        if (this.scope.disposed) return Promise.resolve(false);
        return new Promise((resolve) => {
            const $ = this.getJQuery(), content = $('<div class="jhs-form-dialog jhs-ui"></div>')
                .append($("<p></p>").text(`请先在 ${provider.name} 核实任务。重新提交可能产生重复任务。`));
            if (provider.openUrl) content.append($('<a class="jhs-link" target="_blank" rel="noopener noreferrer">打开云盘核实</a>').attr("href", provider.openUrl()));
            let settled = false, release = () => {};
            /** @type {number|null} */ let index = null;
            /** @param {boolean} value */
            const finish = (value) => {
                if (settled) return;
                settled = true;
                if (index !== null) this.dialog.close(index);
                release();
                resolve(value);
            };
            release = this.ownCleanup(() => finish(false));
            index = this.dialog.open({
                type: 0, title: "确认重新提交", content: content[0].outerHTML, ui: { size: "compact", body: "scroll", initialFocus: ".layui-layer-btn0" },
                skin: "jhs-confirm-actions", scrollbar: false, anim: -1,
                success: (/** @type {unknown} */ _root, /** @type {number} */ id) => this.ui.setupEscClose?.(id),
                btn: ["取消", "已核实，重新提交"],
                yes: () => finish(false), btn2: () => { finish(true); return false; },
                cancel: () => finish(false), end: () => finish(false),
            });
        });
    }

    /** @param {any} info */
    async markDownloaded(info) {
        if (!info?.carNum) return false;
        try {
            await this.state.patch(info.carNum, { downloaded: true }, { type: "offline-mark-downloaded", record: { ...info, names: info.actress || info.names || "" } });
            const verified = await this.state.getState?.(info.carNum);
            if (typeof this.state.getState === "function" && verified?.stateFlags?.downloaded !== true) throw new Error("状态回读未确认已下载");
        } catch (error) {
            this.recordError("offline-mark-downloaded", error);
            this.notifications.error("离线已提交，但标记已下载失败");
            return false;
        }
        return true;
    }

    /** @param {any} info @param {{root:any,layerIndex:number|null}} closeContext */
    async markDownloadedAndClose(info, closeContext) {
        if (!await this.markDownloaded(info)) return false;
        try {
            const preference = this.settings.snapshot().needClosePage ?? "yes";
            if (preference !== "yes" && preference !== true) return true;
            const closed = await this.ui.closePage(closeContext);
            if (!closed) throw new Error("未找到可关闭的详情页");
            return true;
        } catch (error) {
            this.recordError("offline-close-page", error);
            this.notifications.error("已标记下载，但无法自动关闭");
            return false;
        }
    }

    /** @param {unknown} event @param {string} resource @param {JQueryHandle|null} [button] @param {any} [context] @param {string|null} [retryOf] @param {{forceAvailabilityRefresh?:boolean,preferredProviderId?:string,previousOutcome?:string,chooseProvider?:boolean,expectedReceipt?:string|null}} [options] */
    async submitResource(event, resource, button = null, context = null, retryOf = null, options = {}) {
        const $ = this.getJQuery();
        button = button ?? $();
        const resourceKey = canonicalSubmissionResource(String(resource ?? ""));
        if (this.scope.disposed || button.hasClass("loading") || !resourceKey || this._inFlightResources.has(resourceKey) || (!this.submissionReceipts && this._submittedResources.has(resourceKey) && !retryOf)) return;
        this._inFlightResources.add(resourceKey);
        const trigger = button[0] || /** @type {any} */ (event)?.currentTarget;
        this._loginLinks.get(trigger)?.remove();
        this._loginLinks.delete(trigger);
        const initiallyConnected = Boolean(trigger?.isConnected);
        const original = button.text();
        const session = this.submissionSession?.();
        const mounted = () => !this.disposed && !this.scope.disposed && (!initiallyConnected || trigger.isConnected);
        const ownerActive = () => !this.disposed && !this.scope.disposed && this.isSubmissionSession(session);
        const buttonActive = () => mounted() && this.isSubmissionSession(session);
        const active = buttonActive;
        const restoreButton = () => button.removeClass("loading").removeAttr("aria-busy aria-disabled").text(original);
        let attemptId = "";
        let submitted = false;
        let submissionOutcome = "";
        let localHistoryFailed = false;
        /** @type {string|null} */ let receiptKey = null;
        /** @type {any|null} */ let selected = null;
        /** @type {any} */ let info = null;
        /** @type {string | undefined} */ let tokenUsed;
        /** @type {any} */ let submitResult = null;
        /** @type {string | undefined} */ let verifyAccountId;
        let verifyFolderId = "";
        try {
            button.addClass("loading").attr({ "aria-busy": "true", "aria-disabled": "true" }).text("提交中");
            let candidates = await this.registry.getCandidates(resource, { force: Boolean(options.forceAvailabilityRefresh) });
            if (!candidates.length && !options.forceAvailabilityRefresh && active()) candidates = await this.registry.getCandidates(resource, { force: true });
            if (!active()) return;
            if (!candidates.length) {
                this.notifications.error(this.registry.getUnavailableReason?.() || "离线不可用，请检查授权与设置");
                return;
            }
            selected = options.preferredProviderId && !options.chooseProvider
                ? candidates.find((candidate) => candidate.provider.id === options.preferredProviderId)
                : await this.chooseCandidate(event, candidates);
            if (options.preferredProviderId && !options.chooseProvider && !selected) {
                this.notifications.info("原服务不可用，请恢复后核实重试");
                return;
            }
            if (!selected) return;
            const enabled = await selected.provider.isEnabled();
            if (!active()) return;
            if (!enabled) {
                this.notifications.error("所选离线服务已关闭，未提交任务");
                return;
            }
            info = this.getVideoInfo(button, context);
            if (!info) {
                this.notifications.error("未识别影片，未提交离线任务");
                return;
            }
            const detailRoot = trigger || null;
            const closeContext = { root: detailRoot, layerIndex: this.ui.getOwningLayerIndex?.({ root: detailRoot }) ?? this.getOwningLayerIndex(detailRoot) };
            /** @type {{raw:string|null, key:string|null, providerId:string}|null} */ let confirmed = null;
            /** @type {OfflineSelection | null} */ let selection = null;
            const uncertainRetry = retryOf && options.previousOutcome !== "failed";
            const submitAndRecord = async () => {
                if (!active()) return false;
                if (!await selected.provider.isEnabled()) throw Object.assign(new Error("所选离线服务已关闭，未提交任务"), { code: "SERVICE_DISABLED" });
                if (!active()) return false;
                receiptKey = await this.getSubmissionReceiptKey(resourceKey);
                let previous;
                if (this.submissionReceipts) {
                    try {
                        if (!receiptKey) throw new Error();
                        await this.submissionReceipts.prune(this.SUBMISSION_RECEIPT_MS);
                        previous = await this.readSubmissionReceipt(receiptKey, resource);
                        if (options.expectedReceipt !== undefined && previous.raw !== options.expectedReceipt) return "changed";
                        if (confirmed && (previous.raw !== confirmed.raw || previous.key !== confirmed.key || selected.provider.id !== confirmed.providerId)) return "changed";
                    } catch {
                        throw Object.assign(new Error("无法建立跨标签提交保护，未提交任务"), { code: "SUBMISSION_GUARD_UNAVAILABLE" });
                    }
                }
                const existingReceipt = previous?.receipt;
                if (!confirmed && (existingReceipt || uncertainRetry)) return { raw: previous?.raw ?? null, key: previous?.key ?? null, providerId: existingReceipt?.providerId || selected.provider.id };
                if (selected.provider.id === "115" && this.needsFileSelection(resource) && !selection) return "select-files";
                const account = this.submissionSession ? await this.getSubmissionAccount(selected.provider.id, this.scope) : null;
                if (selected.provider.id === "123") tokenUsed = (account?.token ?? await this.pan123Credential.getStoredToken()) || "";
                if (!active()) return false;
                if (account && existingReceipt?.state === "pending") this.assertSubmissionAccount(existingReceipt.accountBinding, account.binding);
                attemptId = this.window.crypto?.randomUUID?.() || String(Date.now());
                const attempt = { attemptId, providerId: selected.provider.id,
                    ...(account && { accountBinding: account.binding }) };
                if (receiptKey && previous) await this.submissionReceipts.write(receiptKey, "pending", attempt, previous.canonicalRaw);
                const pendingReceipt = receiptKey ? await this.submissionReceipts.getRaw(receiptKey) : null;
                let dispatched = false, failure;
                /** @type {string | undefined} */ let resolutionId;
                const onResolved = async (/** @type {string} */ value) => {
                    resolutionId = value;
                    if (receiptKey) await this.submissionReceipts.write(receiptKey, "pending", { ...attempt, resolutionId }, pendingReceipt);
                };
                try {
                    const providerAccount = tokenUsed === undefined ? account : { ...account, token: tokenUsed };
                    if (selected.provider.id === "115") {
                        verifyAccountId = account?.accountId;
                        try { verifyFolderId = String(normalizeCloudSetting("oneOneFiveOfflineFolderId", this.getSetting("oneOneFiveOfflineFolderId", "")) || ""); }
                        catch { verifyFolderId = ""; }
                    }
                    submitResult = await selected.provider.submit(resource, info, { isActive: active, account: providerAccount, ...(selected.provider.id === "115" && selection && { selection }), onResolved, onMutationDispatch: () => {
                        if (!active()) throw new JhsError("ABORTED", "界面已关闭，未提交任务");
                        dispatched = true;
                    } });
                    submissionOutcome = "submitted";
                } catch (error) {
                    failure = error;
                    const record = /** @type {any} */ (error);
                    submissionOutcome = record?.code === "TASK_EXISTS" ? "exists"
                        : dispatched && record?.details?.submissionOutcome !== "rejected" && ![401, 403].includes(record?.details?.status) ? "unknown" : "failed";
                }
                submitted = ["submitted", "exists"].includes(submissionOutcome);
                if (submitted) this._submittedResources.add(resourceKey);
                if (receiptKey && previous) {
                    try {
                        if (submitted) await this.submissionReceipts.write(receiptKey, "submitted", attempt);
                        else if (submissionOutcome === "failed") await this.submissionReceipts.restore(receiptKey, previous.canonicalRaw);
                        if (submissionOutcome !== "failed") await this.retireLegacyReceipt(receiptKey, previous);
                    } catch (error) {
                        this.recordError("offline-submit-receipt", error);
                    }
                }
                if (submitted && ownerActive() && selected.provider.id === "115") this.offline.login115?.record?.("ready");
                if (submitted && ownerActive()) this.registry.updateAvailability(selected.provider.id, { available: true, authState: "ready", reason: "最近提交成功" });
                const failureRecord = /** @type {any} */ (failure);
                if (["SUBMIT_CANCELLED", "SERVICE_DISABLED", "ABORTED"].includes(failureRecord?.code) && !dispatched) throw failure;
                try {
                    await this.state.appendOfflineHistory({ id: attempt.attemptId, providerId: selected.provider.id, providerName: selected.provider.name, resource, resourceType: /^ed2k:/i.test(resource) ? "ed2k" : "magnet", carNum: info.carNum, ...(resolutionId && { resourceId: resolutionId }), status: submitted ? "submitted" : submissionOutcome === "unknown" ? "pending" : "failed", submissionOutcome, errorCode: failureRecord?.code, errorMessage: submitted ? undefined : offlineErrorLabel(failureRecord?.code), retryOf });
                } catch (error) {
                    localHistoryFailed = true;
                    this.recordError(submissionOutcome === "failed" ? "offline-failure-history" : "offline-history-after-submit", error);
                    try {
                        if (ownerActive() && submitted) this.notifications.error(`${info?.carNum ? `${info.carNum} · ` : ""}任务已创建，但本地记录保存失败，请勿重复提交`);
                    } catch (notificationError) {
                        this.recordError("offline-history-notice", notificationError);
                    }
                }
                if (submissionOutcome === "failed") throw failure;
                return true;
            };
            const locks = this.window.navigator?.locks;
            // Acquire the resource lock before appendOfflineHistory takes the shared storage lock.
            const withLock = async () => locks?.request
                ? await locks.request(await this.getSubmissionLockName(resourceKey), { ifAvailable: true }, (/** @type {any} */ lock) => lock ? submitAndRecord() : "busy")
                : await submitAndRecord();
            // Do not hold the cross-tab lock or write a pending receipt while the user chooses files.
            const submitWithSelection = async () => {
                const result = await withLock();
                if (result !== "select-files") return result;
                if (!active()) return false;
                selection = await this.choose115Files(resource, active);
                if (!selection || !active()) return false;
                return withLock();
            };
            let result = await submitWithSelection();
            if (result && typeof result === "object") {
                const candidate = candidates.find((item) => item.provider.id === result.providerId);
                if (!candidate) { if (active()) this.notifications.info("原服务不可用，请恢复后核实重试"); return; }
                if (!active() || !await this.confirmRetry(candidate.provider) || !active()) return;
                confirmed = result;
                const refreshed = await this.registry.getCandidates(resource, { force: true });
                selected = refreshed.find((item) => item.provider.id === candidate.provider.id);
                if (!active()) return;
                if (!selected) {
                    this.notifications.info("原服务不可用，请恢复后核实重试");
                    return;
                }
                result = await submitWithSelection();
            }
            // A replaced button cannot cancel an accepted task. The owner and session still must be live.
            if (!ownerActive()) return;
            if (!buttonActive() && !submitted) return;
            const carPrefix = info?.carNum ? `${info.carNum} · ` : "";
            if (result === "busy") {
                this.notifications.info(`${carPrefix}该资源正在其他标签页提交，请勿重复操作`);
                return;
            }
            if (result === "changed") {
                this.notifications.info(`${carPrefix}其他操作已更新提交状态，请重新核实`);
                return;
            }
            if (submissionOutcome === "unknown") {
                this.notifications.info(`${carPrefix}提交结果待确认，请检查云盘；再次点击可核实重试`);
                return;
            }
            if (!result) return;
            if (buttonActive()) button.text("已提交");
            const willVerifyLocally = selected?.provider?.id === "115"
                && submissionOutcome === "submitted"
                && this.settings?.snapshot?.()?.enable115OfflineVerify === true
                && typeof this.verify?.afterSubmit === "function";
            if (!localHistoryFailed && !willVerifyLocally && ownerActive()) {
                this.notifications.ok(submissionOutcome === "exists" ? `${carPrefix}云端任务已存在` : `${carPrefix}${selected.provider.name} 离线任务已创建`);
            }
            if (submissionOutcome === "exists") return;
            if (
                selected?.provider?.id === "115"
                && submissionOutcome === "submitted"
                && this.settings?.snapshot?.()?.enable115OfflineVerify === true
            ) {
                if (typeof this.verify?.afterSubmit !== "function") {
                    if (ownerActive()) this.notifications.info(`${carPrefix}115 核验服务不可用，未自动重命名或标记下载`);
                    return;
                }
                const ed2k = parseEd2kFile(resource);
                const verification = {
                    attemptId,
                    ...(ed2k && { ed2kSize: ed2k.size }),
                    taskId: String(submitResult?.taskId ?? submitResult?.task_id ?? ""),
                    infoHash: ed2k?.hash ?? String(submitResult?.infoHash ?? submitResult?.info_hash ?? extractInfoHash(resource) ?? ""),
                    accountId: submitResult?.accountId ?? verifyAccountId,
                    ...(selection ? { filesSelected: true } : {}),
                    folderId: String(submitResult?.folderId ?? verifyFolderId ?? ""),
                    carNum: String(info?.carNum ?? ""),
                    ...(info?.title && { title: String(info.title) }),
                    ...((info?.actors || info?.actress) && { actors: [info.actress, info.actors].filter(Boolean).join(" ") }),
                };
                if (!handoffVerification(this.window, this.storage, verification, info)) {
                    if (!localHistoryFailed && ownerActive()) {
                        this.notifications.ok(`${carPrefix}115 离线任务已创建，正在核验（请保持页面打开）`);
                    }
                    void this.runPostSubmitVerify(verification, info);
                } else if (!localHistoryFailed && ownerActive()) {
                    this.notifications.ok(`${carPrefix}115 离线任务已创建`);
                }
                return;
            }
            if (buttonActive()) {
                this.ui.confirm({ clientX: /** @type {any} */ (event)?.clientX ?? 0, clientY: /** @type {any} */ (event)?.clientY ?? 0 }, "将此影片标记为已下载？", () => { void this.markDownloadedAndClose(info, closeContext); }, { confirmText: "标记已下载" });
            }
        } catch (error) {
            if (submitted) {
                this.recordError("offline-after-submit", error);
                return;
            }
            const errorRecord = /** @type {{code?:string,message?:string}} */ (error);
            const code = errorRecord?.code || (error === "TOKEN_EXPIRED" ? "TOKEN_EXPIRED" : "SUBMIT_FAILED"), message = errorRecord?.message || String(error);
            const needsAuth = ["AUTH_REQUIRED", "LOGIN_REQUIRED", "TOKEN_EXPIRED", "TOKEN_MISSING"].includes(code);
            const carPrefix = info?.carNum ? `${info.carNum} · ` : "";
            if (code === "SUBMIT_CANCELLED" || code === "ABORTED" && submissionOutcome === "failed") return;
            if (["SUBMISSION_ACCOUNT_CHANGED", "SUBMISSION_ACCOUNT_UNVERIFIED"].includes(code)) {
                if (ownerActive()) this.notifications.info(`${carPrefix}${message}`);
                return;
            }
            this.diagnostics?.recordError?.({ source: "offline-submit", featureId: "external-bridge", message, error });
            if (code === "SERVICE_DISABLED") { if (ownerActive()) this.notifications.error(`${carPrefix}离线服务已关闭`); return; }
            if (selected?.provider.id === "115" && needsAuth && ownerActive()) this.offline.login115?.record?.("signedOut");
            if (selected && needsAuth) this.registry.updateAvailability(selected.provider.id, { available: false, authState: selected.provider.id === "115" ? "login-required" : "token-missing", reason: "授权已失效，请重新登录" });
            if (selected?.provider.id === "123" && needsAuth) {
                try {
                    if (tokenUsed && await this.pan123Credential.getStoredToken() === tokenUsed) this.pan123Credential.clearStoredToken(code);
                } catch (error) { this.recordError("offline-auth-clear", error); }
                if (buttonActive()) this.show115LoginLink(trigger, "https://yun.123pan.com", PRODUCT_NAMES.pan123);
                if (ownerActive()) this.notifications.error(`${carPrefix}123 云盘授权已失效，请登录后重试`);
                return;
            }
            if (!ownerActive()) return;
            if (selected?.provider.id === "115" && needsAuth) {
                const loginUrl = parseBooleanSetting(this.getSetting("enable115LoginRedirect", false), false) ? this.get115LoginUrl() : null;
                if (loginUrl && buttonActive()) this.show115LoginLink(trigger, loginUrl);
                this.notifications.error(`${carPrefix}115 网盘未登录或登录已失效，请登录后重试`);
                return;
            }
            this.notifications.error(`${carPrefix}${offlineErrorLabel(code)}`);
        } finally {
            this._inFlightResources.delete(resourceKey);
            if (submitted && buttonActive()) {
                button.text("已提交");
                let release = () => {};
                const timer = this.window.setTimeout(() => { release(); if (mounted()) restoreButton(); }, this.BUTTON_COOLDOWN_MS);
                this._pendingButtonTimers.add(timer);
                release = this.ownCleanup(() => { this.window.clearTimeout(timer); this._pendingButtonTimers.delete(timer); });
            } else if (mounted()) restoreButton();
        }
    }

    /** Run asynchronous 115 post-submission verification on an owned child scope without blocking submission. */
    /** @param {{ taskId: string, infoHash: string, ed2kSize?: number, title?: string, actors?: string, accountId?: string, folderId: string, carNum: string, filesSelected?: boolean }} payload @param {any} movie */
    async runPostSubmitVerify(payload, movie) {
        if (this.scope.disposed || this.disposed || typeof this.verify?.afterSubmit !== "function") return;
        const verifyScope = new LifecycleScope("offline-verify-115");
        const label = payload.ed2kSize === undefined ? "115 磁力" : "115 ED2K";
        const carPrefix = payload.carNum ? `${payload.carNum} · ${label}` : label;
        const release = this.ownCleanup(() => verifyScope.dispose());
        try {
            const outcome = await this.verify.afterSubmit(payload, {
                scope: verifyScope, markDownloaded: () => this.markDownloaded(movie),
            });
            if (verifyScope.disposed || this.scope.disposed || this.disposed || !outcome) return;
            if (outcome.status === "disabled") return;
            const cleanup = [];
            if (outcome.renameSummary) cleanup.push(outcome.renameSummary);
            if (outcome.cleanupWarning) cleanup.push("杂项清理未确认");
            if (outcome.removedTask) cleanup.push("已移除任务");
            if (Number(outcome.removedFileCount) > 0) cleanup.push(`已清理 ${outcome.removedFileCount} 个文件`);
            const suffix = cleanup.length ? `（${cleanup.join("，")}）` : "";
            if (outcome.status === "verified") {
                // A delayed result must not close the active page or cancel other tasks.
                if (this.settings.snapshot().enable115OfflineVerify !== true) return;
                const marked = outcome.marked ?? await this.markDownloaded(movie);
                if (verifyScope.disposed || this.scope.disposed || this.disposed) return;
                const message = `${carPrefix} 离线核验通过${marked ? "，已标记下载" : "，未标记下载"}${suffix}`;
                if (!marked || outcome.renameWarning || outcome.cleanupWarning) this.notifications?.info?.(message);
                else this.notifications?.ok?.(message);
            } else if (outcome.status === "pending") {
                const reason = outcome.code === "TASK_NOT_FOUND" ? "未找到本次提交" : "核验超时";
                this.notifications?.info?.(`${carPrefix} ${reason}，未自动重命名或标记下载，请前往云盘确认`);
            } else if (outcome.status === "undersized") {
                this.notifications?.error?.(`${carPrefix} 离线视频体积低于阈值${suffix}`);
            } else if (outcome.status === "failed") {
                this.notifications?.error?.(`${carPrefix} 离线任务失败${suffix}`);
            } else if (outcome.status === "unverified") {
                this.notifications?.info?.(`${carPrefix} 离线核验未完成（${outcome.summary || "信息不足"}），请前往云盘确认${suffix}`);
            }
        } catch (error) {
            if (verifyScope.disposed || this.scope.disposed || this.disposed || isAbortError(error)) return;
            this.recordError("offline-verify-115", error);
            this.notifications?.info?.(`${carPrefix} 离线核验未能完成`);
        } finally {
            release();
            verifyScope.dispose();
        }
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        for (const release of [...this._cleanupReleases].reverse()) release();
        this._cleanupReleases.clear();
        for (const timer of this._pendingButtonTimers) this.window.clearTimeout(timer);
        this._pendingButtonTimers.clear();
        for (const button of this._ownedNativeButtons) button.remove?.();
        this._ownedNativeButtons.clear();
        this.clear115LoginLinks();
        if (this.window.offlineProviderRegistry === this.registry) delete this.window.offlineProviderRegistry;
        this.started = false;
    }
}
