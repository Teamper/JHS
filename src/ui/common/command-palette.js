// @ts-check

import { getIcon } from "../../core/icons.js";

/** @typedef {{ id: string, label: string, group: string, keywords?: string[], hint?: string, available?: () => boolean, run: () => unknown }} CommandPaletteItem */

const EDITABLE_SELECTOR = 'input,textarea,select,[contenteditable]:not([contenteditable="false"])';
const BLOCKING_OVERLAY_SELECTOR = '.layui-layer,dialog[open],[role="dialog"],[aria-modal="true"],.viewer-container,.fancybox-container.fancybox-is-open,.loading-container,.jhs-quick-setting-sheet';

/** @param {Element} element */
function isElementVisible(element) {
    if (!element.isConnected || element.closest('[hidden],[inert],[aria-hidden="true"],.layer-anim-close,.viewer-hide')) return false;
    const view = element.ownerDocument.defaultView;
    for (let current = /** @type {Element | null} */ (element); current; current = current.parentElement) {
        const style = view?.getComputedStyle(current);
        if (style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse") return false;
    }
    return true;
}

/** @param {KeyboardEvent} event @param {Document} doc */
function isEditableFocused(event, doc) {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];
    const nodes = [...path, doc.activeElement];
    return nodes.some((node) => {
        if (!node || typeof node !== "object" || !("nodeType" in node) || node.nodeType !== 1) return false;
        const element = /** @type {HTMLElement} */ (node);
        return Boolean(element.isContentEditable) || Boolean(element.closest(EDITABLE_SELECTOR));
    });
}

/** Native `<dialog>` Top-Layer command palette with bilingual filtering and keyboard navigation. */
export class CommandPalette {
    /**
     * @param {{
     *   document?: Document,
     *   scope: import("../../core/lifecycle-scope.js").LifecycleScope,
     *   getCommands: () => CommandPaletteItem[],
     *   onError?: (error: unknown) => void,
     * }} options
     */
    constructor({ document = globalThis.document, scope, getCommands, onError }) {
        this.document = document;
        this.scope = scope;
        this.getCommands = getCommands;
        this.onError = onError;
        /** @type {HTMLDialogElement | null} */ this.dialog = null;
        /** @type {HTMLInputElement | null} */ this.input = null;
        /** @type {HTMLElement | null} */ this.list = null;
        /** @type {HTMLElement | null} */ this.previousFocus = null;
        /** @type {CommandPaletteItem[]} */ this.filtered = [];
        this.activeIndex = -1;
        this.shortcutBound = false;
    }

