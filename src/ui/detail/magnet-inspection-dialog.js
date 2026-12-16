// @ts-check

import { openOwnedDialog } from "../../core/dialog-shell.js";
import { normalizeHttpUrl } from "../../core/feature-helpers.js";
import { isAbortError } from "../../core/jhs-error.js";
import { LifecycleScope } from "../../core/lifecycle-scope.js";
import { renderStateView } from "../../core/ui-primitives.js";

export const MAGNET_INSPECTION_STYLES = `
    .jhs-magnet-inspection { display:grid; gap:var(--jhs-space-4); padding:var(--jhs-space-4); color:var(--jhs-text); }
    .jhs-magnet-inspection__header { display:grid; gap:var(--jhs-space-2); }
    .jhs-magnet-inspection__name { margin:0; color:var(--jhs-text); font-size:var(--jhs-font-size-md); font-weight:var(--jhs-font-weight-semibold); overflow-wrap:anywhere; }
    .jhs-magnet-inspection__meta { display:flex; flex-wrap:wrap; gap:var(--jhs-space-2); }
    .jhs-magnet-inspection__gallery { display:grid; grid-template-columns:repeat(auto-fill, minmax(140px, 1fr)); gap:var(--jhs-space-2); }
    .jhs-magnet-inspection__thumb { display:block; width:100%; height:auto; min-height:0; padding:0; overflow:hidden; border:1px solid var(--jhs-border); border-radius:var(--jhs-radius-sm); background:var(--jhs-surface-2); aspect-ratio:16/10; cursor:pointer; }
    .jhs-magnet-inspection__thumb:hover { border-color:var(--jhs-accent); }
    .jhs-magnet-inspection__thumb img { display:block; width:100%; height:100%; object-fit:cover; }
`;

/** @param {unknown} sizeBytes */
export function formatInspectionSize(sizeBytes) {
    if (typeof sizeBytes !== "number" || !Number.isFinite(sizeBytes) || sizeBytes < 0) return "大小未知";
    const units = ["B", "KB", "MB", "GB", "TB", "PB"];
    let index = 0;
    let value = sizeBytes;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index += 1;
    }
    return `${index === 0 || Number.isInteger(value) ? value.toFixed(0) : value.toFixed(2)} ${units[index]}`;
}

/** @param {unknown} error */
export function magnetInspectionErrorMessage(error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    switch (code) {
        case "INVALID_MAGNET":
            return { message: "磁力链接无效或格式不受支持，无法验车", retryable: false };
        case "NOT_FOUND":
            return { message: "未找到该磁力资源的验车信息", retryable: false };
        case "RATE_LIMITED":
            return { message: "验车请求过于频繁，请稍后再试", retryable: false };
        case "CIRCUIT_OPEN":
            return { message: "验车服务暂时熔断，请稍后再试", retryable: false };
        case "INVALID_RESPONSE":
        case "PARSE_ERROR":
            return { message: "验车返回数据解析失败，请稍后重试", retryable: false };
        case "TIMEOUT":
            return { message: "验车请求超时，请检查网络后重试", retryable: true };
        case "NETWORK_ERROR":
            return { message: "验车网络请求失败，请检查连接后重试", retryable: true };
        default:
            return { message: "验车失败，请稍后重试", retryable: false };
    }
}

/** @param {unknown} value @param {string} baseUrl */
function normalizeScreenshotUrl(value, baseUrl) {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^data:image\/(?:png|jpe?g|gif|webp|svg\+xml)[;,]/i.test(trimmed)) return trimmed;
    return normalizeHttpUrl(trimmed, baseUrl);
}

/**
 * Open a modal dialog that inspects a magnet link on demand and displays its metadata & screenshots.
 * @param {{
 *   document?: Document,
 *   dialog: Pick<import("../../contracts/ports.js").DialogPort, "open" | "close">,
 *   ui: { jquery: (value: any) => any, setupEscClose?: (id: number) => void, openImageViewer: (source: string | Element, options?: Record<string, any>) => unknown },
 *   scope: LifecycleScope,
 *   magnet: string,
 *   title?: string,
 *   inspect: (magnet: string, options: { scope: LifecycleScope }) => Promise<{ name?: string, type?: string, fileType?: string, sizeBytes?: number, count?: number, screenshots?: string[] }>,
 *   onError?: (error: unknown) => void,
 * }} options
 */
