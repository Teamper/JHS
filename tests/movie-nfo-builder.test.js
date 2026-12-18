import { expect, it, vi } from "vitest";
import { assessVideoMatchCandidates, buildMovieNfoXml, normalizeMovieMetadata, planMovieNfoTarget } from "../src/core/movie-nfo-builder.js";
import { MovieMetadataService } from "../src/services/movie-metadata-service.js";

const carNum = "ABC-123";
const video = { name: "ABC-123-C.mp4", fileId: "1", folderId: "20" };
const page = { carNum, title: "片名", actors: [{ name: "A" }], duration: 90, score: 8, providerId: "javdb" };

it("normalizes public fields to immutable metadata and excludes private data", () => {
    const metadata = normalizeMovieMetadata({ ...page, notes: "secret", watched: true, accountId: "secret",
        posterUrl: "https://a.test/p?sig=secret", coverUrl: "https://a.test/c", summary: "剧情", maker: "厂商" });
    expect(metadata).toEqual(normalizeMovieMetadata({ carNum, title: "片名", actors: ["A"], durationMinutes: 90,
        rating: { value: 4, scale: 5 }, studio: "厂商", plot: "剧情", coverUrl: "https://a.test/c" }));
    expect(Object.isFrozen(metadata) && Object.isFrozen(metadata.actors)).toBe(true);
    expect(JSON.stringify(metadata)).not.toContain("secret");
});

it("escapes XML, removes forbidden characters and checks encoded byte size", () => {
    const xml = buildMovieNfoXml({ ...page, title: "&<>\"'\x00\x7f😀", series: "S&", genres: ["G"], tags: ["T"],
        date: "2025-01-02", summary: "剧情 https://img.test/a?sig=secret", notes: "secret" });
    for (const part of ["&amp;&lt;&gt;&quot;&apos;😀", "<year>2025</year>", "<runtime>90</runtime>", "<rating>8</rating>",
        "<set><name>S&amp;</name></set>", "<actor><name>A</name></actor>", "<genre>G</genre>", "<tag>T</tag>",
        '<uniqueid type="jhs" default="true">ABC-123</uniqueid>']) expect(xml).toContain(part);
    expect(xml).not.toMatch(/secret|\x00|\x7f/);
    expect(buildMovieNfoXml({ carNum, score: 11, date: "2025-02-30" })).not.toMatch(/<rating>|<year>/);
    expect(() => buildMovieNfoXml({ carNum, title: "片".repeat(700000) })).toThrow(/2 MiB/);
});

it("preserves video stems and flags single discs and multiple directories", () => {
    expect(planMovieNfoTarget(video)).toEqual({ filename: "ABC-123-C.nfo", folderId: "20" });
    const disc = { ...video, name: "ABC-123-CD1.mkv" };
    expect(planMovieNfoTarget(disc).filename).toBe("ABC-123-CD1.nfo");
    expect(assessVideoMatchCandidates([disc]).ambiguous).toBe(true);
    expect(assessVideoMatchCandidates([video, { ...disc, folderId: "21" }]).reason).toMatch(/目录/);
    for (const name of ["a/b.mp4", "a\\b.mp4", "a..b.mp4", "a\x00.mp4", "a.srt", "a".repeat(201) + ".mp4"]) {
        expect(() => planMovieNfoTarget({ ...video, name })).toThrow();
    }
    for (const key of ["folderId", "fileId"]) expect(() => planMovieNfoTarget({ ...video, [key]: "" })).toThrow();
});

it("fills gaps only, isolates cross-provider references and rejects mismatched identities", async () => {
    const detail = vi.fn(async () => ({ carNum, title: "other", studio: "S", date: "2024-01-01", providerId: "javbus" }));
    const service = new MovieMetadataService({ movie: { detail } });
    const input = { carNum, pageMetadata: page, preferredSource: "javbus", detailUrl: "https://javdb.com/v/abc" };
    const result = await service.resolveMetadata(input);
    expect(detail).toHaveBeenCalledWith({ carNum, providerId: "javbus" }, { scope: undefined });
    expect(result).toMatchObject({ title: "片名", studio: "S", sourceIds: ["javdb", "javbus"], missingFields: [] });
    await service.resolveMetadata({ carNum, pageMetadata: result });
    expect(detail).toHaveBeenCalledTimes(1);
    detail.mockResolvedValueOnce({ carNum: "ABC-999" });
    await expect(service.resolveMetadata(input)).rejects.toThrow(/番号不一致/);
});

it("routes a JavDB detail ID exclusively to JavDB and rejects late responses", async () => {
    const detail = vi.fn(async () => ({ carNum, providerId: "javdb" }));
    const scope = { assertActive: vi.fn().mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Error("closed"); }) };
    const service = new MovieMetadataService({ movie: { detail } });
    await expect(service.resolveMetadata({ carNum, detailUrl: "https://javdb.com/v/abc", scope })).rejects.toThrow("closed");
    expect(detail).toHaveBeenCalledWith({ carNum, providerId: "javdb", movieId: "abc" }, { scope });
});
