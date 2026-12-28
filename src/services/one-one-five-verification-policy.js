// @ts-check
import {
    matches115FileName, matches115DirectoryName, is115Preview, is115VideoFileName,
    has115MovieCode, is115DiscSet, has115DiscMarker,
} from "../core/one-one-five-file-identity.js";

/** @typedef {{fileId:string, name:string, size:number}} Video */
/** @typedef {import("../contracts/cloud-files.js").DirectoryEntry} Entry */
/** @typedef {{kind:"file", file:Video, indirect?:boolean, names:Set<string>, namesComplete:boolean}
 * | {kind:"directory", folder:string, directoryName:string, entries:Entry[], folders?:Map<string,string>}
 * | {kind:"unavailable", code:string, exhausted?:boolean}} Evidence */
/** @typedef {{carNum?:string, ed2kSize?:number, ed2kName?:string, filesSelected?:boolean, existingTask?:boolean, readOnly?:boolean, folderId?:string}} Target */
/** @typedef {{status:"verified", basis:"file"|"located"|"filename"|"folder", largest:number, videos:Video[],
 * names:Set<string>, namesComplete:boolean, cleanup:{folder:string,ids:string[]}|null}
 * | {status:"unverified"|"undersized", code:string, largest:number, retries:number}} Decision */

const junk = /\.(txt|url|html?|nfo|jpe?g|png|gif|bmp|webp|torrent|lnk|mht|apk|exe|bat|chm)$/i;
const lookupRetries = 4;

/** @param {number} retries @param {boolean} lastPoll */
export function shouldSearch115File(retries, lastPoll) {
    return lastPoll || retries === 2 || retries === lookupRetries;
}

const retryLimits = new Map([
    ["FILE_ID_MISSING", Infinity], ["FILE_NOT_FOUND", Infinity], ["INDEX_PENDING", 5],
    ["PARENT_SELF", lookupRetries], ["PARENT_MISSING", lookupRetries],
    ["SEARCH_EMPTY", lookupRetries], ["SEARCH_ID_MISS", lookupRetries], ["SEARCH_DIRECTORY_MISS", lookupRetries],
]);

/** Only missing index evidence can improve by polling. Conflicts are terminal.
 * @param {string} code @param {number} [largest] @param {boolean} [exhausted] @returns {Decision} */
function stop(code, largest = 0, exhausted = false) {
    return { status: code === "VIDEO_UNDERSIZED" ? "undersized" : "unverified",
        code: code === "INDEX_PENDING" ? "DIRECTORY_UNVERIFIED" : code,
        largest, retries: exhausted ? 0 : retryLimits.get(code) ?? 0 };
}

/** @param {{name:string,size:number}} file @param {Target} target */
export function matches115Ed2kCandidate(file, target) {
    return file.size === target.ed2kSize && is115VideoFileName(file.name)
        && !is115Preview(file.name) && matches115FileName(file.name, target.carNum);
}

/** A file ID is tied to the job by the reader. It never conveys ownership of its parent.
 * @param {Extract<Evidence,{kind:"file"}>} evidence @param {Target} target
 * @param {number} min @returns {Decision} */
function decideFile({ file, names, namesComplete, indirect }, target, min) {
    if (!Number.isSafeInteger(file.size) || file.size < 0 || !/^[1-9]\d*$/.test(file.fileId)) return stop("FILE_CONFLICT");
    if (target.ed2kSize !== undefined && file.size !== target.ed2kSize) return stop("SIZE_CONFLICT");
    if (!is115VideoFileName(file.name) || is115Preview(file.name)) return stop("VIDEO_UNKNOWN");
    const match = matches115FileName(file.name, target.carNum);
    if (indirect && (!match || target.ed2kSize === undefined || !namesComplete)) return stop("FILE_CONFLICT");
    if (!match && target.ed2kSize === undefined) return stop("FILE_CONFLICT");
    if (!match && target.carNum && has115MovieCode(file.name)) return stop("VIDEO_IDENTITY_MISMATCH");
    if (file.size < min) return stop("VIDEO_UNDERSIZED", file.size);
    return { status: "verified", basis: indirect ? "located" : "file", largest: file.size, videos: [file], names, namesComplete, cleanup: null };
}