    bindShortcut() {
        if (this.shortcutBound || this.scope.disposed) return;
        this.shortcutBound = true;
        this.scope.listen(this.document, "keydown", (/** @type {Event} */ rawEvent) => {
            const event = /** @type {KeyboardEvent} */ (rawEvent);
            if (this.scope.disposed || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
            const key = event.key?.toLowerCase();
            if (key !== "k" && event.code !== "KeyK") return;
            if (this.isOpen()) {
                event.preventDefault();
                event.stopPropagation();
                this.close(true);
                return;
            }
            if (isEditableFocused(event, this.document) || this.hasOpenOverlay()) return;
            event.preventDefault();
            event.stopPropagation();
            this.open();
        });
        this.scope.addCleanup(() => this.dispose());
    }

    hasOpenOverlay() {
        return [...this.document.querySelectorAll(BLOCKING_OVERLAY_SELECTOR)].some((element) => {
            if (element === this.dialog || this.dialog?.contains(element)) return false;
            return isElementVisible(element);
        });
    }

    isOpen() {
        return Boolean(this.dialog && this.dialog.isConnected && (this.dialog.open || this.dialog.hasAttribute("open")));
    }

    ensureDom() {
        if (this.dialog && this.dialog.isConnected) return;
        this.dialog?.remove();
        const doc = this.document;
        const dialog = /** @type {HTMLDialogElement} */ (doc.createElement("dialog"));
        dialog.className = "jhs-command-palette jhs-ui";
        dialog.setAttribute("aria-label", "快捷命令面板");

        const header = doc.createElement("div");
        header.className = "jhs-command-palette__header";
        header.insertAdjacentHTML("beforeend", getIcon("search"));

        const input = doc.createElement("input");
        input.type = "search";
        input.className = "jhs-command-palette__input";
        input.placeholder = "输入命令或关键词（支持中英文）…";
        input.setAttribute("aria-label", "搜索命令");
        input.autocomplete = "off";
        input.spellcheck = false;
        input.setAttribute("role", "combobox");
        input.setAttribute("aria-expanded", "true");
        input.setAttribute("aria-autocomplete", "list");
        input.setAttribute("aria-controls", "jhs-command-palette-list");

        const escBadge = doc.createElement("kbd");
        escBadge.className = "jhs-kbd";
        escBadge.textContent = "Esc";
        header.append(input, escBadge);

        const list = doc.createElement("div");
        list.id = "jhs-command-palette-list";
        list.className = "jhs-command-palette__list jhs-scrollbar";
        list.setAttribute("role", "listbox");
        list.setAttribute("aria-label", "可用命令");

        const footer = doc.createElement("div");
        footer.className = "jhs-command-palette__footer";
        const navHint = doc.createElement("span");
        navHint.textContent = "↑↓ 选择 · Enter 执行 · Esc 关闭";
        const shortcutHint = doc.createElement("span");
        shortcutHint.textContent = "Ctrl / Cmd + K";
        footer.append(navHint, shortcutHint);

        dialog.append(header, list, footer);
        (doc.body || doc.documentElement).append(dialog);

        this.scope.listen(input, "input", () => this.renderResults(input.value));
        this.scope.listen(dialog, "cancel", (/** @type {Event} */ event) => {
            event.preventDefault();
            this.close(true);
        });
        this.scope.listen(dialog, "click", (/** @type {Event} */ event) => {
            const target = /** @type {Element | null} */ (event.target);
            if (target === dialog) {
                this.close(true);
                return;
            }
            const button = target?.closest?.("[data-command-index]");
            if (!button || !list.contains(button)) return;
            const index = Number(button.getAttribute("data-command-index"));
            const item = this.filtered[index];
            if (item) this.executeItem(item);
        });
        this.scope.listen(dialog, "keydown", (/** @type {Event} */ rawEvent) => {
            const event = /** @type {KeyboardEvent} */ (rawEvent);
            if (event.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                this.close(true);
                return;
            }
            if (!this.filtered.length) return;
            if (event.key === "ArrowDown") {
                event.preventDefault();
                this.setActiveIndex((this.activeIndex + 1) % this.filtered.length);
            } else if (event.key === "ArrowUp") {
                event.preventDefault();
                this.setActiveIndex((this.activeIndex - 1 + this.filtered.length) % this.filtered.length);
            } else if (event.key === "Enter") {
                if (this.activeIndex < 0 || !this.filtered[this.activeIndex]) return;
                event.preventDefault();
                this.executeItem(this.filtered[this.activeIndex]);
            }
        });

        this.dialog = dialog;
        this.input = input;
        this.list = list;
    }

    open() {
        if (this.scope.disposed) return;
        if (this.isOpen()) {
            this.input?.focus({ preventScroll: true });
            return;
        }
        this.previousFocus = /** @type {HTMLElement | null} */ (this.document.activeElement);
        this.ensureDom();
        if (!this.dialog || !this.input) return;
        this.input.value = "";
        this.renderResults("");
        if (typeof this.dialog.showModal === "function") {
            try {
                this.dialog.showModal();
                this.dialog.classList.remove("jhs-command-palette--fallback");
            } catch {
                this.dialog.setAttribute("open", "");
                this.dialog.classList.add("jhs-command-palette--fallback");
            }
        } else {
            this.dialog.setAttribute("open", "");
            this.dialog.classList.add("jhs-command-palette--fallback");
        }
        this.input.focus({ preventScroll: true });
    }

    /** @param {boolean} [restoreFocus] */
    close(restoreFocus = true) {
        if (!this.dialog) return;
        const wasOpen = this.isOpen();
        if (typeof this.dialog.close === "function" && this.dialog.open) {
            try { this.dialog.close(); }
            catch { this.dialog.removeAttribute("open"); }
        } else {
            this.dialog.removeAttribute("open");
        }
        this.dialog.classList.remove("jhs-command-palette--fallback");
        if (wasOpen && restoreFocus && this.previousFocus?.isConnected && typeof this.previousFocus.focus === "function") {
            this.previousFocus.focus({ preventScroll: true });
        }
        this.previousFocus = null;
    }

    /** @param {string} query */
    filterCommands(query) {
        const available = this.getCommands().filter((item) => item.available?.() !== false);
        const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
        if (!tokens.length) return available;
        return available.filter((item) => {
            const haystack = [item.label, item.group, item.hint || "", ...(item.keywords || [])].join(" ").toLowerCase();
            return tokens.every((token) => haystack.includes(token));
        });
    }

    /** @param {string} query */
    renderResults(query) {
        if (!this.list || !this.input) return;
        const list = this.list;
        list.replaceChildren();
        this.filtered = this.filterCommands(query);
        if (!this.filtered.length) {
            this.activeIndex = -1;
            this.input.removeAttribute("aria-activedescendant");
            const empty = this.document.createElement("div");
            empty.className = "jhs-command-palette__empty";
            empty.setAttribute("role", "status");
            empty.textContent = "没有找到匹配的命令";
            list.append(empty);
            return;
        }
        /** @type {Map<string, Array<{item: CommandPaletteItem, index: number}>>} */
        const groups = new Map();
        this.filtered.forEach((item, index) => {
            const group = item.group || "常用";
            let bucket = groups.get(group);
            if (!bucket) {
                bucket = [];
                groups.set(group, bucket);
            }
            bucket.push({ item, index });
        });
        for (const [groupName, entries] of groups) {
            const section = this.document.createElement("section");
            section.className = "jhs-command-palette__group";
            const heading = this.document.createElement("div");
            heading.className = "jhs-command-palette__group-title";
            heading.textContent = groupName;
            section.append(heading);
            for (const { item, index } of entries) {
                const button = this.document.createElement("button");
                button.type = "button";
                button.id = `jhs-cp-item-${index}`;
                button.className = "jhs-command-palette__item";
                button.setAttribute("role", "option");
                button.setAttribute("aria-selected", "false");
                button.setAttribute("data-command-index", String(index));
                button.tabIndex = -1;
                const label = this.document.createElement("span");
                label.textContent = item.label;
                button.append(label);
                if (item.hint) {
                    const hint = this.document.createElement("span");
                    hint.className = "jhs-command-palette__item-hint";
                    hint.textContent = item.hint;
                    button.append(hint);
                }
                section.append(button);
            }
            list.append(section);
        }
        this.setActiveIndex(0);
    }

    /** @param {number} index */
    setActiveIndex(index) {
        if (!this.list || !this.input) return;
        const buttons = [...this.list.querySelectorAll("[data-command-index]")];
        if (!buttons.length || index < 0 || index >= buttons.length) {
            this.activeIndex = -1;
            this.input.removeAttribute("aria-activedescendant");
            return;
        }
        this.activeIndex = index;
        buttons.forEach((button, current) => {
            const active = current === index;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-selected", String(active));
        });
        const target = /** @type {HTMLElement} */ (buttons[index]);
        this.input.setAttribute("aria-activedescendant", target.id);
        target.scrollIntoView?.({ block: "nearest" });
    }

    /** @param {CommandPaletteItem} item */
    executeItem(item) {
        this.close(false);
        void Promise.resolve().then(() => item.run()).catch((error) => {
            this.onError?.(error);
        });
    }

    dispose() {
        this.close(false);
        this.dialog?.remove();
        this.dialog = null;
        this.input = null;
        this.list = null;
        this.filtered = [];
        this.activeIndex = -1;
    }
}
