import { ImageHoverPreview } from "../src/core/image-hover-preview.js";
import { JHS_Z_INDEX } from "../src/core/theme.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";

class FakeClassList {
    constructor() { this.values = new Set(); }
    add(...values) { values.forEach((value) => this.values.add(value)); }
    remove(...values) { values.forEach((value) => this.values.delete(value)); }
    contains(value) { return this.values.has(value); }
}

class FakeStyle {
    setProperty(name, value) { this[name] = value; }
}

class FakeElement {
    constructor(tagName = "div") {
        this.tagName = tagName;
        this.children = [];
        this.parentNode = null;
        this.attributes = new Map();
        this.classList = new FakeClassList();
        this.style = new FakeStyle();
        this.selectors = new Set();
        this.id = "";
        this.src = "";
    }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    replaceChildren(...children) { this.children.forEach((child) => child.parentNode = null); this.children = []; children.forEach((child) => this.appendChild(child)); }
    remove() { this.parentNode && (this.parentNode.children = this.parentNode.children.filter((child) => child !== this)); this.parentNode = null; }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) || null; }
    hasAttribute(name) { return this.attributes.has(name); }
    closest(selector) { return this.selectors.has(selector) ? this : this.parentNode?.closest?.(selector) || null; }
    contains(node) { return node === this || this.children.some((child) => child.contains(node)); }
    get offsetWidth() { return Number.parseInt(this.style.width, 10) || 120; }
    get offsetHeight() { return Number.parseInt(this.style.height, 10) || 72; }
}

class FakeDocument {
    constructor(head, body) { this.head = head; this.body = body; this.documentElement = new FakeElement("html"); this.listeners = new Map(); }
    createElement(tagName) { return new FakeElement(tagName); }
    getElementById(id) { return this.head.children.find((child) => child.id === id) || null; }
    addEventListener(type, listener) { const listeners = this.listeners.get(type) || new Set(); listeners.add(listener); this.listeners.set(type, listeners); }
    removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
    emit(type, target, x = 100, y = 100, relatedTarget = null) {
        const event = { type, target, clientX: x, clientY: y, relatedTarget };
        this.listeners.get(type)?.forEach((listener) => listener(event));
    }
}

