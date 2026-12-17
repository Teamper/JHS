// @ts-check
import { JhsError, isAbortError, throwIfAborted } from "../core/jhs-error.js";

/** @typedef {{source:string,profile?:string,run:()=>Promise<any>,eligible?:()=>Promise<boolean>,accept?:(value:any)=>boolean,stop?:(error:unknown)=>boolean}} Attempt */
/** @typedef {{until:number, probing:boolean, failures:number, malformed:number}} State */

/** @param {()=>number} [now] */
export function createCapabilityFallback(now = Date.now) {
    /** @type {Map<string, State>} */
    const states = new Map();
    /** @param {string} key */
    function state(key) {
        const item = states.get(key) ?? { until: 0, probing: false, failures: 0, malformed: 0 };
        states.set(key, item);
        return item;
    }

    /** @param {string} capability @param {Attempt[]} providers
     * @param {{signal?:AbortSignal,onResult?:(source:string,health:any)=>void,combine?:(first:unknown,last:unknown,attempts:any[])=>unknown}} [options] */
    async function execute(capability, providers, { signal, onResult, combine } = {}) {
        const attempts = [];
        let firstError, value;
        let hasResult = false;
        for (const provider of providers) {
            throwIfAborted(signal);
            const { source, profile = "" } = provider;
            const key = source + ":" + profile;
            const global = state(key), local = state(key + ":" + capability);
            const gates = [global, local];
            if (gates.some(item => item.probing || item.until > now())) {
                if (!hasResult) firstError ??= new JhsError("CIRCUIT_OPEN", "服务暂不可用，请稍后再试", { source });
                attempts.push({ source, code: "CIRCUIT_OPEN", reason: undefined, status: undefined });
                onResult?.(source, { lastCode: "CIRCUIT_OPEN", consecutiveFailures: local.failures, cooldownUntil: Math.max(global.until, local.until) });
                continue;
            }
            const probes = gates.filter(item => item.until);
            for (const item of probes) item.probing = true;
            try {
                if (provider.eligible && !await provider.eligible()) continue;
                throwIfAborted(signal);
                value = await provider.run();
                throwIfAborted(signal);
                for (const item of probes) item.until = 0;
                local.failures = local.malformed = 0;
                if (provider.accept && !provider.accept(value)) {
                    hasResult = true;
                    continue;
                }
                onResult?.(source, { consecutiveFailures: 0, cooldownUntil: 0 });
                return value;
            } catch (error) {
                throwIfAborted(signal);
                if (isAbortError(error)) throw error;
                const code = error instanceof JhsError ? error.code : "ERROR";
                const details = error instanceof JhsError ? error.details : null;
                const reason = details?.reason;
                attempts.push({ source, code, reason, status: details?.status });
                local.failures++;
                for (const item of probes) item.until = 0;
                const exempt = ["AUTH_REQUIRED", "VIP_REQUIRED", "NOT_FOUND"].includes(code);
                local.malformed = !exempt && (reason === "malformed" || code === "PARSE_ERROR") ? local.malformed + 1 : 0;
                if (!exempt && (reason === "upgrade-required" || reason === "protocol-rejected")) global.until = now() + 300000;
                else if (code === "RATE_LIMITED") local.until = now() + 30000;
                else if (local.malformed >= 3) local.until = now() + 300000;
                onResult?.(source, { lastCode: code, consecutiveFailures: local.failures, cooldownUntil: Math.max(global.until, local.until) });
                if (firstError && combine) throw combine(firstError, error, attempts);
                if (provider.stop?.(error)) throw error;
                firstError = error;
            } finally {
                for (const item of probes) item.probing = false;
                throwIfAborted(signal);
            }
        }
        if (firstError) throw firstError;
        return value;
    }
    /** @param {string} [capability] */
    function reset(capability) {
        if (!capability) return states.clear();
        for (const key of states.keys()) if (key.endsWith(":" + capability)) states.delete(key);
    }
    return { execute, reset, resetCooldown: reset };
}