export function openMagnetInspectionDialog({ document = globalThis.document, dialog, ui, scope, magnet, title = "", inspect, onError }) {
    scope.assertActive();
    const jq = ui.jquery;
    const root = document.createElement("section");
    root.className = "jhs-magnet-inspection jhs-ui";
    const body = document.createElement("div");
    body.className = "jhs-magnet-inspection__body";
    root.append(body);
    root.style.display = "none";
    document.body.append(root);

    /** @type {HTMLElement} */ let dialogRoot = root;
    let attemptGeneration = 0;

    const renderLoading = () => {
        if (scope.disposed) return;
        renderStateView(body, {
            type: "loading",
            title: "正在验车…",
            description: "正在查询磁力文件信息与截图",
            jquery: jq,
        });
    };

    /** @param {{ name?: string, type?: string, fileType?: string, sizeBytes?: number, count?: number, screenshots?: unknown[] }} result */
    const renderResult = (result) => {
        if (scope.disposed) return;
        jq(body).attr("aria-busy", "false").empty();

        const header = document.createElement("div");
        header.className = "jhs-magnet-inspection__header";

        const heading = document.createElement("h3");
        heading.className = "jhs-magnet-inspection__name";
        heading.textContent = typeof result?.name === "string" && result.name.trim() ? result.name.trim() : (title || "未命名资源");
        header.append(heading);

        const meta = document.createElement("div");
        meta.className = "jhs-magnet-inspection__meta";
        const appendBadge = (/** @type {string} */ text, accent = false) => {
            const badge = document.createElement("span");
            badge.className = `jhs-badge ${accent ? "jhs-badge--accent" : "jhs-badge--neutral"}`;
            badge.textContent = text;
            meta.append(badge);
        };
        if (result?.type) appendBadge(`类型：${String(result.type)}`, true);
        if (result?.fileType) appendBadge(`格式：${String(result.fileType)}`);
        if (!result?.type && !result?.fileType) appendBadge("类型未知");
        appendBadge(formatInspectionSize(result?.sizeBytes));
        const rawCount = Number(result?.count);
        appendBadge(Number.isFinite(rawCount) && rawCount >= 0 ? `${Math.trunc(rawCount)} 个文件` : "文件数未知");
        header.append(meta);
        body.append(header);

        const baseUrl = document.defaultView?.location?.href || "https://javdb.com/";
        const screenshots = (Array.isArray(result?.screenshots) ? result.screenshots : [])
            .map((item) => normalizeScreenshotUrl(item, baseUrl))
            .filter(/** @returns {item is string} */ (item) => typeof item === "string");

        if (!screenshots.length) {
            const emptyHost = document.createElement("div");
            body.append(emptyHost);
            renderStateView(emptyHost, { type: "empty", title: "暂无截图", jquery: jq });
            return;
        }

        const gallery = document.createElement("div");
        gallery.className = "jhs-magnet-inspection__gallery";
        screenshots.forEach((url, index) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "jhs-btn jhs-magnet-inspection__thumb";
            button.setAttribute("aria-label", `查看截图 ${index + 1}`);
            const image = document.createElement("img");
            image.src = url;
            image.alt = `截图 ${index + 1}`;
            image.loading = "lazy";
            button.append(image);
            scope.listen(button, "click", (event) => {
                event.preventDefault();
                event.stopPropagation();
                if (scope.disposed) return;
                ui.openImageViewer(screenshots[index], {
                    images: screenshots,
                    initialViewIndex: index,
                    owner: dialogRoot,
                    trigger: button,
                    scope,
                    imageKind: "photo",
                });
            });
            gallery.append(button);
        });
        body.append(gallery);
    };

    const runInspect = async () => {
        if (scope.disposed) return;
        const generation = ++attemptGeneration;
        const attemptScope = new LifecycleScope("magnet-inspection-attempt");
        const releaseAttempt = scope.addCleanup(() => attemptScope.dispose());
        renderLoading();
        try {
            const result = await inspect(magnet, { scope: attemptScope });
            if (scope.disposed || attemptScope.disposed || generation !== attemptGeneration) return;
            renderResult(result || {});
        } catch (error) {
            if (scope.disposed || attemptScope.disposed || generation !== attemptGeneration || isAbortError(error)) return;
            onError?.(error);
            const { message, retryable } = magnetInspectionErrorMessage(error);
            renderStateView(body, {
                type: "error",
                title: "验车失败",
                description: message,
                ...(retryable ? { actionLabel: "重试", onAction: () => { void runInspect(); } } : {}),
                jquery: jq,
            });
        } finally {
            releaseAttempt();
            attemptScope.dispose();
        }
    };

    openOwnedDialog(dialog, scope, {
        root,
        type: 1,
        title: "磁力验车",
        content: jq(root),
        ui: { size: "md", body: "scroll" },
        scrollbar: false,
        success: (/** @type {any} */ element, /** @type {number} */ id) => {
            root.style.display = "";
            dialogRoot = element?.nodeType === 1 ? element : element?.[0] ?? root;
            ui.setupEscClose?.(id);
        },
    });

    void runInspect();
}
