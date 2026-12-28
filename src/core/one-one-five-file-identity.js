// @ts-check

import { normalizeCarNum } from "./constants.js";

const FILE_SEPARATOR = "[\\s._-]*";
const FC2_FILE_PREFIX = `FC2${FILE_SEPARATOR}(?:PPV${FILE_SEPARATOR})?`;

/** @param {string} value */
function fc2Number(value) { return value.match(/^FC2-?(?:PPV-?)?(\d+)$/)?.[1] || null; }

/** @param {string} value */
function normalizeFilename(value) { return value.normalize("NFKC").replace(/[‐‑‒–—―﹘﹣－]/g, "-"); }

// Only inspect leading annotations after locating the requested movie. Opaque
// source tags can contain numbers. Explicit or recognizable rival codes still veto a match.
/** @param {string} prefix @param {string} target */
function conflictsWithTarget(prefix, target) {
    const studio = target.match(/^([A-Z]{2,8})-?\d+$/)?.[1];
    for (const [token] of prefix.matchAll(/(?<![A-Z0-9])(?:FC2[ _-]*(?:PPV[ _-]*)?\d+|[A-Z0-9]+[ _.-]+\d+|[A-Z]+\d+)(?![A-Z0-9])/g)) {
        const code = normalizeCarNum(token.replaceAll(".", "-"));
        if (!code || code === target) continue;
        if (code.includes("-") || fc2Number(code) || (studio && code.match(/^([A-Z]+)\d+$/)?.[1] === studio)) return true;
    }
    return false;
}

/** @param {string} evidence */
function containsMovieCode(evidence) {
    evidence = evidence.replace(/\[S1\]/g, " ").replace(/(?<![A-Z0-9])(?:(?:CD|DISC|PART)[\s_-]*\d+|[HX]26[45]|HDR10\+?|HD(?:720|1080)|FHD(?:1080|-(?:30|60))|AV1)(?![A-Z0-9])/g, " ");
    return /(?<![A-Z0-9])(?:FC2[\s_-]*(?:PPV[\s_-]*)?\d+|(?:[A-Z][A-Z0-9]{0,9}|\d{1,3}[A-Z]{1,8})[\s._-]*\d+|\d{6}[\s_-]+\d+)(?![A-Z0-9])/.test(evidence);
}

/** @param {string} name @param {unknown} carNum */
export function matches115DirectoryName(name, carNum) {
    return Boolean(name && analyze115FileName(name, carNum, true));
}

/** @param {string} name */
export function is115Preview(name) {
    return /(?:^|[^a-z0-9])(?:sample|preview|trailer|teaser)\d*(?![a-z0-9])|样片|樣片|预告|預告|试看|試看|予告|サンプル/i.test(normalizeFilename(name));
}

/** @param {string} name */
export function has115MovieCode(name) {
    const stem = normalizeFilename(name).toUpperCase().replace(/\.[^.]+$/, "");
    return containsMovieCode(stem) || /(?:^|\D)\d{5,}(?!\d)/.test(stem);
}

/** @param {string} name */
function namedDisc(name) {
    const stem = normalizeFilename(name).toUpperCase().replace(/\.[^.]+$/, "");
    return stem.match(/(?:^|[._\s-])((CD|DISC|PART)[-_\s]*(\d+))(?=$|[._\s-])/);
}

/** @param {{name:string}[]} files @param {string} [carNum] */
export function is115DiscSet(files, carNum) {
    const numbers = new Set();
    let series;
    for (const file of files) {
        // Bare numbers are disc markers only immediately after a verified movie code.
        const analysis = carNum && analyze115FileName(file.name, carNum);
        const tail = analysis ? analysis.tail : "";
        const named = namedDisc(file.name);
        const numeric = tail.match(/^[._\s-]+(\d{1,2})(?=$|[._\s-])/);
        if (!named && !numeric) return false;
        const key = named ? named.input?.replace(named[1], named[2]) : tail.replace(/^([._\s-]+)\d+/, "$1");
        const n = Number(named ? named[3] : numeric?.[1]);
        if (series !== undefined && series !== key || !Number.isInteger(n) || n < 1 || n > files.length || numbers.has(n)) return false;
        series = key;
        numbers.add(n);
    }
    return numbers.size > 1;
}

