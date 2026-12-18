// @ts-check
import { planMovieNfoTarget } from "./movie-nfo-builder.js";

export const MOVIE_ARTWORK_MAX_BYTES = 10 * 1024 * 1024;
export const MOVIE_ARTWORK_MAX_DIMENSION = 6000;
export const MOVIE_ARTWORK_MAX_PIXELS = 25_000_000;
export const MOVIE_ARTWORK_KINDS = Object.freeze(["poster", "fanart"]);

/** @param {Parameters<typeof planMovieNfoTarget>[0]} videoFile @param {string} kind @param {string} ext */
export function planMovieArtworkFilename(videoFile, kind, ext) {
    if (!MOVIE_ARTWORK_KINDS.includes(kind) || !["jpg", "png", "webp"].includes(ext)) throw new TypeError("图片类型无效");
    const filename = planMovieNfoTarget(videoFile).filename.slice(0, -4) + "-" + kind + "." + ext;
    if (filename.length > 200) throw new TypeError("图片文件名过长");
    return filename;
}

/** @param {string} input */
export function assertArtworkUrl(input) {
    const url = new URL(input);
    const host = url.hostname.replace(/\.$/, "");
    if (url.protocol !== "https:" || url.username || url.password || !host.includes(".") ||
        /(?:^|\.)(localhost|local|internal)$|^\d+\.\d+\.\d+\.\d+$/.test(host) ||
        [...url.searchParams.keys()].some(key => /^(?:sig|signature|token|access_token|auth_key|expires|policy|key-pair-id|x-(?:amz|goog)-.+|ossaccesskeyid)$/i.test(key))) {
        throw new TypeError("图片地址不安全");
    }
    return url;
}

/** @param {number} width @param {number} height */
function checkDimensions(width, height) {
    if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= MOVIE_ARTWORK_MAX_DIMENSION) ||
        width * height > MOVIE_ARTWORK_MAX_PIXELS) throw new TypeError("图片尺寸无效或超限");
}

/** @param {number} width @param {number} height @param {string} [mode] */
export function computePosterCropRect(width, height, mode = "none") {
    checkDimensions(width, height);
    if (!["none", "right-half"].includes(mode)) throw new TypeError("裁切模式无效");
    const cropWidth = mode === "right-half" && width > height ? Math.round(height * 2 / 3) : width;
    return { x: width - cropWidth, y: 0, width: cropWidth, height };
}

/** @param {ArrayBuffer | Uint8Array} bytes */
export function inspectImageBytes(bytes) {
    if (!(bytes instanceof ArrayBuffer || bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > MOVIE_ARTWORK_MAX_BYTES)
        throw new TypeError("图片为空或超过 10 MiB");
    const v = bytes instanceof Uint8Array ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new DataView(bytes);
    const size = v.byteLength;
    /** @param {string} ext @param {number} width @param {number} height */
    function info(ext, width, height) {
        checkDimensions(width, height);
        return { mime: ext === "jpg" ? "image/jpeg" : "image/" + ext, ext, width, height };
    }
    if (size >= 24 && v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a &&
        v.getUint32(8) === 13 && v.getUint32(12) === 0x49484452) {
        return info("png", v.getUint32(16), v.getUint32(20));
    }
    if (size >= 3 && v.getUint16(0) === 0xffd8) {
        let pos = 2;
        while (pos + 4 <= size && v.getUint8(pos) === 0xff) {
            while (pos < size && v.getUint8(pos) === 0xff) pos++;
            if (pos + 3 > size) break;
            const marker = v.getUint8(pos++);
            const length = v.getUint16(pos);
            if (marker === 0xda || marker === 0xd9 || length < 2 || pos + length > size) break;
            if ((marker === 0xc0 || marker === 0xc2) && length >= 8)
                return info("jpg", v.getUint16(pos + 5), v.getUint16(pos + 3));
            pos += length;
        }
    }
    if (size >= 25 && v.getUint32(0) === 0x52494646 && v.getUint32(8) === 0x57454250 &&
        v.getUint32(4, true) + 8 === size) {
        const chunk = v.getUint32(12), length = v.getUint32(16, true);
        if (length <= size - 20) {
            if (chunk === 0x56503858 && length === 10) // VP8X
                return info("webp", 1 + (v.getUint32(23, true) >>> 8), 1 + (v.getUint32(26, true) >>> 8));
            if (chunk === 0x5650384c && length >= 5 && v.getUint8(20) === 0x2f) { // VP8L
                const packed = v.getUint32(21, true);
                return info("webp", 1 + (packed & 0x3fff), 1 + ((packed >>> 14) & 0x3fff));
            }
            if (chunk === 0x56503820 && length >= 10 && (v.getUint32(22) & 0xffffff) === 0x9d012a)
                return info("webp", v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff);
        }
    }
    throw new TypeError("图片格式无效或无法验证尺寸");
}
