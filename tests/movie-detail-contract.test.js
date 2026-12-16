import { expect, it } from "vitest";
import { defineMovieDetail } from "../src/contracts/models.js";

it("preserves partial source data without inventing missing metadata", () => {
    const partial = { carNum: "ABC-123", coverUrl: null, stills: [{ url: "https://example.org/1.jpg", thumbnail: null }] };
    expect(defineMovieDetail(partial)).toStrictEqual(partial);
    const detail = { ...partial, releaseDate: "2026-12-01", durationMinutes: 90, actors: ["A"], rating: { value: 4, scale: 5, source: "fixture" } };
    expect(defineMovieDetail(detail)).toEqual(detail);
    expect(Object.isFrozen(defineMovieDetail(detail))).toBe(true);
});

it.each([
    { carNum: "" }, { releaseDate: "01/12/2026" }, { durationMinutes: -1 },
    { rating: { value: 6, scale: 5, source: "fixture" } }, { rating: { value: 4, scale: 5 } },
])("rejects ambiguous movie metadata %j", fields => {
    expect(() => defineMovieDetail({ carNum: "ABC-123", ...fields })).toThrow(TypeError);
});
