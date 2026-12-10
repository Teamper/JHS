// @ts-check

// Discard the remaining payload when a field can carry multiline headers or structured secrets.
const privateField = /\b[\w-]{0,40}(?:authorization|cookie|password|passwd|pwd|secret|token|credential|api[_-]?key|access[_-]?key|session[_-]?id|user[_-]?(?:name|id)|movie[_-]?id|car[_-]?num|keyword|webDavUrl|signature|seid|uid|kid|cid)[\w-]{0,40}["']?(?:\s+header)?\s*[:=][\s\S]*/i;
const entities = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&nbsp;": " ", "&amp;": "&" };

/** @param {string} text */
export function sanitizeDiagnosticText(text) {
    return text
        .replace(/&(?:lt|gt|quot|apos|nbsp|amp);|&#(?:x[0-9a-f]{1,6}|\d{1,7});/gi, entity => {
            const key = /** @type {keyof typeof entities} */ (entity.toLowerCase());
            if (Object.hasOwn(entities, key)) return entities[key];
            const codePoint = Number(entity.slice(2, -1).replace(/^x/i, "0x"));
            return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
        })
        .replace(/<!--[\s\S]*?(?:-->|$)|<[^>]*>/g, "")
        .replace(/(?:[a-z][a-z\d+.-]*:\/\/|\b(?:data|magnet|blob):|\bwww\.|\/\/)[^\s<>"'`]+/gi, "[地址已隐藏]")
        .replace(/(^|[\s("'=：:])(?:[a-z]:[\\/]|[\\/]|[?#](?=[^\s]*=))[^\s<>"'`]+/gim, "$1[地址已隐藏]")
        .replace(privateField, "[敏感字段已隐藏]")
        .replace(/\b(?:Bearer|Basic)\s+[^\s,;"'<>]+|\beyJ[\w-]+\.[\w-]+\.[\w-]+/gi, "[凭据已隐藏]");
}
