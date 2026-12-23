// @ts-check
import { is115VideoFileName } from "./one-one-five-file-identity.js";
import { getMovieStateEligibility, normalizeMovieCarNum } from "./movie-identity.js";
import { has115DiscMarker } from "./one-one-five-file-identity.js";

/** @typedef {{name: string, fileId: string, folderId: string, accountId?: string, isVideo?: boolean, isFolder?: boolean}} Video */
/** @param {Video} file */
function isVideo(file) {
    return !file.isFolder && file.isVideo !== false && is115VideoFileName(file.name);
}

/** @param {Video} videoFile */
export function planMovieNfoTarget(videoFile) {
    const { name, fileId, folderId } = videoFile;
    if (!isVideo(videoFile) || !/^[1-9]\d*$/.test(fileId) || !/^\d+$/.test(folderId)) throw new TypeError("115 视频文件或目录无效");
    const filename = name.slice(0, name.lastIndexOf(".")) + ".nfo";
    if (name.length > 200 || filename.length > 200 || /^[.\s]|\.\.|[\\/:*?"<>|\p{Cc}]/u.test(name)) throw new TypeError("视频文件名不安全");
    return { filename, folderId };
}

/** @param {readonly Video[]} files */
export function assessVideoMatchCandidates(files) {
    const candidates = files.filter(isVideo);
    const reason = new Set(candidates.map(file => file.folderId)).size > 1 ? "多个目录匹配"
        : candidates.some(file => has115DiscMarker(file.name)) ? "疑似分卷视频"
        : candidates.length > 1 ? "多个视频匹配" : "";
    return { ambiguous: Boolean(reason), reason, candidates };
}

/** @param {unknown} value */
function clean(value) {
    return typeof value === "string" ? value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uD800-\uDFFF\uFFFE\uFFFF]/gu, "")
        .replace(/https?:\/\/[^\s]*[?#][^\s]*/gi, "").trim() : "";
}
/** @param {any} value */
function label(value) { return clean(value?.name ?? value); }
/** @param {any} values */
function labels(values) {
    return Object.freeze([...new Set((Array.isArray(values) ? values : [values]).map(label).filter(Boolean))]);
}
/** @param {unknown} value */
function imageUrl(value) {
    if (typeof value !== "string" || /[?#\p{Cc}]/u.test(value)) return "";
    try {
        const url = new URL(value);
        if (url.protocol === "https:" && !url.username && !url.password) return url.href;
    } catch { /* Ignore malformed artwork. */ }
    return "";
}

/** @typedef {ReturnType<typeof normalizeMovieMetadata>} MovieMetadata */
/** @param {Record<string, any>} raw */
export function normalizeMovieMetadata(raw) {
    const carNum = normalizeMovieCarNum(raw.carNum);
    if (!carNum || !/^[A-Z0-9_-]+$/.test(carNum) || raw.stateEligibility === "ineligible" || !getMovieStateEligibility(raw).eligible) throw new TypeError("影片番号不可靠");
    const date = clean(raw.releaseDate) || clean(raw.date);
    const releaseDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date) ? date : "";
    const duration = raw.durationMinutes ?? raw.duration;
    const value = raw.rating?.value ?? raw.rating ?? raw.score;
    const scale = raw.rating?.scale ?? 10;
    const rating = Number.isFinite(value) && Number.isFinite(scale) && scale > 0 && value >= 0 && value <= scale ? (scale === 10 ? Number(value) : Number((value / scale * 10).toFixed(6))) : null;
    return Object.freeze({
        carNum, title: clean(raw.title), originalTitle: clean(raw.originalTitle), releaseDate,
        durationMinutes: Number.isSafeInteger(duration) && duration > 0 ? Number(duration) : null, rating,
        actors: labels(raw.actors), genres: labels(raw.genres), tags: labels(raw.tags),
        studio: label(raw.studio) || label(raw.maker), series: label(raw.series), plot: clean(raw.plot) || clean(raw.summary),
        posterUrl: imageUrl(raw.posterUrl), coverUrl: imageUrl(raw.coverUrl),
    });
}

/** @param {string} value */
function escapeXml(value) {
    return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

/** @param {Record<string, any>} metadata */
export function buildMovieNfoXml(metadata) {
    const m = normalizeMovieMetadata(metadata);
    const lines = ['<?xml version="1.0" encoding="utf-8" standalone="yes"?>', "<movie>"];
    /** @param {string} tag @param {string | number | null} value */
    function add(tag, value) {
        if (value !== "" && value != null) lines.push(`  <${tag}>${escapeXml(String(value))}</${tag}>`);
    }
    add("title", m.title || m.carNum);
    add("originaltitle", m.originalTitle);
    add("sorttitle", m.carNum);
    add("num", m.carNum);
    lines.push(`  <uniqueid type="jhs" default="true">${escapeXml(m.carNum)}</uniqueid>`);
    add("premiered", m.releaseDate);
    add("releasedate", m.releaseDate);
    add("year", m.releaseDate.slice(0, 4));
    add("runtime", m.durationMinutes);
    add("studio", m.studio);
    if (m.series) lines.push(`  <set><name>${escapeXml(m.series)}</name></set>`);
    add("plot", m.plot);
    add("rating", m.rating);
    for (const genre of m.genres) add("genre", genre);
    for (const tag of m.tags) add("tag", tag);
    for (const actor of m.actors) lines.push(`  <actor><name>${escapeXml(actor)}</name></actor>`);
    const xml = [...lines, "</movie>", ""].join("\n");
    if (new TextEncoder().encode(xml).byteLength > 2 * 1024 * 1024) throw new RangeError("NFO 超过 2 MiB");
    return xml;
}
