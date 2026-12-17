// @ts-check
import { prepareDialogOptions } from "./dialog-shell.js";
import { getIcon } from "./icons.js";
import { JHS_Z_INDEX } from "./theme.js";
import { closeOwnedPopover } from "./owned-popover.js";
import { sanitizeDiagnosticText } from "./diagnostic-text.js";

/** @typedef {"base" | "warn" | "error" | "debug"} LogLevel */
/** @typedef {{message: string, diagnosticMessage?: string, type: LogLevel, json: boolean, html: boolean, timestamp: Date}} LogEntry */
/** @typedef {{getDialogArea: (size?: string) => [string, string], setupEscClose?: (index: number) => void, releaseEscClose?: (index: number) => void}} DialogUi */

const labels = { base: "信息", warn: "警告", error: "错误", debug: "调试" };
const filters = { base: ["base", "warn", "error"], warn: ["warn"], error: ["error"], debug: Object.keys(labels) };
export const logFilterKey = "jhs_clog_filter";
const expandKey = "jhs_clog_expand";
const maximizeKey = "jhs_clog_maximize";
const urlPattern = /(?:(?:https?|ftp):\/\/|www\.|\/\/)[-A-Z0-9+&@#/%.?=~_|!:,;]*[-A-Z0-9+&@#/%=~_|]/gi;

/** @param {unknown} level @returns {level is LogLevel} */
export function isLogLevel(level) {
    return typeof level === "string" && Object.hasOwn(labels, level);
}

/** @param {string} url */
function linkHref(url) {
    if (url.startsWith("//")) return `https:${url}`;
    return /^www\./i.test(url) ? `https://${url}` : url;
}

/** Linkify text without re-parsing an HTML entry or replacing its existing links. @param {Text} node */
function linkify(node) {
    const text = node.data, matches = [...text.matchAll(urlPattern)];
    if (!matches.length) return;
    const doc = node.ownerDocument, fragment = doc.createDocumentFragment();
    let previous = 0;
    for (const { 0: url, index = previous } of matches) {
        const link = doc.createElement("a");
        link.href = linkHref(url);
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = url;
        fragment.append(text.slice(previous, index), link);
        previous = index + url.length;
    }
    fragment.append(text.slice(previous));
    node.replaceWith(fragment);
}

/** @param {LogEntry} entry */
function renderEntry(entry) {
    const row = document.createElement("div");
    row.className = "console-logger-entry";
    row.dataset.type = entry.type;
    const time = document.createElement("span");
    time.className = "console-logger-timestamp";
    time.textContent = `[${entry.timestamp.toTimeString().split(" ")[0]}]`;
    const message = document.createElement("span");
    message.className = "console-logger-message";
    message.dataset.type = entry.json ? "json" : "msg";
    if (entry.html) {
        const { body } = new DOMParser().parseFromString(entry.message, "text/html");
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
        let previousAnchor;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const anchor = node.parentElement?.closest("a");
            const href = linkHref(anchor?.getAttribute("href") ?? "");
            if (anchor && /^https?:\/\//i.test(href)) {
                if (anchor === previousAnchor) continue;
                const link = document.createElement("a");
                link.href = href;
                link.target = "_blank";
                link.rel = anchor.relList.contains("nofollow") ? "nofollow noopener noreferrer" : "noopener noreferrer";
                link.textContent = anchor.textContent;
                message.append(link);
                previousAnchor = anchor;
            } else {
                const text = document.createTextNode(node.textContent ?? "");
                message.append(text);
                if (!anchor) linkify(text);
            }
        }
    } else {
        const node = document.createTextNode(entry.message.replace(/<br\s*\/?>/gi, "\n"));
        message.append(node);
        linkify(node);
    }
    row.append(time, message);
    return row;
}

/** @param {string} className @param {string} [text] */
function button(className, text) {
    const element = document.createElement("button");
    element.type = "button";
    element.className = `jhs-btn jhs-btn--secondary jhs-btn--sm ${className}`;
    if (text) element.textContent = text;
    return element;
}

