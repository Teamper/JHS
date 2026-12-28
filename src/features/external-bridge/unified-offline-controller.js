// @ts-check
import { handoffVerification, listenForVerification } from "./offline-verification-handoff.js";
import { OwnedPopover } from "../../core/owned-popover.js";
import { offlineErrorLabel } from "../../core/offline-error-label.js";
import { isOfflineSubmissionPending } from "../../core/offline-submission-state.js";

import { PRODUCT_NAMES } from "../../core/product-names.js";
import { isAbortError, JhsError } from "../../core/jhs-error.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";

import { parseBooleanSetting } from "../../core/feature-helpers.js";
import { readListItem } from "../../core/list-item-reader.js";
import { resolveMovieContext } from "../../core/movie-context.js";
import { extractInfoHash, parseEd2kFile, requireTorrentHash } from "../../core/info-hash.js";
import { bind115OfflineFolder, One115VerificationHistory } from "../../services/offline-submission-receipt-service.js";
import { canonicalSubmissionResource, OfflineSubmissionVerificationService } from "../../services/offline-submission-verification-service.js";
import { normalizeCloudSetting } from "../../services/resource-settings-service.js";
import { getDetailResourceAdapter } from "../../ui/detail/detail-resource-adapter.js";
import { OFFLINE_FILES_CSS, open115OfflineFilesDialog } from "../../ui/detail/one115-offline-files-dialog.js";
import { OfflineProviderRegistry } from "./offline-provider-registry.js";
import { DIRECTORY_BROWSER_STYLES, pick115OfflineFolder } from "../../ui/common/one115-directory-browser.js";
import { sync115FolderAction } from "../../ui/common/one115-folder-action.js";

/** @typedef {import("../../contracts/offline-files.js").OfflineSelection} OfflineSelection */
/** @typedef {any} JQueryHandle */
/** @typedef {{ attemptId:string, infoHash:string, taskId:string, carNum:string, onOutcome?:(outcome:any)=>void }} VerificationTarget */
/** @typedef {{provider: any, availability: any}} OfflineCandidate */
/** @typedef {import("../../services/offline-submission-verification-service.js").SubmissionAccount} SubmissionAccount */
/** @typedef {{isActive?:()=>boolean, onMutationDispatch?:(accountId?:string)=>void, onResolved?:(id:string)=>Promise<void>, selection?:OfflineSelection, account?:SubmissionAccount|null, folderId?:string, folderAccountId?:string}} ProviderSubmitOptions */

/** Owns offline providers, detail controls, and submission state inside the External Bridge Feature. */
export class UnifiedOfflineController {
    /** @param {{document?:Document, window?:any, storage?:import("../../services/storage-service.js").StorageService, route?:string, site?:string, hostAdapter:any, offline:any, verify?:any, verificationQueue?:any, submissionReceipts?:any, submissionSession?:()=>number|null, dialog:any, state:any, settings:any, styles:any, events:any, pan123Credential:any, ui:any, notifications:any, diagnostics:any, scope:any}} options */
    constructor(options) {
        this.document = options.document ?? globalThis.document;
        this.window = options.window ?? this.document?.defaultView ?? globalThis.window;
        this.route = options.route ?? "unknown";
        this.site = options.site ?? options.hostAdapter?.site ?? "unknown";
        this.hostAdapter = options.hostAdapter;
        this.offline = options.offline;
        this.storage = options.storage;
        this.verify = options.verify ?? null;
        this.verificationQueue = options.verificationQueue ?? null;
        this.verificationHistory = this.verificationQueue?.history ?? new One115VerificationHistory({ storage: this.storage, window: this.window });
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
        this.started = false;
        this.disposed = false;
        this.managedByFeature = true;
        this._legacyPluginsReady = false;
        this._ownedNativeButtons = new Set();
        this._pendingButtonTimers = new Set();
        this._cleanupReleases = new Set();
        this._inFlightResources = new Set();
        this._submittedResources = new Set();
        this.submissions = new OfflineSubmissionVerificationService({
            window: this.window, offline: this.offline, state: this.state, receipts: this.submissionReceipts,
            pan123Credential: this.pan123Credential, inFlight: this._inFlightResources,
            canRefresh123: () => parseBooleanSetting(this.getSetting("enable123Offline", true), false),
            canRefresh115: () => parseBooleanSetting(this.getSetting("enable115Offline", false), false),
            onConfirmed115: (attempt, scope, session) => this.resumeConfirmed115(attempt, scope, session),
            session: () => this.submissionSession?.(), active: () => !this.disposed && !this.scope?.disposed,
        });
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
            if (typeof this.offline.login115?.subscribe === "function") {
                const unsubLogin = this.offline.login115.subscribe((/** @type {string} */ label) => {
                    if (this.disposed || this.scope.disposed) return;
                    if (this.offline.login115?.state === "ready" || label === "已登录") {
                        this.clear115LoginLinks();
                        this.registry.updateAvailability("115", { available: true, authState: "ready", reason: "已恢复登录" });
                    }
                });
                if (typeof unsubLogin === "function") this.ownCleanup(unsubLogin);
            }
            if (typeof this.verificationQueue?.start === "function" && (!this.window?.top || this.window === this.window.top)) {
                const stop = this.verificationQueue.start(this.scope, {
                    verify: this.verify,
                    markDownloaded: (/** @type {any} */ movie) => this.markDownloaded(movie),
                });
                if (typeof stop === "function") this.ownCleanup(stop);
            }
            this.bindSubmit();
            if (this.route === "list" && !this.document.hidden && this.submissionReceipts?.recentPending115) {
                void this.resumePending115().catch((/** @type {unknown} */ error) => {
                    if (!isAbortError(error)) this.recordError("offline-resume-115", error);
                });
            }
            if (this.route === "list" && (this.verify?.afterSubmit || typeof this.verificationQueue?.enqueue === "function")) {
                const stop = listenForVerification(this.window, this.storage, (payload, movie) => {
                    if (this.disposed || this.scope.disposed) return;
                    const settings = this.settings.snapshot();
                    if (settings.enable115Offline !== true || settings.enable115OfflineVerify !== true) return;
                    void this.dispatch115Verification(payload, movie);
                });
                if (stop) this.ownCleanup(stop);
            }
            if (typeof this.settings?.addEventListener === "function") {
                this.ownCleanup(this.scope.listen(this.settings, "settings.changed", (/** @type {any} */ event) => {
                    if (event.detail?.names?.some((/** @type {string} */ name) => ["enable123Offline", "enable115Offline"].includes(name)) && this._legacyPluginsReady) this.injectNativeButtons();
                    if (event.detail?.names?.includes("enable115LoginRedirect") && !parseBooleanSetting(this.getSetting("enable115LoginRedirect", false), false)) this.clear115LoginLinks();
                }));
            }
            this.ownCleanup(() => this.getJQuery()?.(this.document).off("click.jhsUnifiedOffline"));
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
        return `
            .jhs-offline-btn.loading,.jhs-offline-btn[aria-busy="true"]{cursor:wait}
            .jhs-offline-btn[aria-disabled="true"]{cursor:not-allowed}
            .jhs-offline-native{margin-left:var(--jhs-space-2);padding:var(--jhs-space-1) var(--jhs-space-2)}
            .jhs-offline-chooser .jhs-btn[role="menuitem"]{color:var(--jhs-text)}
            .jhs-offline-chooser [role="menuitem"] > span{margin-left:auto;padding-left:var(--jhs-space-3);font-size:var(--jhs-font-size-xs);color:var(--jhs-text-muted);font-weight:normal}
        ` + OFFLINE_FILES_CSS + DIRECTORY_BROWSER_STYLES;
    }

