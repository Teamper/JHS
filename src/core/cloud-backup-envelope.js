// @ts-check
export const CLOUD_BACKUP_FORMAT = "jhs-cloud-backup";
export const CLOUD_BACKUP_ENVELOPE_VERSION = 1;
export const CLOUD_BACKUP_MIN_PASSPHRASE_LENGTH = 6;
export const CLOUD_BACKUP_MAX_BYTES = 10 * 1024 * 1024;
export const CLOUD_BACKUP_DEFAULT_ITERATIONS = 210000;
export const CLOUD_BACKUP_MIN_ITERATIONS = 100000;
export const CLOUD_BACKUP_MAX_ITERATIONS = 1000000;
const encoder = new TextEncoder();

/** @param {any} value */
export function isCloudBackupEnvelope(value) {
    return !!value && typeof value === "object" && !Array.isArray(value) && value.format === CLOUD_BACKUP_FORMAT;
}

/** @param {unknown} value */
export function checkCloudPassphrase(value) {
    if (typeof value !== "string" || !value.trim() || value.length < CLOUD_BACKUP_MIN_PASSPHRASE_LENGTH)
        throw new TypeError("备份口令至少需要 6 个字符，不能全为空白");
}

/** @param {number} iterations */
function header(iterations) {
    if (!Number.isInteger(iterations) || iterations < CLOUD_BACKUP_MIN_ITERATIONS || iterations > CLOUD_BACKUP_MAX_ITERATIONS)
        throw new TypeError("云端备份迭代次数无效");
    return { format: CLOUD_BACKUP_FORMAT, version: CLOUD_BACKUP_ENVELOPE_VERSION,
        kdf: { name: "PBKDF2-SHA256", iterations }, cipher: { name: "AES-GCM" } };
}

/** @param {Uint8Array} bytes */
function encode(bytes) {
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 24576) chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
    return chunks.join("");
}

/** @param {string} value @param {number} [length] */
function decode(value, length) {
    if (typeof value !== "string" || value.length > 4 * Math.ceil((length ?? CLOUD_BACKUP_MAX_BYTES) / 3))
        throw new TypeError("云端备份字段大小无效");
    const raw = atob(value);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    if ((length ? bytes.length !== length : bytes.length > CLOUD_BACKUP_MAX_BYTES) || encode(bytes) !== value)
        throw new TypeError("云端备份编码无效");
    return bytes;
}

/** @param {string} passphrase @param {Uint8Array<ArrayBuffer>} salt @param {number} iterations */
async function derive(passphrase, salt, iterations) {
    const base = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base,
        { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** @param {Record<string, unknown>} payload @param {string} passphrase @param {{iterations?: number}} [options] */
export async function encryptCloudBackupEnvelope(payload, passphrase, { iterations = CLOUD_BACKUP_DEFAULT_ITERATIONS } = {}) {
    checkCloudPassphrase(passphrase);
    const meta = header(iterations);
    const plain = encoder.encode(JSON.stringify(payload));
    if (plain.length + 16 > CLOUD_BACKUP_MAX_BYTES) throw new Error("云端备份超过 10 MiB，请使用本地导出");
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await derive(passphrase, salt, iterations);
    const encrypted = await crypto.subtle.encrypt({ name: meta.cipher.name, iv, additionalData: encoder.encode(JSON.stringify(meta)) }, key, plain);
    return { ...meta, kdf: { ...meta.kdf, salt: encode(salt) }, cipher: { ...meta.cipher, iv: encode(iv) }, ciphertext: encode(new Uint8Array(encrypted)) };
}

/** @param {any} envelope @param {string} passphrase */
export async function decryptCloudBackupEnvelope(envelope, passphrase) {
    if (!isCloudBackupEnvelope(envelope)) throw new TypeError("云端备份格式无效");
    if (envelope.version !== CLOUD_BACKUP_ENVELOPE_VERSION) throw new TypeError("不支持的云端备份版本，请升级 JHS 后再恢复");
    const meta = header(envelope.kdf?.iterations);
    if (envelope.kdf.name !== meta.kdf.name || envelope.cipher?.name !== meta.cipher.name) throw new TypeError("云端备份算法无效");
    checkCloudPassphrase(passphrase);
    try {
        const salt = decode(envelope.kdf.salt, 16), iv = decode(envelope.cipher.iv, 12);
        const bytes = decode(envelope.ciphertext);
        const key = await derive(passphrase, salt, meta.kdf.iterations);
        const plain = await crypto.subtle.decrypt({ name: meta.cipher.name, iv, additionalData: encoder.encode(JSON.stringify(meta)) }, key, bytes);
        const result = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain));
        if (result && typeof result === "object" && !Array.isArray(result)) return result;
    } catch { /* Do not expose crypto or JSON errors. */ }
    throw new Error("备份口令错误或文件已损坏");
}