/** @param {import("./lifecycle-scope.js").LifecycleScope} scope @param {{entries: () => LogEntry[], filter: () => LogLevel, changeFilter: (level: LogLevel) => void, clear: () => void, copy?: (value: string) => Promise<unknown>, copyIssueReport?: () => Promise<unknown>}} model */
export function createLogPanel(scope, model) {
    const container = document.createElement("div");
    container.className = "console-logger-container jhs-ui";
    container.style.display = "none";
    const toggle = button("console-logger-toggle collapsed");
    toggle.classList.replace("jhs-btn--secondary", "jhs-btn--primary");
    toggle.setAttribute("aria-label", "展开或收起运行日志");
    toggle.innerHTML = getIcon("chevron-down");
    const panel = document.createElement("div");
    panel.className = "console-logger-window collapsed";
    const header = document.createElement("div");
    header.className = "console-logger-header";
    const title = document.createElement("div");
    title.className = "console-logger-title";
    title.textContent = "JHS 运行日志";
    const controls = document.createElement("div");
    controls.className = "console-logger-controls";
    const maximize = button("console-logger-maximize-toggle");
    const clear = button("", "清空");
    clear.addEventListener("click", model.clear);
    const copy = button("", "复制全部日志");
    if (model.copy) {
        scope.listen(copy, "click", () => {
            const value = model.entries().map(entry => {
                const message = sanitizeDiagnosticText(entry.diagnosticMessage ?? entry.message);
                return `[${entry.timestamp.toLocaleTimeString()}] ${labels[entry.type]} ${message}`;
            }).join("\n");
            void model.copy?.(value);
        });
        controls.append(copy);
    }
    if (model.copyIssueReport) {
        const copyReport = button("", "复制诊断报告");
        scope.listen(copyReport, "click", () => { void model.copyIssueReport?.(); });
        controls.append(copyReport);
    }
    controls.append(maximize, clear);
    header.append(title, controls);
    const filterBar = document.createElement("div");
    filterBar.className = "console-logger-filters";
    const filterGroup = document.createElement("div");
    filterGroup.className = "console-logger-filter-group";
    for (const key of Object.keys(labels)) {
        const level = /** @type {LogLevel} */ (key);
        const filter = button("console-logger-filter", labels[level]);
        filter.dataset.type = level;
        filter.addEventListener("click", () => model.changeFilter(level));
        filterGroup.append(filter);
    }
    const bottom = button("console-logger-scroll-to-bottom", "到底部");
    const search = document.createElement("input");
    search.type = "search"; search.className = "jhs-field"; search.placeholder = "搜索日志";
    search.setAttribute("aria-label", "搜索日志");
    filterBar.append(filterGroup, search, bottom);
    const content = document.createElement("div");
    content.className = "console-logger-content jhs-scrollbar";
    panel.append(header, filterBar, content);
    container.append(toggle, panel);
    document.body.append(container);
    /** @type {ReturnType<typeof setTimeout> | undefined} */ let updateTimer;
    scope.addCleanup(() => { clearTimeout(updateTimer); document.body.removeAttribute("data-jhs-debug-visible"); container.remove(); });
    let userScrolledUp = false, dialogOpen = false;
    const scrollToBottom = () => { content.scrollTop = content.scrollHeight; userScrolledUp = false; };
    const visible = () => dialogOpen || container.style.display !== "none" && !panel.classList.contains("collapsed");
    const matches = (/** @type {LogEntry} */ entry) => filters[model.filter()].includes(entry.type) && entry.message.toLowerCase().includes(search.value.trim().toLowerCase());
    const update = (delay = 0) => {
        clearTimeout(updateTimer);
        updateTimer = undefined;
        const currentFilter = model.filter();
        for (const filter of filterGroup.querySelectorAll("button")) {
            const selected = filter.dataset.type === currentFilter;
            filter.classList.toggle("active", selected);
            filter.setAttribute("aria-pressed", String(selected));
        }
        if (!visible()) return;
        updateTimer = setTimeout(() => {
            updateTimer = undefined;
            if (scope.disposed || !visible()) return;
            content.replaceChildren(...model.entries().filter(matches).map(renderEntry));
            scrollToBottom();
        }, delay);
    };
    /** @param {boolean} expanded */
    const setExpanded = expanded => {
        panel.classList.toggle("collapsed", !expanded);
        toggle.classList.toggle("collapsed", !expanded);
        toggle.setAttribute("aria-expanded", String(expanded));
    };
    /** @param {boolean} expanded */
    const setMaximized = expanded => {
        panel.classList.toggle("maximized", expanded);
        maximize.classList.toggle("active", expanded);
        maximize.innerHTML = getIcon(expanded ? "minimize-2" : "maximize-2");
        maximize.setAttribute("aria-label", expanded ? "还原日志窗口" : "放大日志窗口");
        maximize.setAttribute("aria-pressed", String(expanded));
    };
    const toggleExpand = () => {
        const expand = panel.classList.contains("collapsed");
        setExpanded(expand);
        localStorage.setItem(expandKey, expand ? "yes" : "no");
        if (expand) update();
    };
    const toggleMaximize = () => {
        const expand = !panel.classList.contains("maximized");
        setMaximized(expand);
        localStorage.setItem(maximizeKey, expand ? "maximized" : "minimized");
        if (!panel.classList.contains("collapsed")) scrollToBottom();
    };
    const initialExpand = localStorage.getItem(expandKey);
    setExpanded(Boolean(initialExpand && initialExpand !== "no"));
    setMaximized(localStorage.getItem(maximizeKey) === "maximized");
    update();
    scope.listen(search, "input", () => update(120));
    toggle.addEventListener("click", toggleExpand);
    maximize.addEventListener("click", toggleMaximize);
    bottom.addEventListener("click", scrollToBottom);
    content.addEventListener("scroll", () => {
        userScrolledUp = content.scrollHeight - content.clientHeight > content.scrollTop + 5;
    });
    content.addEventListener("wheel", event => {
        const atTop = content.scrollTop === 0;
        const atBottom = content.scrollHeight - content.clientHeight <= content.scrollTop + 1;
        if (atTop && event.deltaY < 0 || atBottom && event.deltaY > 0) {
            event.preventDefault();
            event.stopPropagation();
        }
    }, { passive: false });

    return {
        container, toggle, maximize, content, update, toggleExpand, toggleMaximize,
        show() { container.style.display = ""; document.body.setAttribute("data-jhs-debug-visible", "true"); update(); },
        hide() { container.style.display = "none"; document.body.removeAttribute("data-jhs-debug-visible"); },
        setRaised(/** @type {boolean} */ raised) { container.style.zIndex = String(raised ? JHS_Z_INDEX.debug : JHS_Z_INDEX.debugLow); },
        append(/** @type {LogEntry} */ entry, /** @type {LogEntry | undefined} */ evicted) {
            if (!visible() || updateTimer !== undefined) return;
            if (evicted && matches(evicted)) content.firstElementChild?.remove();
            if (!matches(entry)) return;
            content.append(renderEntry(entry));
            if (!userScrolledUp) scrollToBottom();
        },
        /** @param {Pick<import("../contracts/ports.js").DialogPort, "open" | "close">} layer @param {DialogUi} dialog */
        openDialog(layer, dialog) {
            if (dialogOpen || scope.disposed) return;
            closeOwnedPopover(document);
            dialogOpen = true;
            const expanded = !panel.classList.contains("collapsed"), maximized = panel.classList.contains("maximized");
            panel.classList.remove("collapsed", "maximized");
            let ended = false;
            /** @type {number | undefined} */
            let index;
            const restore = () => {
                if (ended) return;
                ended = true;
                dialogOpen = false;
                if (index != null) dialog.releaseEscClose?.(index);
                container.append(panel);
                setExpanded(expanded);
                setMaximized(maximized);
                release();
                if (!scope.disposed) update();
            };
            const release = scope.addCleanup(() => {
                if (ended) return;
                try { if (index != null) layer.close(index); }
                finally { restore(); }
            });
            try {
                index = layer.open(prepareDialogOptions({
                    type: 1, scrollbar: false, ui: { size: "md", body: "scroll" },
                    title: "JHS 运行日志", content: '<div class="jhs-ui jhs-logger-dialog"></div>', area: dialog.getDialogArea("md"), anim: -1,
                    success(/** @type {HTMLElement | {0: HTMLElement}} */ element, /** @type {number} */ id) {
                        if (ended) return;
                        index = id;
                        dialog.setupEscClose?.(id);
                        const root = element instanceof HTMLElement ? element : element[0];
                        root.querySelector(".jhs-logger-dialog")?.append(panel);
                        update();
                    },
                    end: restore,
                }, dialog));
            } catch (error) {
                restore();
                throw error;
            }
        },
    };
}