export function normalize115Keyword(/** @type {unknown} */ carNum) { const normalized = normalizeCarNum(carNum); return normalized ? fc2Number(normalized) || normalized : null; }

/** Compare complete identities locally; a cloud search result alone is not matching evidence.
 * @param {string} fileName @param {unknown} carNum
 */
function analyze115FileName(fileName, carNum, directory = false) {
    const target = normalizeCarNum(carNum);
    if (!target || !/^(?:[A-Z0-9]+-)*[A-Z]*\d+$/.test(target) || /^FC2(?:-?PPV)?$/.test(target)) return false;
    const normalized = normalizeFilename(fileName).toUpperCase();
    const text = directory ? normalized : normalized.replace(/\.[A-Z][A-Z0-9]{0,5}$/, "");
    const number = fc2Number(target);
    const simple = target.match(/^([A-Z]{2,8})-?(\d{2,7})$/);
    const pattern = number ? `${FC2_FILE_PREFIX}${number}` : simple
        ? `(?:${simple[1]}[\\s._-]+${simple[2]}|${simple[1]}0*${simple[2].replace(/^0+(?=\d)/, "")})` : target.split("-").join(FILE_SEPARATOR);
    const targetPattern = new RegExp(`(?<![A-Z0-9])${pattern}(?![A-Z0-9])`, "g");
    // A source tag alone cannot identify the video. Match the exact detail code
    // in the filename, then check the remaining title for conflicting identities.
    let hit = [...text.matchAll(targetPattern)].at(-1);
    let bareNumber = false;
    if (!hit && number) {
        const bare = new RegExp(`(?<![A-Z0-9])${number}(?![A-Z0-9])`, "g");
        hit = [...text.matchAll(bare)].at(-1);
        bareNumber = true;
    }
    if (!hit) return false;
    const prefix = text.slice(0, hit.index);
    const tail = text.slice(hit.index + hit[0].length);
    if (/^\.[A-Z]+@/.test(tail) || tail.includes("@") && is115Preview(tail)) return false;
    const boundary = Math.max(...["@", "]", "】", "|", "#"].map(marker => prefix.lastIndexOf(marker) + 1));
    if (boundary && conflictsWithTarget(prefix.slice(0, boundary).replace(targetPattern, " "), target)) return false;
    const title = text.slice(boundary);
    // Keep bare FC2 numbers in the evidence so another provider cannot claim the same digits.
    const evidence = bareNumber ? title : title.replace(targetPattern, " ");
    if (containsMovieCode(evidence)) return false;
    if (number) {
        const numericIds = evidence.match(/(?<![A-Z0-9])\d{5,}(?![A-Z0-9])/g) || [];
        if (numericIds.some(identity => identity !== number)) return false;
    }
    return { title: title.split("@")[0], tail: tail.split("@")[0].trimEnd(), hitIndex: hit.index };
}

/** @param {unknown} fileName @param {unknown} carNum */
export function matches115FileName(fileName, carNum) {
    return typeof fileName === "string" && Boolean(analyze115FileName(fileName, carNum));
}

/** @param {string} name */
export function is115VideoFileName(name) {
    return /\.(?:mp4|mkv|avi|mov|flv|wmv|ts|m2ts|webm|m4v|mpg|mpeg|rmvb|vob)$/i.test(name);
}
export function format115Size(/** @type {unknown} */ bytes) { const value = Number(bytes) || 0; if (!value) return "0 B"; const units = ["B", "KB", "MB", "GB", "TB"], index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024))); return `${(value / 1024 ** index).toFixed(index ? 2 : 0)} ${units[index]}`; }
/** @param {string} tail */
function discFromTail(tail) {
    return tail.match(/^[._\s-]+((?:CD|DISC|PART)[-_\s]*\d+|\d{1,2})(?=$|[._\s-])/i)?.[1];
}

