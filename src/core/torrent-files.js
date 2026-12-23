// @ts-check
import { is115VideoFileName } from "./one-one-five-file-identity.js";

export const MAX_TORRENT_BYTES = 8 * 1024 * 1024;
export const MAX_TORRENT_FILES = 4096;

/** @typedef {import("./bencode.js").BencodeValue} Value */
/** @param {unknown} ok @returns {asserts ok} */
function check(ok) {
    if (!ok) throw new Error("种子格式错误或超过限制");
}

/** @param {ArrayBuffer} buffer */
function decodeTorrent(buffer) {
    check(Object.prototype.toString.call(buffer) === "[object ArrayBuffer]" && buffer.byteLength <= MAX_TORRENT_BYTES);
    const bytes = new Uint8Array(buffer);
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let cursor = 0, nodes = 0, start = 0, end = 0;
    /** @param {number} delimiter */
    function integer(delimiter) {
        const from = cursor;
        while (bytes[cursor] !== delimiter) {
            check(cursor < bytes.length && cursor - from < 17);
            cursor++;
        }
        const token = decoder.decode(bytes.subarray(from, cursor++));
        check(/^(?:0|-?[1-9]\d*)$/.test(token) && Number.isSafeInteger(Number(token)));
        return Number(token);
    }
    function string() {
        const length = integer(58);
        check(length >= 0 && cursor + length <= bytes.length);
        const from = cursor;
        cursor += length;
        return bytes.subarray(from, cursor);
    }
    /** @param {number} depth @returns {Value} */
    function read(depth) {
        check(depth <= 24 && ++nodes <= 60000);
        const marker = bytes[cursor];
        if (marker >= 48 && marker <= 57) return string();
        cursor++;
        if (marker === 105) return integer(101);
        if (marker === 108) {
            const list = [];
            while (bytes[cursor] !== 101) list.push(read(depth + 1));
            cursor++;
            return list;
        }
        check(marker === 100);
        /** @type {Map<string, Value>} */
        const dict = new Map();
        let previous;
        while (bytes[cursor] !== 101) {
            const raw = string();
            check(raw.length <= 256);
            // Canonical bencode sorts dictionary keys by raw bytes, strictly.
            if (previous) {
                let i = 0;
                while (i < previous.length && previous[i] === raw[i]) i++;
                check(i < raw.length && (i === previous.length || previous[i] < raw[i]));
            }
            previous = raw;
            const key = decoder.decode(raw);
            const from = cursor;
            dict.set(key, read(depth + 1));
            if (!depth && key === "info") {
                start = from;
                end = cursor;
            }
        }
        cursor++;
        return dict;
    }
    const root = read(0);
    check(cursor === bytes.length && root instanceof Map);
    const info = root.get("info");
    check(info instanceof Map && !info.has("meta version") && !info.has("file tree"));
    return { info, raw: bytes.subarray(start, end) };
}

/** @param {Value | undefined} value */
function pathPart(value) {
    check(value instanceof Uint8Array && value.length > 0 && value.length <= 1024);
    const name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(value);
    check(!/[/\\\x00-\x1f\x7f]/.test(name) && name !== "." && name !== "..");
    return name;
}

/** @param {string} name */
function isExtra(name) {
    return /广告|廣告|宣传|宣傳|预告|預告|小样|樣片|样片|试看|試看|(?:^|[^a-z])(?:ads?|sample|trailer|preview|promo|teaser)(?![a-z])/i.test(name);
}

/** @param {ArrayBuffer} buffer @param {string} hash */
export async function parseTorrentFiles(buffer, hash) {
    const { info, raw } = decodeTorrent(buffer);
    const digest = await crypto.subtle.digest("SHA-1", raw);
    const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    if (actual.toUpperCase() !== hash) throw new Error("种子与磁力链接的 BTIH 不一致");

    const rootName = pathPart(info.get("name"));
    if (info.has("name.utf-8")) check(pathPart(info.get("name.utf-8")) === rootName);
    const multi = info.has("files");
    check(multi !== info.has("length"));
    const entries = multi ? info.get("files") : [info];
    check(Array.isArray(entries) && entries.length > 0 && entries.length <= MAX_TORRENT_FILES);
    const names = new Set(), directories = new Set();
    let total = 0, largest = 0;
    const files = entries.map((entry, index) => {
        check(entry instanceof Map && !entry.has("symlink path"));
        const size = entry.get("length");
        check(typeof size === "number" && size >= 0);
        total += size;
        check(Number.isSafeInteger(total));
        let name = rootName;
        if (multi) {
            const parts = entry.get("path");
            check(Array.isArray(parts) && parts.length && parts.length <= 64);
            name = parts.map(pathPart).join("/");
            if (entry.has("path.utf-8")) {
                const alias = entry.get("path.utf-8");
                check(Array.isArray(alias) && alias.map(pathPart).join("/") === name);
            }
        }
        check(name.length <= 4096 && !names.has(name) && !directories.has(name));
        for (let i = name.indexOf("/"); i >= 0; i = name.indexOf("/", i + 1)) {
            const directory = name.slice(0, i);
            check(!names.has(directory));
            directories.add(directory);
        }
        names.add(name);
        const eligible = size > 0 && !isExtra(name);
        const video = eligible && (is115VideoFileName(name) || /\.iso$/i.test(name));
        const subtitle = eligible && /\.(?:srt|ass|ssa|sub|idx|vtt|sup)$/i.test(name);
        if (video) largest = Math.max(largest, size);
        return { index, name, size, video, subtitle };
    });
    const pieceSize = info.get("piece length"), pieces = info.get("pieces");
    check(typeof pieceSize === "number" && pieceSize > 0 && total > 0
        && pieces instanceof Uint8Array && pieces.length === Math.ceil(total / pieceSize) * 20);
    return Object.freeze(files.map(({ index, name, size, video, subtitle }) => Object.freeze({
        index, name, size,
        recommended: subtitle || video && (size >= largest / 5 || /(?:cd|disc|part)[-_. ]?\d+/i.test(name)),
    })));
}