    /** @param {string} folderId @param {()=>boolean} [active] */
    async default115FolderAccount(folderId, active) {
        const binding = this.getSetting("oneOneFiveOfflineFolderBinding", "");
        const check = () => {
            if (this.scope.disposed || active?.() === false) throw Object.assign(new Error("界面已关闭，未提交任务"), { code: "SUBMIT_CANCELLED" });
            if (!parseBooleanSetting(this.getSetting("enable115Offline", false), false)) throw Object.assign(new Error("115 离线服务已关闭"), { code: "SERVICE_DISABLED" });
            if (binding !== this.getSetting("oneOneFiveOfflineFolderBinding", "") || String(this.getSetting("oneOneFiveOfflineFolderId", "")).trim() !== folderId) {
                throw Object.assign(new Error("115 默认目录已变化，请重新提交"), { code: "SUBMISSION_ACCOUNT_CHANGED" });
            }
        };
        check();
        const { accountId } = await this.offline.getAccountIdentity("one115", { scope: this.scope, force: true });
        check();
        if (!accountId) throw new JhsError("AUTH_REQUIRED", "请先登录 115");
        if (binding) {
            if (binding !== await bind115OfflineFolder(accountId, folderId)) {
                throw Object.assign(new Error("115 账号已切换，请在设置中重新选择默认离线目录"), { code: "SUBMISSION_ACCOUNT_CHANGED" });
            }
        } else {
            // Legacy and imported IDs lack local account evidence. Verify the exact directory
            // under the current login and let the adapter check that login again at dispatch.
            const page = await this.offline.listDirectory("one115", folderId, { scope: this.scope, limit: 1, verify: true });
            if (page?.directoryId !== folderId) throw Object.assign(new Error("无法核实原 115 离线目录，请在设置中重新选择"), { code: "SUBMISSION_ACCOUNT_UNVERIFIED" });
        }
        check();
        return accountId;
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
                const checkAuthorization = async () => {
                    this.submissions.assertSubmissionAccount(token, await credential.getStoredToken());
                    if (this.scope.disposed || options.isActive?.() === false) throw new JhsError("ABORTED", "界面已关闭，未提交任务");
                };
                return this.offline.submitWithIntegration("pan123", resource, { token, scope: this.scope,
                    onResolved: async (/** @type {string} */ id) => {
                        await checkAuthorization();
                        await options.onResolved?.(id);
                    },
                    beforeSubmit: checkAuthorization,
                    onMutationDispatch: () => {
                        if (!parseBooleanSetting(this.getSetting("enable123Offline", true), false)) throw new JhsError("ABORTED", "123 离线服务已关闭，未提交任务");
                        options.onMutationDispatch?.();
                    },
                });
            },
            openUrl: () => this.offline.getIntegrationHomeUrl("pan123"),
        });
        this.registry.register({
            id: "115", name: PRODUCT_NAMES.one115, capabilities: ["magnet", "ed2k"], retryPolicy: { automaticAttempts: 0 },
            isEnabled: () => parseBooleanSetting(this.getSetting("enable115Offline", false), false),
            getAvailability: async () => this.offline.login115?.state === "ready"
                ? { available: true, authState: "ready", reason: "最近已确认登录" }
                : { available: true, authState: "unknown", reason: "提交时确认登录状态" },
            submit: async (/** @type {string} */ resource, /** @type {any} */ _info, /** @type {ProviderSubmitOptions} */ options = {}) => {
                if (this.scope.disposed || options.isActive?.() === false) throw Object.assign(new Error("界面已关闭，未提交任务"), { code: "SUBMIT_CANCELLED" });
                if (!parseBooleanSetting(this.getSetting("enable115Offline", false), false)) throw Object.assign(new Error("115 离线服务已关闭，未提交任务"), { code: "SERVICE_DISABLED" });
                const assertSelection = () => {
                    if (this.needsFileSelection(resource) !== Boolean(options.selection)) {
                        throw new JhsError("ABORTED", "文件选择设置已变化，请重新提交");
                    }
                };
                assertSelection();
                const folderId = String(normalizeCloudSetting("oneOneFiveOfflineFolderId", options.folderId ?? this.getSetting("oneOneFiveOfflineFolderId", "")));
                const expectedAccountId = folderId ? options.folderAccountId ?? await this.default115FolderAccount(folderId, options.isActive) : options.account?.accountId;
                return this.offline.submitWithIntegration("one115", resource, {
                    scope: this.scope, expectedAccountId,
                    ...(folderId && { folderId }), ...(options.selection && { selection: options.selection }),
                    onMutationDispatch: (/** @type {string} */ accountId) => {
                        assertSelection();
                        if (!parseBooleanSetting(this.getSetting("enable115Offline", false), false)) throw new JhsError("ABORTED", "115 离线服务已关闭，未提交任务");
                        options.onMutationDispatch?.(accountId);
                    },
                });
            },
            openUrl: () => this.offline.getIntegrationHomeUrl("one115"),
        });
        this.window.offlineProviderRegistry = this.registry;
    }

    /** @param {string} providerId */
    hasProvider(providerId) {
        return !this.disposed && !this.scope?.disposed && this.registry.providers.has(providerId);
    }

    /** @param {string} providerId */
    canOpenProvider(providerId) {
        return this.hasProvider(providerId) && typeof this.registry.providers.get(providerId)?.openUrl === "function";
    }

    /** @param {string} providerId */
    openProvider(providerId) {
        if (!this.canOpenProvider(providerId)) return false;
        try {
            const target = this.registry.providers.get(providerId).openUrl();
            if (typeof target !== "string") return false;
            const url = new URL(target);
            if (url.protocol !== "https:" || url.username || url.password) return false;
            this.window.open(target, "_blank", "noopener,noreferrer");
            return true;
        } catch { return false; }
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
        $(this.document).off("click.jhsUnifiedOffline").on("click.jhsUnifiedOffline", ".jhs-offline-btn,.jhs-offline-folder-btn", async (/** @type {any} */ event) => {
            event.preventDefault();
            event.stopPropagation();
            const pick = event.currentTarget.classList.contains("jhs-offline-folder-btn");
            const button = pick ? $(event.currentTarget).next(".jhs-offline-btn") : $(event.currentTarget);
            const resource = button.attr("data-resource") || button.attr("data-magnet") || button.closest(".magnet-result,.item,td").find('a[href^="magnet:"],a[href^="ed2k:"]').first().attr("href");
            if (!resource) return this.notifications.error("未找到可提交资源");
            if (pick) await this.submitResource(event, resource, button, null, null, { preferredProviderId: "115", pickFolder: true });
            else await this.submitResource(event, resource, button);
        });
    }

    injectNativeButtons() {
        const $ = this.getJQuery(), adapter = getDetailResourceAdapter(this.hostAdapter, { jquery: $, isDetailPage: this.route === "detail" });
        if (!$ || !adapter || this.scope.disposed) return;
        const enable115 = parseBooleanSetting(this.getSetting("enable115Offline", false), false);
        if (!parseBooleanSetting(this.getSetting("enable123Offline", true), true) && !enable115) {
            for (const button of this._ownedNativeButtons) { sync115FolderAction(button, false); button.remove(); }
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
                    sync115FolderAction(button[0], false);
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
            // Re-appending an already mounted control drops focus after the menu closes.
            if (button[0].parentElement !== target[0]) target.append(button);
            sync115FolderAction(button[0], enable115);
        });
    }

    /** @param {HTMLElement | null} trigger @param {OfflineCandidate[]} candidates @returns {Promise<OfflineCandidate | null>} */
    async chooseCandidate(trigger, candidates) {
        if (this.scope.disposed) return null;
        if (candidates.length === 1) return candidates[0];
        const mode = this.getSetting("offlineProviderMode", "ask");
        const preferred = candidates.find(candidate => candidate.provider.id === mode);
        if (preferred) return preferred;
        if (!trigger?.isConnected) return null;

        const scope = new LifecycleScope("offline-choose-candidate");
        const release = this.ownCleanup(() => scope.dispose());
        try {
            const menu = this.document.createElement("div");
            menu.className = "jhs-offline-chooser";
            menu.setAttribute("role", "menu");
            menu.setAttribute("aria-label", "选择离线服务");
            const popover = new OwnedPopover(trigger, menu, { onClose: release });
            /** @type {OfflineCandidate | null} */ let choice = null;
            /** @type {Promise<OfflineCandidate | null>} */
            const result = new Promise(resolve => {
                scope.addCleanup(() => {
                    popover.close();
                    trigger.removeAttribute("aria-haspopup");
                    trigger.removeAttribute("aria-expanded");
                    resolve(choice);
                });
            });
            for (const candidate of candidates) {
                const { provider, availability } = candidate;
                const item = this.document.createElement("button");
                item.type = "button";
                item.className = "jhs-btn jhs-btn--ghost";
                item.setAttribute("role", "menuitem");
                const status = this.document.createElement("span");
                status.textContent = availability.authState === "ready" ? "已就绪" : "待确认";
                item.append(provider.name, status);
                if (provider.id === "115" && this.offline.login115?.subscribe) {
                    const unsubscribe = this.offline.login115.subscribe((/** @type {string} */ label) => { status.textContent = label; });
                    if (typeof unsubscribe === "function") scope.addCleanup(unsubscribe);
                }
                scope.listen(item, "click", () => { choice = candidate; popover.close(true); });
                menu.append(item);
            }
            trigger.setAttribute("aria-haspopup", "menu");
            scope.listen(trigger, "click", event => {
                event.preventDefault();
                event.stopPropagation();
                popover.close(true);
            });
            popover.open();
            return await result;
        } finally { release(); }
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
    getSubmissionDigest(subject) { return this.submissions.getSubmissionDigest(subject); }

    /** @param {string} resource */
    getSubmissionLockName(resource) { return this.submissions.getSubmissionLockName(resource); }

    /** @param {string} resource @param {string} [providerId] */
    async getSubmissionReceiptKey(resource, providerId) {
        return (await this.submissions.getSubmissionReceiptKeys(resource, providerId))?.writeKey ?? null;
    }

    /** @param {string} providerId @param {LifecycleScope} scope */
    getSubmissionAccount(providerId, scope) { return this.submissions.getSubmissionAccount(providerId, scope); }

    /** @param {number|null|undefined} captured */
    isSubmissionSession(captured) {
        return captured !== null && this.submissionSession?.() === captured;
    }

    /** @param {string} resource @param {LifecycleScope} scope @param {string} [attemptId]
     * @param {{providerId:string,resolutionId?:string}} [legacyAttempt]
     * @param {import("../../services/offline-submission-verification-service.js").AutomaticCheck} [automatic]
     * @param {import("../../services/offline-submission-verification-service.js").SubmissionBatch} [batch] */
    async checkPendingSubmission(resource, scope, attemptId, legacyAttempt, automatic, batch) {
        return this.submissions.check(resource, scope, attemptId, legacyAttempt, automatic, batch);
    }

    /** @param {import("../../services/offline-submission-verification-service.js").HistoryRecord[]} records
     * @param {LifecycleScope} scope @param {{cloudState?: Record<string, any>}} [options] */
    async checkPendingSubmissionsBatch(records, scope, options = {}) {
        return this.submissions.checkBatch(records, scope, options);
    }

    /** @param {import("../../services/offline-submission-verification-service.js").HistoryRecord[]} records
     * @param {LifecycleScope} scope @param {{cloudState?: Record<string, any>}} [options] */
    async refreshSubmitted123Statuses(records, scope, options = {}) {
        return this.submissions.refreshSubmitted123Statuses(records, scope, options);
    }

    /** Old receipts can lack an account binding. Only report what the current account contains. */
    async resumePending115() {
        const session = this.submissionSession?.();
        const active = () => !this.disposed && !this.scope.disposed && this.isSubmissionSession(session)
            && parseBooleanSetting(this.getSetting("enable115Offline", false), false);
        if (!active()) return;
        const pending = await this.submissionReceipts.recentPending115();
        if (!pending || !active()) return;
        const history = await this.state.getOfflineHistory();
        const item = history.find((/** @type {any} */ entry) => entry.id === pending.attemptId && entry.providerId === "115"
            && entry.submissionOutcome === "unknown" && entry.resource);
        if (!item || !active() || !await this.submissionReceipts.claimPending115(item.id) || !active()) return;
        const account = await this.getSubmissionAccount("115", this.scope);
        if (!account.accountId || !active() || pending.accountBinding && account.binding !== pending.accountBinding) return;
        const result = await this.checkPendingSubmission(item.resource, this.scope, item.id, undefined, {
            providerId: "115", identity: account.accountId, active, readOnly: !pending.accountBinding,
        });
        if (!result || !active()) return;
        const prefix = item.carNum ? item.carNum + " · " : "";
        this.notifications.info(prefix + (result.found ? "已在当前 115 账号查到该任务，请勿重复提交" : "当前 115 账号近期任务中暂未查到该资源，未重复提交"));
    }

    /** Keep the resource busy, releasing the cross-tab lock between probes.
     * @param {string} resource @param {string} attemptId @param {string} providerId
     * @param {string} identity @param {()=>boolean} active */
    async autoCheckSubmission(resource, attemptId, providerId, identity, active) {
        for (const wait of [0, 1500]) {
            if (!active()) return false;
            if (wait) await new Promise(resolve => {
                const timer = this.window.setTimeout(() => release(), wait);
                const release = this.scope.addCleanup(() => { this.window.clearTimeout(timer); resolve(null); });
            });
            if (!active()) return false;
            try {
                const result = await this.checkPendingSubmission(resource, this.scope, attemptId, undefined, { providerId, identity, active });
                if (!result || result.found) return Boolean(result?.found);
            } catch (error) {
                const code = /** @type {any} */ (error)?.code;
                if (!["TIMEOUT", "NETWORK_ERROR"].includes(code)) return false;
            }
        }
        return false;
    }

    /** Restore installation-local evidence only after the pending receipt has been promoted.
     * @param {{attemptId:string,resource:string}} attempt @param {LifecycleScope} scope @param {number|null|undefined} session */
    async resumeConfirmed115(attempt, scope, session) {
        const active = () => !this.disposed && !this.scope.disposed && !scope.disposed && this.isSubmissionSession(session)
            && this.settings.snapshot().enable115OfflineVerify === true && parseBooleanSetting(this.getSetting("enable115Offline", false), false);
        if (!active()) return;
        try {
            const history = await this.state.getOfflineHistory();
            const item = history.find((/** @type {any} */ entry) => entry.id === attempt.attemptId
                && entry.providerId === "115" && entry.resource === attempt.resource);
            if (!active() || !item?.carNum) return;
            const { payload } = await this.verificationHistory.prepare(item, this.offline, scope, "");
            if (!active() || !payload || payload.readOnly) return;
            await this.continueConfirmed115(payload, { carNum: item.carNum }, item.resource, active, { recovered: true });
        } catch (error) {
            if (active() && !isAbortError(error)) this.recordError("offline-resume-115-verification", error);
        }
    }

    /** Start verification once the resource lock has been released, including for recovered tasks.
     * @param {any} verification @param {any} movie @param {string} resource @param {()=>boolean} active
     * @param {{recovered?:boolean,localHistoryFailed?:boolean}} [options] @returns {Promise<VerificationTarget|null>} */
    async continueConfirmed115(verification, movie, resource, active, { recovered, localHistoryFailed } = {}) {
        const enabled = () => active() && this.settings.snapshot().enable115OfflineVerify === true
            && parseBooleanSetting(this.getSetting("enable115Offline", false), false);
        if (!enabled()) return null;
        const prefix = movie.carNum ? `${movie.carNum} · ` : "";
        const queued = typeof this.verificationQueue?.enqueue === "function";
        if (!queued && typeof this.verify?.afterSubmit !== "function") {
            this.notifications.info(verification.existingTask && !recovered
                ? `${prefix}云端任务已存在（核验服务不可用）`
                : `${prefix}115 核验服务不可用，未自动重命名或标记下载`);
            return null;
        }
        if (verification.existingTask && !verification.accountId && !recovered && this.offline?.getAccountIdentity) {
            try { verification.accountId = (await this.offline.getAccountIdentity("one115", { scope: this.scope, force: true }))?.accountId; }
            catch { /* The verifier blocks writes without an account. */ }
            if (!enabled()) return null;
        }
        const { attemptId, infoHash, taskId, carNum } = verification;
        /** @type {VerificationTarget} */
        const target = { attemptId, infoHash, taskId, carNum };
        const payload = queued ? { ...verification, resource } : verification;
        const handedOff = handoffVerification(this.window, this.storage, payload, movie);
        if (!handedOff) void this.dispatch115Verification(payload, movie, { onOutcome: outcome => target.onOutcome?.(outcome) });
        if (recovered) this.notifications.info(`${prefix}已核实云端存在该任务，正在核验文件`);
        else if (verification.existingTask) this.notifications.info(`${prefix}云端任务已存在，正在核验并同步重命名与下载状态`);
        else if (!localHistoryFailed) {
            const suffix = handedOff ? "" : queued ? "，后台自动核验中" : "，正在核验（请保持页面打开）";
            this.notifications.ok(`${prefix}115 离线任务已创建${suffix}`);
        }
        return target;
    }

    /** @param {any} provider @param {boolean} [unbound] @returns {Promise<boolean>} */
    confirmRetry(provider, unbound = false) {
        if (this.scope.disposed) return Promise.resolve(false);
        return new Promise((resolve) => {
            const $ = this.getJQuery(), content = $('<div class="jhs-form-dialog jhs-ui"></div>')
                .append($("<p></p>").text(unbound
                    ? `上次提交到 ${provider.name} 的任务没有记录账号。请先核对云盘，避免重复下载。继续将使用当前账号新建任务。`
                    : `请先在 ${provider.name} 核实任务。重新提交可能产生重复任务。`));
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
                btn: ["取消", unbound ? "已核实，新建任务" : "已核实，重新提交"],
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

    /** @param {unknown} event @param {string} resource @param {JQueryHandle|null} [button] @param {any} [context] @param {string|null} [retryOf] @param {{forceAvailabilityRefresh?:boolean,preferredProviderId?:string,previousOutcome?:string,expectedReceipt?:string|null,pickFolder?:boolean}} [options] */
    async submitResource(event, resource, button = null, context = null, retryOf = null, options = {}) {
        const $ = this.getJQuery();
        button = button ?? $();
        const resourceKey = canonicalSubmissionResource(String(resource ?? ""));
        if (this.scope.disposed || button.hasClass("loading") || !resourceKey || this._inFlightResources.has(resourceKey)) return;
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
        const restoreButton = () => {
            button.removeClass("loading").removeAttr("aria-busy aria-disabled");
            if (button.text() !== original) button.text(original);
        };
        let attemptId = "";
        let submitted = false;
        let submissionOutcome = "";
        let uncertainReason = "未收到明确回执";
        let localHistoryFailed = false;
        /** @type {string|null} */ let receiptKey = null;
        /** @type {any|null} */ let selected = null;
        /** @type {any} */ let info = null;
        /** @type {string | undefined} */ let tokenUsed;
        /** @type {any} */ let submitResult = null;
        /** @type {string | undefined} */ let verifyAccountId;
        let verifyFolderId = "";
        /** @type {any} */ let verification;
        /** @type {VerificationTarget | null} */
        let started115Verify = null;
        try {
            const busy = () => button.addClass("loading").attr({ "aria-busy": "true", "aria-disabled": "true" });
            busy();
            let candidates = await this.registry.getCandidates(resource, { force: Boolean(options.forceAvailabilityRefresh) });
            if (!candidates.length && !options.forceAvailabilityRefresh && active()) candidates = await this.registry.getCandidates(resource, { force: true });
            if (!active()) return;
            if (!candidates.length) {
                this.notifications.error(this.registry.getUnavailableReason?.() || "离线不可用，请检查授权与设置");
                return;
            }
            if (candidates.length > 1) restoreButton();
            selected = options.preferredProviderId
                ? candidates.find((candidate) => candidate.provider.id === options.preferredProviderId)
                : await this.chooseCandidate(trigger, candidates);
            if (options.preferredProviderId && !selected) {
                this.notifications.info("原服务不可用，请恢复后核实重试");
                return;
            }
            if (!selected || !active()) return;
            const providerId = selected.provider.id;
            const destination = providerId + ":" + resourceKey;
            if (!this.submissionReceipts && this._submittedResources.has(destination) && !retryOf) return;
            busy().text("提交中");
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
            /** @type {string | undefined} */ let folderAccountId;
            if (providerId === "115") {
                if (options.pickFolder) {
                    button.text("选择目录");
                    const picker = new LifecycleScope("115-once");
                    const release = this.ownCleanup(() => picker.dispose());
                    const enabled = () => active() && parseBooleanSetting(this.getSetting("enable115Offline", false), false);
                    try {
                        if (this.settings?.addEventListener) picker.listen(this.settings, "settings.changed", () => { if (!enabled()) release(); });
                        if (initiallyConnected && this.window.MutationObserver) {
                            const observer = new this.window.MutationObserver(() => { if (!enabled()) release(); });
                            observer.observe(this.document.body, { childList: true, subtree: true });
                            picker.ownObserver(observer);
                        }
                        const target = await pick115OfflineFolder({
                            document: this.document, jquery: $, dialog: this.dialog, scope: picker, offline: this.offline,
                            title: "选择目录并提交到 115（仅本次）", active: enabled,
                        });
                        if (!target || !enabled() || picker.disposed) return;
                        verifyFolderId = target.folderId;
                        folderAccountId = target.accountId;
                        button.text("提交中");
                    } catch (error) {
                        if (!picker.disposed && enabled()) this.notifications.error(error instanceof Error ? error.message : "无法读取 115 目录");
                        return;
                    } finally { release(); }
                } else {
                    verifyFolderId = String(normalizeCloudSetting("oneOneFiveOfflineFolderId", this.getSetting("oneOneFiveOfflineFolderId", "")));
                    if (verifyFolderId) folderAccountId = await this.default115FolderAccount(verifyFolderId, active);
                }
            }
            const detailRoot = trigger || null;
            const closeContext = { root: detailRoot, layerIndex: this.ui.getOwningLayerIndex?.({ root: detailRoot }) ?? this.getOwningLayerIndex(detailRoot) };
            /** @type {{raw:string|null, key:string|null, binding?:string}|null} */ let confirmed = null;
            /** @type {OfflineSelection | null} */ let selection = null;
            const uncertainRetry = retryOf && options.previousOutcome !== "failed";
            const submitAndRecord = async () => {
                if (!active()) return false;
                if (!await selected.provider.isEnabled()) throw Object.assign(new Error("所选离线服务已关闭，未提交任务"), { code: "SERVICE_DISABLED" });
                if (!active()) return false;
                let previous;
                if (this.submissionReceipts) {
                    try {
                        await this.submissionReceipts.prune(this.submissions.SUBMISSION_RECEIPT_MS);
                        previous = await this.submissions.readSubmissionReceipt(resource, providerId);
                        if (!previous) throw new Error();
                        receiptKey = previous.writeKey;
                        if (options.expectedReceipt !== undefined && previous.raw !== options.expectedReceipt) return "changed";
                        if (confirmed && (previous.raw !== confirmed.raw || previous.key !== confirmed.key)) return "changed";
                    } catch {
                        throw Object.assign(new Error("无法建立跨标签提交保护，未提交任务"), { code: "SUBMISSION_GUARD_UNAVAILABLE" });
                    }
                }
                const existingReceipt = previous?.receipt;
                if (!confirmed && (existingReceipt || uncertainRetry)) {
                    return { raw: previous?.raw ?? null, key: previous?.key ?? null, pending: existingReceipt?.state === "pending" ? existingReceipt : null };
                }
                if (selected.provider.id === "115" && this.needsFileSelection(resource) && !selection) return "select-files";
                const account = this.submissionSession || confirmed?.binding || (providerId === "123" || folderAccountId) && this.submissionReceipts
                    ? await this.getSubmissionAccount(providerId, this.scope) : null;
                if (selected.provider.id === "123") tokenUsed = (account?.token ?? await this.pan123Credential.getStoredToken()) || "";
                if (!active()) return false;
                if (confirmed?.binding) this.submissions.assertSubmissionAccount(confirmed.binding, account?.binding);
                if (folderAccountId && account) this.submissions.assertSubmissionAccount(folderAccountId, account.accountId);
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
                    if (providerId === "115") verifyAccountId = folderAccountId ?? account?.accountId;
                    submitResult = await selected.provider.submit(resource, info, { isActive: active, account: providerAccount,
                        ...(providerId === "115" && { folderId: verifyFolderId, folderAccountId, ...(selection && { selection }) }),
                        onResolved, onMutationDispatch: (/** @type {string | undefined} */ accountId) => {
                            if (!active()) throw new JhsError("ABORTED", "界面已关闭，未提交任务");
                            if (folderAccountId) this.submissions.assertSubmissionAccount(folderAccountId, accountId);
                            if (accountId) verifyAccountId = accountId;
                            dispatched = true;
                        },
                    });
                    submissionOutcome = "submitted";
                } catch (error) {
                    failure = error;
                    const record = /** @type {any} */ (error);
                    if (record?.code === "TIMEOUT") uncertainReason = "云盘响应超时";
                    else if (record?.code === "NETWORK_ERROR") uncertainReason = "云盘连接中断";
                    else if (["PARSE_ERROR", "INVALID_RESPONSE"].includes(record?.code)) uncertainReason = "云盘回执格式异常";
                    const rejected = record?.details?.submissionOutcome === "rejected" || [401, 403, 429].includes(record?.details?.status);
                    submissionOutcome = rejected ? "failed" : record?.code === "TASK_EXISTS" ? "exists" : dispatched ? "unknown" : "failed";
                }
                submitted = ["submitted", "exists"].includes(submissionOutcome);
                if (submitted && !this.submissionReceipts) this._submittedResources.add(destination);
                if (receiptKey && previous) {
                    try {
                        if (submitted) await this.submissionReceipts.write(receiptKey, "submitted", { ...attempt, ...(resolutionId && { resolutionId }) });
                        else if (submissionOutcome === "failed") await this.submissionReceipts.restore(receiptKey, previous.canonicalRaw);
                        else if (verifyAccountId && !account && selected.provider.id === "115") {
                            const accountBinding = await this.getSubmissionDigest(JSON.stringify(["offline-account-v1", "115", verifyAccountId]));
                            if (accountBinding) await this.submissionReceipts.write(receiptKey, "pending", { ...attempt, accountBinding }, pendingReceipt);
                        }
                        if (submissionOutcome !== "failed") await this.submissions.retireLegacyReceipt(receiptKey, previous);
                    } catch (error) {
                        this.recordError("offline-submit-receipt", error);
                    }
                }
                if (submitted && ownerActive() && selected.provider.id === "115") this.offline.login115?.record?.("ready");
                if (submitted && ownerActive()) this.registry.updateAvailability(selected.provider.id, { available: true, authState: "ready", reason: "最近提交成功" });
                const failureRecord = /** @type {any} */ (failure);
                if (["SUBMIT_CANCELLED", "SERVICE_DISABLED", "ABORTED"].includes(failureRecord?.code) && !dispatched) throw failure;
                if (selected.provider.id === "115" && submissionOutcome !== "failed") {
                    const ed2k = parseEd2kFile(resource);
                    const existing = submissionOutcome === "exists";
                    verification = {
                        attemptId, ...(existing && { existingTask: true }),
                        ...(ed2k && { ed2kSize: ed2k.size, ed2kName: resource.split("|")[2] }),
                        taskId: String(submitResult?.taskId ?? submitResult?.task_id ?? ""),
                        ...(submitResult?.taskIdIsHash && { taskIdIsHash: true }),
                        infoHash: ed2k?.hash ?? String(submitResult?.infoHash ?? submitResult?.info_hash ?? extractInfoHash(resource) ?? ""),
                        accountId: submitResult?.accountId ?? verifyAccountId,
                        ...((selection || !existing) && { filesSelected: Boolean(selection) }),
                        folderId: String(submitResult?.folderId ?? verifyFolderId ?? ""),
                        carNum: String(info?.carNum ?? ""),
                        ...(info?.title && { title: String(info.title) }),
                        ...((info?.actors || info?.actress) && { actors: [info.actress, info.actors].filter(Boolean).join(" ") }),
                    };
                    try { await this.verificationHistory.remember(verification); }
                    catch (error) { this.recordError("offline-115-attempt", error); }
                }
                try {
                    await this.state.appendOfflineHistory({ id: attempt.attemptId, providerId: selected.provider.id, providerName: selected.provider.name, resource, resourceType: /^ed2k:/i.test(resource) ? "ed2k" : "magnet", carNum: info.carNum,
                        ...(selected.provider.id === "115" && { filesSelected: Boolean(selection) }),
                        ...(resolutionId && { resourceId: resolutionId }), status: submitted ? "submitted" : submissionOutcome === "unknown" ? "pending" : "failed", submissionOutcome, errorCode: failureRecord?.code, errorMessage: submitted ? undefined : offlineErrorLabel(failureRecord?.code), retryOf });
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
                if (!active()) return;
                // Pin the account before asking. An unbound legacy attempt cannot prove anything
                // about this account, but the user can explicitly start a separate task on it.
                let binding;
                if (result.pending) {
                    const account = await this.getSubmissionAccount(providerId, this.scope);
                    if (!active()) return;
                    binding = account.binding;
                    if (result.pending.accountBinding) this.submissions.assertSubmissionAccount(result.pending.accountBinding, binding);
                }
                const unbound = Boolean(result.pending && !result.pending.accountBinding);
                if (!await this.confirmRetry(selected.provider, unbound) || !active()) return;
                confirmed = { key: result.key, raw: result.raw, binding };
                const refreshed = await this.registry.getCandidates(resource, { force: true });
                selected = refreshed.find((item) => item.provider.id === providerId);
                if (!active()) return;
                if (!selected) {
                    this.notifications.info("原服务不可用，请恢复后核实重试");
                    return;
                }
                result = await submitWithSelection();
            }
            // A replaced button cannot cancel an accepted task. The owner and session still must be live.
            if (!ownerActive()) return;
            if (!buttonActive() && !submitted && submissionOutcome !== "unknown") return;
            const carPrefix = info?.carNum ? `${info.carNum} · ` : "";
            if (result === "busy") {
                this.notifications.info(`${carPrefix}该资源正在其他标签页提交，请勿重复操作`);
                return;
            }
            if (result === "changed") {
                this.notifications.info(`${carPrefix}其他操作已更新提交状态，请重新核实`);
                return;
            }
            const recovered = submissionOutcome === "unknown";
            if (recovered) {
                const identity = providerId === "115" ? verifyAccountId : tokenUsed;
                const checking = () => ownerActive() && parseBooleanSetting(this.getSetting(providerId === "115" ? "enable115Offline" : "enable123Offline", providerId === "123"), false);
                if (identity && receiptKey && checking()) {
                    if (buttonActive()) button.text("核验中");
                    this.notifications.info(`${carPrefix}${uncertainReason}，正在自动核验云端任务`);
                    submitted = await this.autoCheckSubmission(resource, attemptId, providerId, identity, checking);
                    if (!checking()) return;
                }
                if (!submitted) {
                    if (ownerActive()) this.notifications.info(`${carPrefix}暂未确认云端任务，未重复提交`);
                    return;
                }
                if (!this.submissionReceipts) this._submittedResources.add(destination);
                if (localHistoryFailed) this.notifications.info(`${carPrefix}已核实云端存在该任务，本地记录保存失败，请勿重复提交`);
                if (verification) verification.existingTask = true;
            }
            if (!result) return;
            if (buttonActive()) button.text("已提交");
            if (verification && this.settings.snapshot().enable115OfflineVerify === true) {
                started115Verify = await this.continueConfirmed115(verification, info, resource, ownerActive, { recovered, localHistoryFailed });
                return;
            }
            const isExisting = submissionOutcome === "exists";
            if (!localHistoryFailed && ownerActive()) {
                if (recovered) this.notifications.ok(`${carPrefix}已核实云端存在该任务，请勿重复提交`);
                else this.notifications.ok(isExisting ? `${carPrefix}云端任务已存在` : `${carPrefix}${selected.provider.name} 离线任务已创建`);
            }
            if (isExisting || recovered) return;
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
                if (started115Verify) {
                    this.trackButtonVerification(button, original, started115Verify, mounted);
                } else {
                    let release = () => {};
                    const timer = this.window.setTimeout(() => { release(); if (mounted()) restoreButton(); }, this.BUTTON_COOLDOWN_MS);
                    this._pendingButtonTimers.add(timer);
                    release = this.ownCleanup(() => { this.window.clearTimeout(timer); this._pendingButtonTimers.delete(timer); });
                }
            } else if (mounted()) restoreButton();
        }
    }

    /** Track live 115 verification status on the triggering offline button after the initial cooldown.
     * @param {JQueryHandle} button @param {string} original
     * @param {{ attemptId: string, infoHash: string, taskId: string, carNum: string, onOutcome?: ((outcome: any) => void) }} target
     * @param {() => boolean} mounted */
    trackButtonVerification(button, original, target, mounted) {
        const attemptId = String(target.attemptId || "").trim().toUpperCase();
        const infoHash = String(target.infoHash || "").trim().toUpperCase();
        const taskId = String(target.taskId || "").trim().toUpperCase();
        const lookupKeys = [attemptId, infoHash, taskId].filter(Boolean);
        const matches = (/** @type {any} */ update) => {
            if (!update || typeof update !== "object") return false;
            const uAttempt = String(update.attemptId || "").trim().toUpperCase();
            if (uAttempt) return Boolean(attemptId) && uAttempt === attemptId;
            const uHash = String(update.infoHash || "").trim().toUpperCase();
            if (uHash && infoHash) return uHash === infoHash;
            const uTask = String(update.taskId || "").trim().toUpperCase();
            if (uTask && taskId) return uTask === taskId;
            return false;
        };
        const isTerminal = (/** @type {any} */ status, /** @type {boolean} */ fromOutcome) => {
            if (!status) return false;
            if (status.status !== "pending") return true;
            return fromOutcome || ["TASK_NOT_FOUND", "TIMEOUT", "VERIFY_TIMEOUT"].includes(status.code);
        };
        const readSnapshot = () => {
            if (typeof this.offline?.getVerificationStatus !== "function") return null;
            for (const key of lookupKeys) {
                const status = this.offline.getVerificationStatus(key);
                if (status && (!status.attemptId || String(status.attemptId).trim().toUpperCase() === attemptId)) return status;
            }
            return null;
        };

        let cooldownDone = false;
        let settled = false;
        /** @type {any} */ let latestStatus = readSnapshot();
        let latestFromOutcome = false;
        let releaseCooldown = () => {};
        let releaseReset = () => {};
        let releaseSub = () => {};
        const cleanupAll = () => {
            releaseCooldown();
            releaseReset();
            releaseSub();
        };
        const restore = () => {
            cleanupAll();
            if (mounted()) button.removeClass("loading").removeAttr("aria-busy aria-disabled data-jhs-verify-state title").text(original);
        };
        const render = () => {
            if (!cooldownDone || settled || !mounted()) return;
            const current = latestStatus ?? readSnapshot();
            if (!current) {
                restore();
                return;
            }
            if (current.status === "disabled" || current.status === "cancelled") {
                restore();
                return;
            }
            if (!isTerminal(current, latestFromOutcome)) {
                button.removeClass("loading").removeAttr("aria-busy aria-disabled")
                    .attr({ "data-jhs-verify-state": "pending", title: String(current.summary || "115 核验中…") })
                    .text("核验中…");
                return;
            }
            settled = true;
            releaseSub();
            if (current.status === "verified") {
                button.removeClass("loading").removeAttr("aria-busy aria-disabled")
                    .attr({ "data-jhs-verify-state": "verified", title: String(current.summary || "115 核验通过") })
                    .text("已核验");
                return;
            }
            const reason = String(current.summary || (current.code === "TASK_NOT_FOUND" ? "未找到本次提交" : current.code === "VERIFY_TIMEOUT" || current.code === "TIMEOUT" ? "核验超时" : "核验未完成"));
            button.removeClass("loading").removeAttr("aria-busy aria-disabled")
                .attr({ "data-jhs-verify-state": String(current.status || "unverified"), title: reason })
                .text("待核验");
            const resetTimer = this.window.setTimeout(() => { releaseReset(); restore(); }, 2500);
            this._pendingButtonTimers.add(resetTimer);
            releaseReset = this.ownCleanup(() => { this.window.clearTimeout(resetTimer); this._pendingButtonTimers.delete(resetTimer); });
        };

        const applyUpdate = (/** @type {any} */ update, /** @type {boolean} */ fromOutcome) => {
            if (!update || settled) return;
            latestStatus = update;
            latestFromOutcome = latestFromOutcome || fromOutcome;
            if (cooldownDone) render();
        };

        target.onOutcome = (/** @type {any} */ outcome) => {
            if (outcome) applyUpdate(outcome, true);
            else if (cooldownDone && !settled && !latestStatus) restore();
        };

        if (typeof this.offline?.onVerificationUpdate === "function") {
            const unsub = this.offline.onVerificationUpdate((/** @type {any} */ update) => {
                if (matches(update)) applyUpdate(update, false);
            });
            if (typeof unsub === "function") releaseSub = this.ownCleanup(unsub);
        }

        const cooldownTimer = this.window.setTimeout(() => {
            releaseCooldown();
            cooldownDone = true;
            if (!mounted()) { cleanupAll(); return; }
            render();
        }, this.BUTTON_COOLDOWN_MS);
        this._pendingButtonTimers.add(cooldownTimer);
        releaseCooldown = this.ownCleanup(() => { this.window.clearTimeout(cooldownTimer); this._pendingButtonTimers.delete(cooldownTimer); });
    }

    /** Dispatch a 115 verification payload to the persistent queue when available, falling back to local verification.
     * @param {any} payload @param {any} movie @param {{ onOutcome?: (outcome: any) => void }} [options] */
    async dispatch115Verification(payload, movie, options = {}) {
        if (this.scope.disposed || this.disposed) return null;
        if (typeof this.verificationQueue?.enqueue === "function") {
            try {
                const outcome = await this.verificationQueue.enqueue(payload, movie, {
                    scope: this.scope,
                    notifyOnComplete: false,
                    markDownloaded: () => this.markDownloaded(movie),
                });
                options.onOutcome?.(outcome);
                if (this.scope.disposed || this.disposed || !outcome || typeof outcome !== "object") return outcome ?? null;
                if (!outcome.notified && outcome.status) await this.notifyVerificationOutcome(payload, movie, outcome);
                return outcome;
            } catch (error) {
                if (this.scope.disposed || this.disposed || isAbortError(error)) return null;
                this.recordError("offline-verify-115-queue", error);
                const label = payload?.ed2kSize === undefined ? "115 磁力" : "115 ED2K";
                const carPrefix = payload?.carNum ? `${payload.carNum} · ${label}` : label;
                this.notifications?.info?.(`${carPrefix} 离线核验未能完成`);
                return null;
            }
        }
        return this.runPostSubmitVerify(payload, movie, options.onOutcome);
    }

    /** Keep retries on the original cloud, including after explicit failure.
     * @param {any} item @param {unknown} [event] @param {JQueryHandle} [button] */
    async retryOfflineRecord(item, event, button) {
        if (!item?.resource || !item.id || !this.hasProvider(item.providerId)) return false;
        const pending = isOfflineSubmissionPending(item);
        return this.submitResource(event, item.resource, button, { carNum: item.carNum }, item.id, {
            forceAvailabilityRefresh: true, preferredProviderId: item.providerId,
            previousOutcome: pending ? "unknown" : item.submissionOutcome || item.status,
        });
    }

    /** Re-verify an existing 115 offline history record without resubmitting it. @param {any} item */
    async reverifyOfflineRecord(item) {
        if (this.scope.disposed || this.disposed) return false;
        if (!parseBooleanSetting(this.getSetting("enable115Offline", false), false)) {
            this.notifications?.info?.("115 离线服务已关闭");
            return false;
        }
        if (!item?.resource) return false;
        const movie = { carNum: String(item.carNum || "") };
        if (typeof this.verificationQueue?.reverify === "function") {
            const outcome = await this.verificationQueue.reverify(item, {
                scope: this.scope,
                movie,
                notifyOnComplete: false,
                markDownloaded: () => this.markDownloaded(movie),
            });
            if (outcome && typeof outcome === "object" && !outcome.notified && outcome.status) {
                await this.notifyVerificationOutcome(
                    { carNum: movie.carNum, ed2kSize: parseEd2kFile(item.resource)?.size },
                    movie,
                    outcome,
                );
            }
            return outcome === false ? false : outcome ?? true;
        }
        if (typeof this.verify?.afterSubmit !== "function") {
            this.notifications?.info?.("115 核验服务不可用");
            return false;
        }
        let folderId = "";
        try { folderId = String(normalizeCloudSetting("oneOneFiveOfflineFolderId", this.getSetting("oneOneFiveOfflineFolderId", "")) || ""); }
        catch { folderId = ""; }
        const release = this.offline.reserveVerification?.(item.id);
        try {
            const { payload, blocked } = await this.verificationHistory.prepare(item, this.offline, this.scope, folderId, this.getSetting("oneOneFiveOfflineFolderBinding", ""));
            if (this.scope.disposed || this.disposed) return false;
            if (blocked) {
                await this.notifyVerificationOutcome({ carNum: movie.carNum, ed2kSize: parseEd2kFile(item.resource)?.size }, movie, blocked);
                return blocked;
            }
            await this.runPostSubmitVerify(payload, movie);
            return true;
        } finally { release?.(); }
    }

    /** Emit user-facing notification for a finished 115 verification outcome.
     * @param {{ ed2kSize?: number, carNum?: string, readOnly?: boolean, accountId?: string }} payload @param {any} movie @param {any} outcome */
    async notifyVerificationOutcome(payload, movie, outcome) {
        if (this.scope.disposed || this.disposed || !outcome || outcome.status === "disabled") return;
        const label = payload.ed2kSize === undefined ? "115 磁力" : "115 ED2K";
        const carPrefix = payload.carNum ? `${payload.carNum} · ${label}` : label;
        const cleanup = [];
        if (outcome.renameSummary) cleanup.push(outcome.renameSummary);
        if (outcome.cleanupWarning) cleanup.push("杂项清理未确认");
        if (outcome.removedTask) cleanup.push("已移除任务");
        if (Number(outcome.removedFileCount) > 0) cleanup.push(`已清理 ${outcome.removedFileCount} 个文件`);
        const suffix = cleanup.length ? `（${cleanup.join("，")}）` : "";
        if (outcome.status === "verified") {
            if (this.settings.snapshot().enable115OfflineVerify !== true) return;
            if (payload.readOnly || outcome.readOnly) {
                this.notifications?.info?.(`${carPrefix} 当前账号只读核验通过，未修改云盘或下载状态`);
                return;
            }
            let marked = outcome.marked;
            if (marked === undefined && payload.accountId) {
                const current = await this.offline.getAccountIdentity("one115", { scope: this.scope, force: true });
                if (this.scope.disposed || this.disposed) return;
                if (current.accountId !== payload.accountId) {
                    this.notifications?.info?.(`${carPrefix} 账号已切换，已停止核验`);
                    return;
                }
                const live = this.settings.snapshot();
                if (live.enable115Offline !== true || live.enable115OfflineVerify !== true) return;
                marked = await this.markDownloaded(movie);
            }
            if (this.scope.disposed || this.disposed) return;
            const message = `${carPrefix} 离线核验通过${marked ? "，已标记下载" : "，未标记下载"}${suffix}`;
            if (!marked || outcome.renameWarning || outcome.cleanupWarning) this.notifications?.info?.(message);
            else this.notifications?.ok?.(message);
        } else if (outcome.status === "pending") {
            if (["VERIFYING", "WAIT_SCAN", "WAIT_TASK", "WAIT_INDEX"].includes(outcome.code)) return;
            const reason = outcome.code === "TASK_NOT_FOUND" ? "未找到本次提交" : "核验超时";
            this.notifications?.info?.(`${carPrefix} ${reason}，未自动重命名或标记下载，请前往云盘确认`);
        } else if (outcome.status === "undersized") {
            this.notifications?.error?.(`${carPrefix} 离线视频体积低于阈值${suffix}`);
        } else if (outcome.status === "failed") {
            this.notifications?.error?.(`${carPrefix} 离线任务失败${suffix}`);
        } else if (outcome.status === "unverified") {
            this.notifications?.info?.(outcome.code === "TASK_SCAN_INCOMPLETE"
                ? `${carPrefix} · ${outcome.summary}`
                : `${carPrefix} 离线核验未完成（${outcome.summary || "信息不足"}），请前往云盘确认${suffix}`);
        }
    }

    /** Run asynchronous 115 post-submission verification on an owned child scope without blocking submission. */
    /** @param {{ taskId: string, infoHash: string, ed2kSize?: number, title?: string, actors?: string, accountId?: string, folderId: string, carNum: string, filesSelected?: boolean, existingTask?: boolean, readOnly?: boolean, attemptId?: string }} payload @param {any} movie @param {(outcome: any) => void} [onOutcome] */
    async runPostSubmitVerify(payload, movie, onOutcome) {
        if (this.scope.disposed || this.disposed || typeof this.verify?.afterSubmit !== "function") return;
        const verifyScope = new LifecycleScope("offline-verify-115");
        const label = payload.ed2kSize === undefined ? "115 磁力" : "115 ED2K";
        const carPrefix = payload.carNum ? `${payload.carNum} · ${label}` : label;
        const release = this.ownCleanup(() => verifyScope.dispose());
        try {
            const outcome = await this.verify.afterSubmit(payload, {
                scope: verifyScope, ...(!payload.readOnly && { markDownloaded: () => this.markDownloaded(movie) }),
            });
            if (verifyScope.disposed || this.scope.disposed || this.disposed || !outcome) return;
            onOutcome?.(outcome);
            await this.notifyVerificationOutcome(payload, movie, outcome);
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
        for (const button of this._ownedNativeButtons) { sync115FolderAction(button, false); button.remove?.(); }
        this._ownedNativeButtons.clear();
        this.clear115LoginLinks();
        if (this.window.offlineProviderRegistry === this.registry) delete this.window.offlineProviderRegistry;
        this.started = false;
    }
}