/** Decide once over a complete snapshot. No storage, network, settings reads or mutations.
 * @param {Evidence} evidence @param {Target} target @param {number} min @returns {Decision} */
export function decide115Verification(evidence, target, min) {
    if (evidence.kind === "unavailable") return stop(evidence.code, 0, evidence.exhausted);
    if (evidence.kind === "file") return decideFile(evidence, target, min);
    const { folder, directoryName, entries, folders } = evidence;
    if (!target.carNum?.trim()) return stop("MOVIE_CODE_MISSING");
    if (target.ed2kSize !== undefined || folder === target.folderId || !/^[1-9]\d*$/.test(folder)) return stop("DIRECTORY_UNVERIFIED");

    const names = new Set(), seen = new Set(), ids = [];
    const exact = [], unnamed = [];
    let conflict = false;
    for (const item of entries) {
        if (!item.name) return stop("DIRECTORY_UNVERIFIED");
        names.add(item.name.normalize("NFKC").toLowerCase());
        if (item.isFolder) continue;
        if (item.folderId !== folder && !folders?.has(item.folderId) || item.conflictingParent || !/^[1-9]\d*$/.test(item.fileId)
            || item.fileId === folder || folders?.has(item.fileId) || seen.has(item.fileId) || !Number.isSafeInteger(item.size) || item.size < 0) {
            return stop("DIRECTORY_UNVERIFIED");
        }
        seen.add(item.fileId);
        if (!is115VideoFileName(item.name)) {
            if (!item.isVideo && item.size <= 1024 * 1024 && junk.test(item.name)) ids.push(item.fileId);
            continue;
        }
        if (is115Preview(item.name)) continue;
        if (matches115FileName(item.name, target.carNum)) exact.push(item);
        else if (has115MovieCode(item.name)) conflict = true;
        else unnamed.push(item);
    }

    // Stronger evidence always wins, regardless of file order or relative sizes.
    const byName = exact.length > 0 && (!folders?.size || exact.some(file => file.size >= min));
    if (!byName && conflict) return stop("VIDEO_IDENTITY_MISMATCH");
    const childMatch = folders && unnamed.length && unnamed.every(file =>
        file.size < min || matches115DirectoryName(folders.get(file.folderId) || "", target.carNum));
    if (!byName && !matches115DirectoryName(directoryName, target.carNum) && !childMatch) {
        return stop(unnamed.length ? "VIDEO_IDENTITY_MISMATCH" : "DIRECTORY_UNVERIFIED");
    }
    const candidates = byName ? exact : unnamed;
    if (!candidates.length) return stop("VIDEO_AMBIGUOUS");
    const largest = Math.max(...candidates.map(file => file.size));
    if (largest < min) return stop("VIDEO_UNDERSIZED", largest);
    const videos = candidates.filter(file => file.size >= min);
    const discCode = byName ? target.carNum : undefined;
    const marked = candidates.filter(file => has115DiscMarker(file.name, discCode));
    if (marked.some(file => file.size < min) || (videos.length > 1 || marked.length) && !is115DiscSet(videos, discCode)) {
        return stop("VIDEO_AMBIGUOUS");
    }

    // Matching one video in a mixed folder does not authorize directory-wide cleanup.
    const mixed = conflict || byName && unnamed.some(file => file.size >= min);
    if (folders) {
        const destinations = new Set(videos.map(file => file.folderId));
        names.clear();
        for (const item of entries) if (destinations.has(item.folderId)) names.add(item.name.normalize("NFKC").toLowerCase());
    }
    const allowCleanup = !target.readOnly && (target.filesSelected === false || !target.existingTask && target.filesSelected === undefined);
    const cleanup = !folders && !mixed && allowCleanup && ids.length ? { folder, ids } : null;
    return { status: "verified", basis: byName ? "filename" : "folder", largest, videos, names, namesComplete: true, cleanup };
}