function loadPreviewClass() {
    const head = new FakeElement("head"), body = new FakeElement("body"), document = new FakeDocument(head, body), images = [], frames = [];
    const createCover = (url) => { const cover = new FakeElement("img"); cover.src = url; cover.selectors.add(".cover"); body.appendChild(cover); return cover; };
    const firstCover = createCover("https://example.test/a.jpg");
    class FakeImage {
        constructor() { this.naturalWidth = 2e3; this.naturalHeight = 1200; images.push(this); }
        set src(value) { this.value = value; }
        get src() { return this.value; }
    }
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", { innerWidth: 800, innerHeight: 600 });
    vi.stubGlobal("Image", FakeImage);
    vi.stubGlobal("Element", FakeElement);
    vi.stubGlobal("HTMLElement", FakeElement);
    vi.stubGlobal("HTMLImageElement", FakeElement);
    vi.stubGlobal("Node", FakeElement);
    vi.stubGlobal("requestAnimationFrame", callback => (frames.push(callback), frames.length));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const flushFrames = () => { while (frames.length) frames.shift()(); };
    return { Preview: ImageHoverPreview, document, firstCover, createCover, head, images, flushFrames };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("ImageHoverPreview lifecycle", () => {
    it("ignores its rendering writes and reacts to a newly mounted overlay", async () => {
        const dom = new JSDOM('<div class="layui-layer"><img class="cover"></div><aside></aside>');
        const { window } = dom, { document } = window;
        for (const name of ["Element", "HTMLElement", "MutationObserver"]) vi.stubGlobal(name, window[name]);
        vi.stubGlobal("window", window);
        vi.stubGlobal("document", document);
        const owner = document.querySelector(".layui-layer"), image = owner.querySelector("img");
        image.getClientRects = () => [image.getBoundingClientRect()];
        const preview = new ImageHoverPreview({ owner, selector: ".cover", zIndexStrategy: "owner" });
        preview.currentTarget = image;
        const check = vi.spyOn(preview, "isOwnerUncovered");
        preview.watchOwnerOverlays();
        preview.preview.style.left = "2px";
        preview.preview.append(document.createElement("span"));
        document.querySelector("aside").style.color = "red";
        await Promise.resolve();
        expect(check).not.toHaveBeenCalled();
        const loading = document.createElement("div");
        loading.className = "loading-container";
        loading.getClientRects = () => [loading.getBoundingClientRect()];
        document.body.append(loading);
        await Promise.resolve();
        expect(check).toHaveBeenCalledOnce();
        expect(preview.currentTarget).toBeNull();
        preview.destroy();
        dom.window.close();
    });
    it("uses one delegated listener set and supports dynamically rendered targets", () => {
        const { Preview, document, firstCover, createCover, images } = loadPreviewClass(), preview = new Preview({ selector: ".cover" });
        expect(document.listeners.get("mouseover")?.size).toBe(1);
        // 默认层级必须取 hoverPreview 档：低于 modal/layer，弹窗打开后预览不得盖住详情
        expect(preview.config.zIndex).toBe(JHS_Z_INDEX.hoverPreview);
        expect(preview.preview.style.zIndex).toBe(String(JHS_Z_INDEX.hoverPreview));
        document.emit("mouseover", firstCover);
        expect(images).toHaveLength(1);
        const secondCover = createCover("https://example.test/b.jpg");
        document.emit("mouseover", secondCover);
        expect(images).toHaveLength(2);
        preview.bindEvents();
        expect(document.listeners.get("mouseover")?.size).toBe(1);
        preview.destroy();
        expect(document.listeners.get("mouseover")?.size).toBe(0);
    });

    it.each([500, 999999994, 1000000050])("derives the preview layer from its owning dialog at z-index %i", (ownerZ) => {
        const { Preview, document, firstCover } = loadPreviewClass(), owner = new FakeElement("div");
        owner.style.zIndex = String(ownerZ);
        document.body.appendChild(owner);
        const preview = new Preview({ selector: ".cover", owner, zIndexStrategy: "owner" });
        expect(preview.preview.style.zIndex).toBe(String(ownerZ + 1));
        preview.destroy();
        expect(document.body.children.includes(preview.preview)).toBe(false);
        void firstCover;
    });

    it("delays hiding and cancels it on a quick re-entry", () => {
        vi.useFakeTimers();
        const { Preview, document, firstCover, images } = loadPreviewClass(), preview = new Preview({ selector: ".cover", hideDelay: 100 });
        document.emit("mouseover", firstCover), images[0].onload();
        document.emit("mouseout", firstCover);
        vi.advanceTimersByTime(99);
        expect(preview.preview.classList.contains("active")).toBe(true);
        document.emit("mouseover", firstCover);
        vi.advanceTimersByTime(1);
        expect(preview.preview.classList.contains("active")).toBe(true);
        expect(images).toHaveLength(1);
        document.emit("mouseout", firstCover), vi.advanceTimersByTime(100);
        expect(preview.preview.classList.contains("active")).toBe(false);
        preview.destroy();
    });

    it("positions pending and failed loads without showing the previous image, and reuses cached URLs", () => {
        const { Preview, document, firstCover, createCover, images } = loadPreviewClass(), preview = new Preview({ selector: ".cover" });
        document.emit("mouseover", firstCover), images[0].onload();
        expect(preview.preview.children[0].src).toBe("https://example.test/a.jpg");
        const secondCover = createCover("https://example.test/b.jpg");
        document.emit("mouseover", secondCover);
        expect(preview.preview.children).toHaveLength(0);
        expect(preview.preview.classList.contains("loading")).toBe(true);
        expect(Number.parseInt(preview.preview.style.left, 10)).toBeGreaterThan(0);
        images[1].onerror();
        expect(preview.preview.children[0].textContent).toBe("图片加载失败");
        expect(Number.parseInt(preview.preview.style.top, 10)).toBeGreaterThan(0);
        document.emit("mouseover", firstCover);
        expect(images).toHaveLength(2);
        expect(preview.preview.children[0].src).toBe("https://example.test/a.jpg");
        preview.destroy();
    });

    it("ignores pending loads after destroy and keeps viewport placement stable", () => {
        const { Preview, document, firstCover, images, flushFrames } = loadPreviewClass(), preview = new Preview({ selector: ".cover", maxWidth: 1e3, maxHeight: 1e3 });
        document.emit("mouseover", firstCover, 790, 590);
        const pendingLoad = images[0].onload;
        images[0].onload(), flushFrames();
        expect(preview.placement).toEqual({ horizontal: "left", vertical: "top" });
        expect(Number.parseInt(preview.preview.style.width, 10)).toBeLessThanOrEqual(744);
        preview.destroy();
        expect(() => pendingLoad()).not.toThrow();
        expect(preview.preview).toBeNull();
    });

    it("skips selector matching for idle mouse movement", () => {
        const { Preview, document, firstCover } = loadPreviewClass(), preview = new Preview({ selector: ".cover" }), closest = vi.spyOn(firstCover, "closest");
        document.emit("mousemove", firstCover, 20, 20);
        expect(closest).not.toHaveBeenCalled();
        preview.destroy();
    });

    it.each(["scroll", "wheel"])("restores the hovered cover on the first pointer move after %s", (eventType) => {
        const { Preview, document, firstCover, createCover, images } = loadPreviewClass(), preview = new Preview({ selector: ".cover" });
        const secondCover = createCover("https://example.test/b.jpg");
        document.emit("mouseover", firstCover), images[0].onload();
        document.emit(eventType, firstCover);
        expect(preview.preview.classList.contains("active")).toBe(false);
        // Boundary events caused by scrolling must stay suppressed until actual movement.
        document.emit("mouseover", secondCover);
        expect(images).toHaveLength(1);
        document.emit("mousemove", secondCover, 240, 380);
        expect(images).toHaveLength(2);
        images[1].onload();
        expect(preview.preview.classList.contains("active")).toBe(true);
        expect(preview.preview.children[0].src).toBe("https://example.test/b.jpg");
        preview.destroy();
    });

    it("restores a cached preview when the pointer moves within the same cover after scrolling", () => {
        const { Preview, document, firstCover, images } = loadPreviewClass(), preview = new Preview({ selector: ".cover" });
        document.emit("mouseover", firstCover), images[0].onload();
        document.emit("scroll", firstCover);
        document.emit("mousemove", firstCover, 120, 120);
        expect(preview.preview.classList.contains("active")).toBe(true);
        expect(preview.preview.children[0].src).toBe("https://example.test/a.jpg");
        expect(images).toHaveLength(1);
        preview.destroy();
    });

    it("keeps only the most recent loaded image metadata", () => {
        const { Preview, document, firstCover, createCover, images } = loadPreviewClass(), preview = new Preview({ selector: ".cover", loadedUrlLimit: 2 }), second = createCover("https://example.test/b.jpg"), third = createCover("https://example.test/c.jpg");
        document.emit("mouseover", firstCover), images[0].onload(), document.emit("mouseover", second), images[1].onload(), document.emit("mouseover", third), images[2].onload();
        expect([ ...preview.loadedUrls.keys() ]).toEqual([ "https://example.test/b.jpg", "https://example.test/c.jpg" ]);
        preview.destroy();
    });
});
