// @ts-check
import { JhsError, throwIfAborted } from "../../core/jhs-error.js";

/** @typedef {{request(path:string, params:Record<string,any>, options:{scope?:any,auth?:boolean,allowAuthFallback?:boolean,revision?:string|null,method?:"GET"|"POST"|"DELETE"}):Promise<any>}} AppClient */
/** @typedef {{scope?:any,page?:number,limit?:number}} ReadOptions */

/** @param {unknown} value */
export function appId(value) {
    if (!(typeof value === "string" || Number.isSafeInteger(value)) || !/^[\w-]+$/.test(String(value))) {
        throw new JhsError("INVALID_URL", "JavDB ID 无效");
    }
    return String(value);
}

/** @param {unknown} value */
export function imageUrl(value) {
    if (typeof value !== "string" || !URL.canParse(value)) return null;
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
}

/** @param {any} data @param {string} key @returns {Record<string,any>[]} */
export function rows(data, key) {
    const items = data?.[key];
    if (!Array.isArray(items) || items.some(item => !item || typeof item !== "object" || Array.isArray(item))) {
        throw new JhsError("PARSE_ERROR", "未识别 JavDB 数据：" + key);
    }
    return items;
}

/** @param {AppClient} client @param {string} id @param {any} scope */
export async function movieData(client, id, scope) {
    const data = await client.request("/v4/movies/" + appId(id), {}, { auth: true, scope });
    throwIfAborted(scope?.signal);
    const movie = data?.movie ?? data;
    if (!movie || (movie.id != null && appId(movie.id) !== String(id))) {
        throw new JhsError("INVALID_RESPONSE", "JavDB 影片信息不一致");
    }
    return movie;
}
