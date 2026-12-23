import { expect, it } from "vitest";
import { has115DiscMarker, is115VideoFileName, matches115FileName, preview115Rename } from "../src/core/one-one-five-file-identity.js";

it.each(["300MIUM-1234", "T28-123", "1PONDO-010123-001", "SSIS-001"])("preserves discs after the complete %s identity", code => {
    for (const marker of ["CD1", "CD-1", "CD_1", "CD 1", "DISC2", "PART_2", "02"]) {
        const name = "hhd800.com@" + code + "-" + marker + ".vob";
        expect(matches115FileName(name, code)).toBe(true);
        expect(has115DiscMarker(name, code)).toBe(true);
        const next = preview115Rename(name, code);
        expect(next).toBe(code + "-" + marker.replace(/[ _]/g, "-") + ".vob");
        expect(matches115FileName(next, code)).toBe(true);
    }
});

it("accepts only known hosts and complete encoding tokens", () => {
    for (const tag of ["H264", "X265", "HDR10", "HDR10+", "HD720", "HD1080", "FHD1080", "FHD-30", "FHD-60", "AV1", "[S1]"]) {
        expect(matches115FileName("kcf9.net@SSIS-001-" + tag + ".mp4", "SSIS-001")).toBe(true);
    }
    for (const prefix of ["ABC123.com@", "HD123-", "S1-123-", "AV11-", "FHD-90-"]) {
        expect(matches115FileName(prefix + "SSIS-001.mp4", "SSIS-001")).toBe(false);
    }
    expect(preview115Rename("video.restored.mp4", "ABC-123")).toBe("ABC-123.mp4");
    expect(has115DiscMarker("ABC-123-CD1.mkv")).toBe(true);
});

it("recognizes video extensions only at the end", () => {
    for (const ext of "mp4 mkv avi mov flv wmv ts m2ts webm m4v mpg mpeg rmvb vob".split(" ")) {
        expect(is115VideoFileName("x." + ext.toUpperCase())).toBe(true);
        expect(is115VideoFileName("x." + ext + ".jpg")).toBe(false);
    }
});
