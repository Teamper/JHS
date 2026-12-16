// @ts-check
import { JhsError, throwIfAborted } from "../../core/jhs-error.js";
import { appId, movieData, rows } from "./business-data.js";

/** @param {import("./business-data.js").AppClient} client */
export function createJavDbAppLibrary(client) {
    return {
        /** @param {string} movieId @param {{scope?:any}} [options] */
        async movieState(movieId, { scope } = {}) {
            const { review } = await movieData(client, movieId, scope);
            return review?.status === "want_watch" ? "want" : review?.status === "watched" ? "watched" : null;
        },
        /** @param {string} movieId @param {{scope?:any}} [options] */
        async memberships(movieId, { scope } = {}) {
            const data = await client.request("/v1/lists/simple", { movie_id: appId(movieId) }, { scope, auth: true });
            return rows(data, "lists").map(item => ({
                id: appId(item.id), name: String(item.name ?? ""), checked: item.has_movie === true,
            }));
        },
        /** @param {{movieId:string,listId:string,checked:boolean,revision?:string|null}} input @param {{scope?:any}} [options] */
        async setMembership({ movieId, listId, checked, revision }, { scope } = {}) {
            if (typeof checked !== "boolean") throw new JhsError("INVALID_RESPONSE", "清单操作无效");
            throwIfAborted(scope?.signal);
            await client.request("/v1/lists/" + appId(listId) + "/movie_actions", {
                movie_id: appId(movieId), name: checked ? "add" : "remove",
            }, { scope, auth: true, revision, method: "POST" });
        },
        /** @param {{movieId:string,status:"want"|"watched",checked:boolean,revision?:string|null}} input @param {{scope?:any}} [options] */
        async setState({ movieId, status, checked, revision }, { scope } = {}) {
            if (!["want", "watched"].includes(status) || typeof checked !== "boolean") throw new JhsError("UNSUPPORTED", "影片标记无效");
            throwIfAborted(scope?.signal);
            const path = "/v1/movies/" + appId(movieId) + "/reviews";
            const target = status === "want" ? "want_watch" : "watched";
            const { review } = await movieData(client, movieId, scope);
            if (checked) {
                if (review?.status === target) return;
                await client.request(path, { status: target, score: Number(review?.score) || 0, content: String(review?.content || "") }, { scope, auth: true, revision, method: "POST" });
                return;
            }
            if (!review || review.status !== target) return;
            if (review.content || Number(review.score) > 0) throw new JhsError("UNSUPPORTED", "本片已有评分或短评，请到原站确认后再取消标记");
            if (!/^[1-9]\d*$/.test(String(review.id)) || !Number.isSafeInteger(Number(review.id))) {
                throw new JhsError("INVALID_RESPONSE", "JavDB 标记 ID 无效");
            }
            await client.request(path + "/" + appId(review.id), {}, { scope, auth: true, revision, method: "DELETE" });
        },
    };
}
