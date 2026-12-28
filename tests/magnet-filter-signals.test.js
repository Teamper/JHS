// @vitest-environment jsdom
import jquery from "jquery";
import { describe, expect, it } from "vitest";
import { MagnetFilterController } from "../src/features/detail/magnet-filter-controller.js";
import { calcMagnetScore, getMagnetQualitySignals } from "../src/core/magnet-quality.js";
import { MagnetResultsView } from "../src/ui/detail/magnet-results.js";
import { LifecycleScope } from "../src/core/lifecycle-scope.js";

describe("magnet quality signal alignment (#5)", () => {
    it("highlights 2160p and scores host subtitle tags through getMagnetQualitySignals", () => {
        document.body.innerHTML = `
            <button id="enable-magnets-filter"><span id="magnets-span"></span></button>
            <table id="magnet-table">
                <tr id="row-2160"><td class="name"><a class="title">ABC-001 2160p</a></td></tr>
                <tr id="row-subtag"><td class="name"><a class="title">ABC-002 standard</a><a class="tag">字幕</a></td></tr>
                <tr id="row-plain"><td class="name"><a class="title">ABC-003 plain</a></td></tr>
            </table>
        `;
        const rows = [...document.querySelectorAll("#magnet-table tr")];
        const boundary = {
            rows: () => rows,
            getTitleTarget: (row) => row.querySelector("a.title"),
            hasSubtitleTag: (row) => row.id === "row-subtag",
        };
        const scope = new LifecycleScope("magnet-filter-signal-test");
        const controller = new MagnetFilterController({
            document,
            hostAdapter: { site: "javbus", getDetailResourceBoundary: () => boundary },
            settings: { snapshot: () => ({ enableMagnetsFilter: "yes" }), addEventListener() {}, removeEventListener() {} },
            events: { on: () => () => {} },
            scope,
        });
        controller.doFilterMagnet();

        expect(rows[0].classList.contains("high-quality")).toBe(true);
        expect(rows[0].querySelector("a.title").style.getPropertyValue("color")).toBe("var(--jhs-danger-text)");
        expect(rows[1].classList.contains("high-quality")).toBe(true);
        expect(rows[2].classList.contains("jhs-magnet-filter-hidden")).toBe(true);

        const subSignals = getMagnetQualitySignals("ABC-002 standard", true);
        const expectedSubScore = calcMagnetScore({ title: "ABC-002 standard", seeders: 0, resolution: subSignals.resolution, hasSubtitle: subSignals.subtitle });
        expect(rows[1].querySelector(".jhs-magnet-score").textContent).toContain(String(expectedSubScore.total));
        scope.dispose();
    });

    it("aligns MagnetResultsView scoring with getMagnetQualitySignals subtitle tags and resolution", () => {
        const panel = jquery("<div></div>").appendTo(document.body);
        const view = new MagnetResultsView(panel, jquery, { sort: "quality", filters: [] });
        view.update([
            { infoHash: "a".repeat(40), magnet: "magnet:?xt=urn:btih:" + "a".repeat(40), title: "ABC-001", hasSubtitleTag: true, resolution: "2160p", seeders: 5, date: "2026-01-01" },
            { infoHash: "b".repeat(40), magnet: "magnet:?xt=urn:btih:" + "b".repeat(40), title: "ABC-002", seeders: 5, date: "2026-01-01" },
        ]);

        expect(view.records[0]._score.subtitle).toBe(20);
        expect(view.records[0]._score.resolution).toBe(25);
        expect(view.records[1]._score.subtitle).toBe(0);
        panel.remove();
    });
});
