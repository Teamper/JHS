import { expect, it } from "vitest";
import { assessMagnetQuality, calcMagnetScore, getMagnetQualitySignals } from "../src/core/magnet-quality.js";

it.each(["无字幕", "无中字", "不含字幕", "無中文字幕", "no sub", "NO-SUBS", "no Chinese subtitles"])("does not score a negated subtitle marker %s", marker => {
    const title = "ABC-123 " + marker;
    expect(getMagnetQualitySignals(title)).toMatchObject({ subtitle: false, highQuality: false });
    expect(calcMagnetScore({ title })).toEqual(calcMagnetScore({ title: "ABC-123" }));
    expect(assessMagnetQuality({ title, hasSubtitleTag: true }).score.subtitle).toBe(0);
});

it.each([["-U", false, true], ["-UC", true, true], ["-C", true, false], ["-CUT", false, false], [" 中文字幕", true, false]])("uses identical subtitle evidence for signals and score %s", (marker, subtitle, uncensored) => {
    const title = "ABC-123" + marker + ".mkv";
    expect(getMagnetQualitySignals(title)).toMatchObject({ subtitle, uncensored });
    expect(calcMagnetScore({ title }).subtitle).toBe(subtitle ? 20 : 0);
});

it.each([
    ["4k688.com@ABC-123.mp4", "", 5], ["4k.com@ABC-123.mp4", "", 5],
    ["abc4K 1080p60 720px", "", 5], ["4k688.com@ABC-123_1080p", "1080p", 20],
    ["ABC-123.720p.4K.mkv", "4k", 25], ["ABC-123 [2160P]", "2160p", 25],
])("only scores complete resolution tags in %s", (title, resolution, points) => {
    const signals = getMagnetQualitySignals(title);
    expect(signals.resolution).toBe(resolution);
    expect(signals.highQuality).toBe(points === 25);
    expect(calcMagnetScore({ title }).resolution).toBe(points);
    expect(assessMagnetQuality({ title }).score.resolution).toBe(points);
});