/** @param {string} name @param {string} [carNum] */
export function has115DiscMarker(name, carNum) {
    const analysis = analyze115FileName(name, carNum);
    const stem = analysis ? analysis.title : normalizeFilename(name).replace(/^.*@/, "").replace(/\.[^.]+$/, "");
    return /(?:^|[._\s-])(?:CD|DISC|PART)[-_\s]*\d+(?=$|[._\s-])/i.test(stem)
        || Boolean(discFromTail(analysis ? analysis.tail : stem.replace(/^.*?\d{2,}/, "")));
}

/** @param {string} fileName @param {string} carNum @param {{uppercase?: boolean, keepTitle?: boolean, keepSuffix?: boolean, preserveDisc?: boolean, maxLength?: number, template?: string, title?: string, actors?: string}} [options] */
export function preview115Rename(fileName, carNum, options = {}) {
    const analysis = analyze115FileName(fileName, carNum);
    if (analysis) {
        const leadingPrefix = fileName.slice(0, analysis.hitIndex);
        const atIndex = Math.max(leadingPrefix.lastIndexOf("@"), leadingPrefix.lastIndexOf("＠"));
        if (atIndex >= 0) fileName = fileName.slice(atIndex + 1);
    } else {
        fileName = fileName.replace(/^.*[@＠]/, "");
    }
    const extension = fileName.match(/\.[^.@＠\s/\\]+$/)?.[0] || "";
    const tags = (analysis ? analysis.title : fileName).match(/-(?:U|UC|C|4K|8K|H265|HEVC|LTX|CN|CHS|CHT)\b/gi) || [];
    const code = options.uppercase === false ? carNum : carNum.toUpperCase();
    const tail = analysis ? analysis.tail : "";
    const disc = discFromTail(tail) || (options.preserveDisc && namedDisc(analysis ? tail + extension : fileName)?.[1]);
    const discSuffix = disc ? `-${disc.toUpperCase().replace(/[_\s]+/g, "-")}` : "";
    const tagSuffix = options.keepSuffix === false ? "" : [...new Set(tags.map(tag => tag.toUpperCase()))].join("");
    const maxLength = options.maxLength || 180;
    const template = options.template?.trim();
    const keepDisc = options.preserveDisc && discSuffix && template && !template.includes("${suffix}") ? discSuffix : "";
    if (template && template !== "${code}${suffix}") {
        const fields = { code, title: options.title ?? "", actors: options.actors ?? "", suffix: discSuffix + tagSuffix };
        const illegal = /[/\\:*?"<>|\x00-\x1f]/g;
        const ending = template.endsWith("${suffix}") ? fields.suffix : keepDisc;
        const base = template.replace(/\$\{suffix\}$/, "").replace(/\$\{(code|title|actors|suffix)\}/g, (_, key) => fields[/** @type {keyof typeof fields} */ (key)])
            .replace(illegal, "").replace(/\(\s*\)|\[\s*\]|【\s*】|（\s*）/g, "")
            .replace(/\s+/g, " ").replace(/(?:[-_]\s*){2,}/g, match => match.includes(" ") ? "- " : "_")
            .replace(/^[\s_-]+|[\s_-]+$/g, "").slice(0, maxLength - ending.length).replace(/[. ]+$/, "");
        if (base) return `${base}${ending}${extension.replace(illegal, "")}`;
    }
    const titleSuffix = options.keepTitle ? ` ${fileName.replace(extension, "").replace(/^.*?\s+/, "")}` : "";
    return `${(code + discSuffix + titleSuffix + tagSuffix).slice(0, maxLength)}${extension}`;
}
