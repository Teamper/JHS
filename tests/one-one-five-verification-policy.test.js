import { it, expect } from "vitest";
import { decide115Verification as decide } from "../src/services/one-one-five-verification-policy.js";

const target = { carNum: "EKDV-702", folderId: "22" };
const entry = (fileId, name, size = 200) => ({ fileId, name, size, folderId: "33" });
const directory = entries => ({ kind: "directory", folder: "33", directoryName: "host@EKDV702", entries });
const junk = entry("9", "readme.txt", 12);
const main = entry("1", "new.example@EKDV702.mp4");

it.each(["START-012.mkv", "movie.mp4"])("selects only the exact identity alongside %s in either order", name => {
    const entries = [main, entry("2", name, 900), junk];
    for (const order of [entries, entries.toReversed()]) {
        expect(decide(directory(order), target, 150)).toMatchObject({
            status: "verified", basis: "filename", videos: [main], largest: 200, cleanup: null,
        });
    }
});

it("keeps cleanup authority separate from identity and user selection", () => {
    const evidence = directory([entry("1", "movie.mkv"), junk]);
    expect(decide(evidence, target, 150)).toMatchObject({ basis: "folder", cleanup: { folder: "33", ids: ["9"] } });
    expect(decide(evidence, { ...target, filesSelected: true }, 150)).toMatchObject({ basis: "folder", cleanup: null });
    expect(decide(evidence, { ...target, folderId: "33" }, 150)).toMatchObject({ status: "unverified", retries: 0 });
});

it.each([["-1", "-2", "verified"], ["-CD2", "-CD1", "verified"], ["-1", "-3", "unverified"],
    ["-CD1", "-Part2", "unverified"], ["", "-U", "unverified"]])("checks the whole set %s / %s", (a, b, status) => {
    const evidence = directory([a, b].map((suffix, i) => entry(String(i + 1), "EKDV-702" + suffix + ".mp4")));
    expect(decide(evidence, target, 150).status).toBe(status);
});

it.each([["START-012.mp4", "VIDEO_IDENTITY_MISMATCH"], ["trailer.mp4", "VIDEO_UNKNOWN"],
    ["video.zip", "VIDEO_UNKNOWN"]])("rejects contradictory direct file evidence %s even with matching size", (name, code) => {
    const evidence = { kind: "file", file: entry("1", name), names: new Set(), namesComplete: false };
    expect(decide(evidence, { ...target, ed2kSize: 200 }, 150)).toMatchObject({ status: "unverified", code, retries: 0 });
});

it("distinguishes an index delay from exhausted lookup and conflicting evidence", () => {
    const pending = { kind: "unavailable", code: "PARENT_SELF" };
    expect(decide(pending, target, 150).retries).toBe(4);
    expect(decide({ ...pending, exhausted: true }, target, 150).retries).toBe(0);
    expect(decide(directory([main, main]), target, 150)).toMatchObject({ status: "unverified", retries: 0 });
});

it.each(["CD2.mp4", "EKDV-702-Part2.mp4"])("does not treat an isolated %s as a complete film", name => {
    expect(decide(directory([entry("1", name)]), target, 150)).toMatchObject({ code: "VIDEO_AMBIGUOUS", retries: 0 });
});

it("keeps collision checks in the actual matching child and never deletes across directories", () => {
    const file = { ...entry("7", "video.mp4"), folderId: "44" };
    const sibling = { ...entry("8", "EKDV-702.mp4", 1), folderId: "44", isFolder: true };
    const evidence = { ...directory([junk, file, sibling]), directoryName: "downloads", folders: new Map([["44", "EKDV702"]]) };
    expect(decide(evidence, target, 150)).toMatchObject({ status: "verified", cleanup: null,
        names: new Set(["video.mp4", "ekdv-702.mp4"]), videos: [file] });
    file.folderId = "45";
    expect(decide(evidence, target, 150).status).toBe("unverified");
});
