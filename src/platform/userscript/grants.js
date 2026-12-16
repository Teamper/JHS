// @ts-check

export function readUserscriptGrants() {
    // Some managers expose grants only inside the script wrapper.
    return {
        GM_info: typeof GM_info === "undefined" ? undefined : GM_info,
        GM_xmlhttpRequest: typeof GM_xmlhttpRequest === "function" ? GM_xmlhttpRequest : undefined,
        GM_getValue: typeof GM_getValue === "function" ? GM_getValue : undefined,
        GM_setValue: typeof GM_setValue === "function" ? GM_setValue : undefined,
        GM_deleteValue: typeof GM_deleteValue === "function" ? GM_deleteValue : undefined,
        GM_listValues: typeof GM_listValues === "function" ? GM_listValues : undefined,
        GM_addValueChangeListener: typeof GM_addValueChangeListener === "function" ? GM_addValueChangeListener : undefined,
        GM_removeValueChangeListener: typeof GM_removeValueChangeListener === "function" ? GM_removeValueChangeListener : undefined,
    };
}
