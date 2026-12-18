import { expect, it } from "vitest";
import { assertArtworkUrl, computePosterCropRect, inspectImageBytes, MOVIE_ARTWORK_MAX_BYTES, planMovieArtworkFilename } from "../src/core/movie-artwork.js";

it.each([
    ["jpg", "ffd8ffe000040000ffc0000b080002000301011100"],
    ["jpg", "ffd8ffc2000b080002000301011100"],
    ["png", "89504e470d0a1a0a0000000d494844520000000300000002"],
    ["webp", "524946461600000057454250565038580a00000000000000020000010000"],
    ["webp", "5249464612000000574542505650384c050000002f0240000000"],
    ["webp", "524946461600000057454250565038200a0000000000009d012a03000200"],
])("reads %s dimensions from header %s", (ext, hex) => {
    expect(inspectImageBytes(Buffer.from(hex, "hex"))).toEqual({ mime: "image/" + (ext === "jpg" ? "jpeg" : ext), ext, width: 3, height: 2 });
});

it("rejects invalid headers, lengths, dimensions and pixel counts", () => {
    for (const bytes of [new ArrayBuffer(0), new ArrayBuffer(MOVIE_ARTWORK_MAX_BYTES + 1), Buffer.from("<html>"), Buffer.from("<svg/>"),
        Buffer.from("{}"), Buffer.from("ffd8ffc00000", "hex"), Buffer.from("RIFF1234WEBP"), Buffer.from("89504e470d0a1a0a", "hex")])
        expect(() => inspectImageBytes(bytes)).toThrow();
    for (const [w, h] of [[0, 10], [6001, 1], [5000, 5001]]) {
        const bytes = Buffer.from("89504e470d0a1a0a0000000d494844520000000300000002", "hex");
        bytes.writeUInt32BE(w, 16);
        bytes.writeUInt32BE(h, 20);
        expect(() => inspectImageBytes(bytes)).toThrow(/尺寸/);
    }
});

it("only accepts public HTTPS without credentials or signed parameters", () => {
    for (const host of ["localhost.", "127.1", "10.0.0.1", "192.168.0.1", "172.31.1.1", "[::1]", "a:b@cdn.test", "cdn.test/?X-Amz-Signature=a"])
        expect(() => assertArtworkUrl("https://" + host)).toThrow();
    expect(() => assertArtworkUrl("http://cdn.test")).toThrow();
    expect(assertArtworkUrl("https://cdn.test/a?w=600").search).toBe("?w=600");
});

it("uses safe per-video names and only crops wide images on request", () => {
    const file = { name: "ABC.123.mp4", fileId: "1", folderId: "0" };
    expect(planMovieArtworkFilename(file, "poster", "jpg")).toBe("ABC.123-poster.jpg");
    expect(planMovieArtworkFilename(file, "fanart", "png")).toBe("ABC.123-fanart.png");
    for (const name of ["../a.mp4", "a".repeat(195) + ".mp4"])
        expect(() => planMovieArtworkFilename({ ...file, name }, "poster", "jpg")).toThrow();
    expect(() => planMovieArtworkFilename(file, "poster", "svg")).toThrow();
    expect(computePosterCropRect(1200, 801, "right-half")).toEqual({ x: 666, y: 0, width: 534, height: 801 });
    expect(computePosterCropRect(700, 800, "right-half").width).toBe(700);
    expect(computePosterCropRect(1200, 801, "none").width).toBe(1200);
});
