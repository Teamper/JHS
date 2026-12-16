// @ts-check
import { CREDENTIAL_KEYS } from "./credential-service.js";

/** @param {{storage: unknown, credential: import("./credential-service.js").CredentialService}} dependencies */
export function createJavDbAppCredentialService({ credential }) {
    const key = CREDENTIAL_KEYS.javdbToken;
    return {
        async session() {
            const { value, revision } = await credential.readEntry(key);
            return { token: value.replace(/^Bearer\s+/i, "").trim(), revision };
        },
        async read() {
            return (await credential.get(key)).replace(/^Bearer\s+/i, "").trim();
        },
        /** @param {string} token @param {() => void} assertActive */
        async save(token, assertActive) {
            await credential.set(key, token, { assertActive });
        },
        clear: () => credential.remove(key),
        /** @param {{id:string,secret:string}} device @param {()=>void} assertActive */
        async saveDevice(device, assertActive) {
            await credential.set(CREDENTIAL_KEYS.javdbDeviceSession, JSON.stringify(device), { assertActive });
        },
        async device() {
            const value = await credential.get(CREDENTIAL_KEYS.javdbDeviceSession);
            if (!value) return null;
            try {
                const { id, secret } = JSON.parse(value);
                if (typeof id === "string" && id && typeof secret === "string" && secret) return { id, secret };
            } catch { /* Discard unusable local device records. */ }
            return null;
        },
    };
}
