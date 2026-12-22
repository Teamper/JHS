// @ts-check

/** @param {string} resource */
export function parseEd2kFile(resource) {
    const match = resource.trim().match(/^ed2k:\/\/\|file\|[^|]+\|(\d+)\|([a-f\d]{32})\|/i);
    if (!match) return null;
    const size = Number(match[1]);
    return Number.isSafeInteger(size) && size > 0 ? { hash: match[2].toUpperCase(), size } : null;
}

export function extractInfoHash(/** @type {string} */ magnet) {
    let hash;
    try { hash = new URL(magnet).searchParams.getAll("xt").map(value => value.match(/^urn:btih:([a-z2-7]{32}|[a-f\d]{40})$/i)?.[1]).find(Boolean); }
    catch { return null; }
    if (!hash) return null;
    if (hash.length === 40) return hash.toUpperCase();
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = 0, buffer = 0, hex = "";
    for (const character of hash.toUpperCase()) {
        buffer = (buffer << 5) | alphabet.indexOf(character);
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            hex += ((buffer >>> bits) & 255).toString(16).padStart(2, "0");
            buffer &= (1 << bits) - 1;
        }
    }
    return hex.toUpperCase();
}

/** @param {string} resource */
export function requireTorrentHash(resource) {
    const hash = extractInfoHash(resource);
    if (!hash || !/^magnet:\?/i.test(resource)
        || new URL(resource).searchParams.getAll("xt").filter(value => /^urn:btih:/i.test(value)).length !== 1) {
        throw new Error("磁力链接需要唯一的 BTIH");
    }
    return hash;
}
