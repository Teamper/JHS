// @ts-check

import { normalizeCarNum } from "./constants.js";

const FILE_SEPARATOR = "[\\s_-]*";
const FC2_FILE_PREFIX = `FC2${FILE_SEPARATOR}(?:PPV${FILE_SEPARATOR})?`;

/** @param {string} value */
function fc2Number(value) { return value.match(/^FC2-?(?:PPV-?)?(\d+)$/)?.[1] || null; }

/** @param {string} value */
function normalizeFilename(value) { return value.normalize("NFKC").replace(/[‐‑‒–—―﹘﹣－]/g, "-"); }

// Limit host labels to letters or the known numbered watermark hosts. A code can itself look like a hostname.
/** @param {string} name */
function strip115Watermark(name) {
    return name.replace(/^(?:www\.)?(?:4k688|avfan09|hhd800|kcf9|[a-z]{2,63})\.(?:com|net|org|tv|cc)@/i, "");
}

export function normalize115Keyword(/** @type {unknown} */ carNum) { const normalized = normalizeCarNum(carNum); return normalized ? fc2Number(normalized) || normalized : null; }

/** Compare complete identities locally; a cloud search result alone is not matching evidence.
 * @param {unknown} fileName @param {unknown} carNum
 */
function analyze115FileName(fileName, carNum) {
    const target = normalizeCarNum(carNum);
    if (typeof fileName !== "string" || !target || !/^(?:[A-Z0-9]+-)*[A-Z]*\d+$/.test(target) || /^FC2(?:-?PPV)?$/.test(target)) return false;
    const text = strip115Watermark(normalizeFilename(fileName)).toUpperCase().replace(/\.[A-Z0-9]{1,6}$/, "");
    const number = fc2Number(target);
    const simple = target.match(/^([A-Z]{2,8})-?(\d{2,7})$/);
    const pattern = number ? `${FC2_FILE_PREFIX}${number}` : simple
        ? `(?:${simple[1]}[\\s_-]+${simple[2]}|${simple[1]}0*${simple[2].replace(/^0+(?=\d)/, "")})` : target.split("-").join(FILE_SEPARATOR);
    const targetPattern = new RegExp(`(?<![A-Z0-9])${pattern}(?![A-Z0-9])`, "g");
    let hit = targetPattern.exec(text);
    // Remove only complete target occurrences before checking for conflicting identities.
    let evidence = text.replace(targetPattern, " ");
    if (!hit) {
        if (!number) return false;
        // Bare FC2 numbers must not be the numeric part of another provider's identity.
        const bare = new RegExp(`(?<![A-Z0-9])${number}(?![A-Z0-9])`, "g");
        hit = bare.exec(text);
        if (!hit) return false;
        evidence = text;
    }
    evidence = evidence.replace(/\[S1\]/g, " ").replace(/(?<![A-Z0-9])(?:(?:CD|DISC|PART)[\s_-]*\d+|[HX]26[45]|HDR10\+?|HD(?:720|1080)|FHD(?:1080|-(?:30|60))|AV1)(?![A-Z0-9])/g, " ");
    if (/(?<![A-Z0-9])(?:FC2[\s_-]*(?:PPV[\s_-]*)?\d+|(?:[A-Z][A-Z0-9]{0,9}|\d{1,3}[A-Z]{1,8})[\s_-]*\d+|\d{6}[\s_-]+\d+)(?![A-Z0-9])/.test(evidence)) return false;
    if (number) {
        const numericIds = evidence.match(/(?<![A-Z0-9])\d{5,}(?![A-Z0-9])/g) || [];
        if (numericIds.some(identity => identity !== number)) return false;
    }
    return { tail: text.slice((hit.index ?? 0) + hit[0].length) };
}

/** @param {unknown} fileName @param {unknown} carNum */
export function matches115FileName(fileName, carNum) {
    return Boolean(analyze115FileName(fileName, carNum));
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
    const stem = strip115Watermark(normalizeFilename(name)).replace(/\.[^.]+$/, "");
    return /(?:^|[._\s-])(?:CD|DISC|PART)[-_\s]*\d+(?=$|[._\s-])/i.test(stem)
        || Boolean(discFromTail(analysis ? analysis.tail : stem.replace(/^.*?\d{2,}/, "")));
}

/** @param {string} fileName @param {string} carNum @param {{uppercase?: boolean, keepTitle?: boolean, keepSuffix?: boolean, preserveDisc?: boolean, maxLength?: number, template?: string, title?: string, actors?: string}} [options] */
export function preview115Rename(fileName, carNum, options = {}) {
    fileName = strip115Watermark(fileName);
    const extension = fileName.match(/\.[^.]+$/)?.[0] || "", tags = fileName.match(/-(?:U|UC|C|4K|8K|H265|HEVC|LTX|CN|CHS|CHT)\b/gi) || [];
    const code = options.uppercase === false ? carNum : carNum.toUpperCase();
    const analysis = analyze115FileName(fileName, carNum);
    const tail = analysis ? analysis.tail : "";
    const disc = discFromTail(tail) || (options.preserveDisc && tail.match(/(?:^|[._\s-])((?:CD|DISC|PART)[-_\s]*\d+)(?=$|[._\s-])/i)?.[1]);
    const discSuffix = disc ? `-${disc.toUpperCase().replace(/[_\s]+/g, "-")}` : "";
    const tagSuffix = options.keepSuffix === false ? "" : [...new Set(tags.map(tag => tag.toUpperCase()))].join("");
    const maxLength = options.maxLength || 180;
    const template = options.template?.trim();
    const keepDisc = options.preserveDisc && discSuffix && template && !template.includes("${suffix}") ? discSuffix : "";
    if (template && template !== "${code}${suffix}") {
        const fields = { code, title: options.title ?? "", actors: options.actors ?? "", suffix: discSuffix + tagSuffix };
        const illegal = /[/\\:*?"<>|\x00-\x1f]/g;
        const base = template.replace(/\$\{(code|title|actors|suffix)\}/g, (_, key) => fields[/** @type {keyof typeof fields} */ (key)])
            .replace(illegal, "").trim().slice(0, maxLength - keepDisc.length).replace(/[. ]+$/, "");
        if (base) return `${base}${keepDisc}${extension.replace(illegal, "")}`;
    }
    const titleSuffix = options.keepTitle ? ` ${fileName.replace(extension, "").replace(/^.*?\s+/, "")}` : "";
    return `${(code + discSuffix + titleSuffix + tagSuffix).slice(0, maxLength)}${extension}`;
}
