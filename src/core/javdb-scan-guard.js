// @ts-check
import { JhsError } from "./jhs-error.js";

/** A restriction page can be delivered as HTTP 200 instead of an actor list.
 * @param {unknown} body */
export function assertJavDbScanAllowed(body) {
    if (typeof body !== "string" || !/(?:临时停用|臨時停用|异常采集|異常採集)/.test(body)) return;
    const text = body.replace(/<[^>]*>/g, "").replace(/\s+/g, "");
    if (!/(?:帐|账|帳)[号號]已被(?:临时|臨時)停用|(?:异常采集|異常採集)(?:行为|行為)/.test(text)) return;
    const match = text.match(/(\d{4}-\d\d-\d\d)(\d\d:\d\d)[（(]UTC\+08:00[）)]/);
    const resumeAt = match && Date.parse(match[1] + "T" + match[2] + ":00+08:00");
    throw new JhsError("RATE_LIMITED", "JavDB 已限制访问，停止检测", {
        source: "javdb-host", details: resumeAt && resumeAt > Date.now() ? { resumeAt } : {},
    });
}
