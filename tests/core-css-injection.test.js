// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { importVendorStyles } from "../src/platform/browser/resource-loader.js";
import { initializeRuntimeConstants } from "../src/core/constants.js";
import { injectCoreCss } from "../src/core/css-injection.js";
import { buildJavDbHostPolishCss } from "../src/core/host-polish-styles.js";

afterEach(() => { initializeRuntimeConstants(new URL("https://javdb.com/")); });

describe("core CSS registration", () => {
    it("scans the head once per vendor batch and restores only missing styles", () => {
        const doc = document.implementation.createHTMLDocument();
        const scan = vi.spyOn(doc.head, "querySelectorAll");
        importVendorStyles(doc);
        expect(scan).toHaveBeenCalledTimes(1);
        const original = [...doc.head.querySelectorAll("link")];
        expect(original).toHaveLength(4);
        original[0].remove();
        importVendorStyles(doc);
        const restored = [...doc.head.querySelectorAll("link")];
        expect(restored).toHaveLength(4);
        expect(restored[0]).toBe(original[1]);
        expect(restored[3].href).toBe(original[0].href);
    });

    it("unwraps attributed style elements without discarding the first typography rule", () => {
        initializeRuntimeConstants(new URL("https://javdb.com/"));
        const register = vi.fn();
        injectCoreCss({ register });
        const ids = register.mock.calls.map(([id]) => id);
        expect(ids).toContain("jhs-host-javdb-polish");
        expect(ids.indexOf("jhs-host-javdb-polish")).toBeGreaterThan(ids.indexOf("jhs-ui-primitives"));
        const css = register.mock.calls.find(([id]) => id === "jhs-ui-primitives")[1];
        expect(css.trimStart()).toMatch(/^:where\(/);
        expect(css).not.toMatch(/<\/?style\b/i);
        expect(css).toContain("font-family: var(--jhs-font)");
    });

    it.each([
        ["list", true, false], ["detail", true, true], ["owned-detail", true, false], ["other", false, false],
    ])("scopes JavDB page and detail surfaces on the %s route", (route, page, detail) => {
        initializeRuntimeConstants(new URL("https://javdb.com/"));
        const register = vi.fn();
        injectCoreCss({ register }, route);
        const css = register.mock.calls.find(([id]) => id === "jhs-host-javdb-polish")[1];
        expect(css.includes("html:root[data-jhs-theme] body")).toBe(page);
        expect(css.includes('[data-jhs-workspace-site="javdb"]')).toBe(detail);
        expect(css).not.toMatch(/nth-child/i);
    });

    it("registers JavDB host polish only on JavDB and avoids fragile nth-child selectors", () => {
        initializeRuntimeConstants(new URL("https://www.javbus.com/"));
        const busRegister = vi.fn();
        injectCoreCss({ register: busRegister });
        expect(busRegister.mock.calls.map(([id]) => id)).not.toContain("jhs-host-javdb-polish");

        const polishCss = buildJavDbHostPolishCss();
        expect(polishCss).not.toMatch(/nth-child/i);
        expect(polishCss).toContain(".main-tabs");
        expect(polishCss).toContain(".buttons.has-addons");
        expect(polishCss).not.toContain(".jhs-select-trigger");
        const list = buildJavDbHostPolishCss("list");
        expect(list).toContain("grid-template-columns: repeat(auto-fit");
        expect(list).not.toContain("#magnets-content");
        for (const route of ["detail", "owned-detail"]) {
            const css = buildJavDbHostPolishCss(route);
            expect(css).toContain(".jhs-select-trigger");
            expect(css).not.toContain("grid-template-columns: repeat(auto-fit");
        }

        initializeRuntimeConstants(new URL("https://javdb.com/"));
    });
});
