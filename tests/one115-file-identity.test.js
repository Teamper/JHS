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

it("recognizes complete encoding tokens after domain watermarks", () => {
    for (const tag of ["H264", "X265", "HDR10", "HDR10+", "HD720", "HD1080", "FHD1080", "FHD-30", "FHD-60", "AV1", "[S1]"]) {
        expect(matches115FileName("kcf9.net@SSIS-001-" + tag + ".mp4", "SSIS-001")).toBe(true);
    }
    for (const prefix of ["ABC123.com@", "ABC123@", "HD123-", "S1-123-", "AV11-", "FHD-90-"]) {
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

it("distinguishes numbered watermarks from conflicting movie codes", () => {
    expect(matches115FileName("avav77.xyz@EKDV702.mp4", "EKDV-702")).toBe(true);
    expect(matches115FileName("www.AVAV77.XYZ@EKDV-702-CD1.mp4", "EKDV-702")).toBe(true);
    expect(matches115FileName("avfan08.com@MIDE-596.mp4", "MIDE-596")).toBe(true);
    for (const name of ["ABC123.xyz@EKDV702", "ABC123.xyz EKDV702", "avav77.xyz@EKDV7020", "avav77.xyz@EKDV702-ABC123", "AVAV77-EKDV702"]) {
        expect(matches115FileName(name + ".mp4", "EKDV-702")).toBe(false);
    }
});

it.each([
    "mirror123.com@", "mirror123.net@", "mirror123.xyz@", "www.98T.la@", "9x7.newzone@",
    "CDN87.media-4k.co.uk @ ", "ｗｗｗ．ｖｉｄｅｏ９９．ｔｅｃｈ＠", "1234567.site@",
    "[mirror987.cloud] ", "【cdn88.shop】@", "host73.page@relay88.test@",
])("removes %s only from the leading watermark position across matching and rename", prefix => {
    const name = prefix + "EKDV702-CD2-LTX.MKV";
    expect(matches115FileName(name, "EKDV-702")).toBe(true);
    expect(has115DiscMarker(name, "EKDV-702")).toBe(true);
    expect(preview115Rename(name, "EKDV-702")).toBe("EKDV-702-CD2-LTX.MKV");
    expect(matches115FileName(prefix + "FC2-PPV-7654321.mp4", "FC2-7654321")).toBe(true);
    expect(matches115FileName(prefix + "OTHER123 EKDV702.mp4", "EKDV-702")).toBe(false);
    expect(matches115FileName(prefix + "EKDV7020.mp4", "EKDV-702")).toBe(false);
});

it("never uses a host as the target or hides explicit competing codes", () => {
    for (const name of ["EKDV702.host@sample.mp4", "EKDV702.host@ABC-123.mp4", "video EKDV702 host99.site@ABC123.mp4",
        "ABC-123.site@EKDV702.mp4", "MIDE596.site@EKDV702.mp4", "fc2ppv7654321.site@EKDV702.mp4", "FC2-PPV-1234567.test@EKDV702.mp4", "ABC123..com@EKDV702.mp4",
        "ABC123.4@EKDV702.mp4", "ABC123.com/path@EKDV702.mp4", "EKDV702 ABC123.site@sample.mp4"]) {
        expect(matches115FileName(name, "EKDV-702"), name).toBe(false);
    }
    expect(matches115FileName("ABC123.store@sample.mp4", "ABC-123")).toBe(false);
    expect(matches115FileName("1234567.store@sample.mp4", "FC2-1234567")).toBe(false);
    expect(has115DiscMarker("cd2.site@movie.mp4")).toBe(false);
    expect(preview115Rename("cdn88-4K.site@EKDV702.mp4", "EKDV-702")).toBe("EKDV-702.mp4");
});

it.each(["发布组88@", "任意来源-频道99＠", "group888 | ", "[release55] ", "【资源组 group88】", "tag77#"])(
    "matches the requested identity independently of non-domain metadata %s", prefix => {
        for (const code of ["EKDV702", "ekdv-702", "ＥＫＤＶ＿７０２", "EKDV 702", "EKDV.702"]) {
            const name = prefix + code + "-CD2-U.mp4";
            expect(matches115FileName(name, "EKDV-702"), name).toBe(true);
            expect(preview115Rename(name, "EKDV-702")).toBe("EKDV-702-CD2-U.mp4");
            expect(matches115FileName(name, "EKDV-703")).toBe(false);
        }
    });

it("keeps an exact target inside brackets and rejects conflicting titles or prefix-only hits", () => {
    expect(matches115FileName("[EKDV-702] 正片.mp4", "EKDV-702")).toBe(true);
    for (const name of ["EKDV702@sample.mp4", "EKDV-703@EKDV702.mp4", "EKDV703@EKDV702.mp4",
        "[START-012] EKDV702.mp4", "tag77@EKDV702 START-012.mp4", "tag77@EKDV7020.mp4", "EKDV.703 EKDV702.mp4"]) {
        expect(matches115FileName(name, "EKDV-702"), name).toBe(false);
    }
});

it("keeps prefix labels out of rename and disc metadata", () => {
    const name = "[channel99-4K-CD2] EKDV702-U.mp4";
    expect(matches115FileName(name, "EKDV-702")).toBe(true);
    expect(has115DiscMarker(name, "EKDV-702")).toBe(false);
    expect(preview115Rename(name, "EKDV-702")).toBe("EKDV-702-U.mp4");
});

it.each(["EKDV-702@1080p", "EKDV-702@发布组", "[Sub] EKDV-702 @60fps", "cdn77@mirror88＠EKDV702@1080p"])(
    "keeps the movie code before trailing annotations in %s", stem => {
        expect(matches115FileName(stem + ".mp4", "EKDV-702")).toBe(true);
        expect(preview115Rename(stem + ".mp4", "EKDV-702")).toBe("EKDV-702.mp4");
    });
