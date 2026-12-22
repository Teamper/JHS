// Legacy userscript globals retained only for compatibility modules during the v6.5 migration.
declare const $: any;
declare const md5: (value: string) => string;
declare const GM_info: { scriptHandler?: string; version?: string };
declare const GM_xmlhttpRequest: (options: Record<string, any>) => { abort?: () => void } | void;
declare const GM_getValue: (key: string, fallback?: unknown) => unknown;
declare const GM_setValue: (key: string, value: unknown) => void;
declare const GM_deleteValue: (key: string) => void;
declare const GM_listValues: () => string[];
declare const GM_addValueChangeListener: (key: string, callback: (name: string, oldValue: unknown, newValue: unknown, remote: boolean) => void) => unknown;
declare const GM_removeValueChangeListener: (id: unknown) => void;
declare const GM_openInTab: (url: string, options?: Record<string, unknown>) => unknown;
declare const unsafeWindow: Window & Record<string, any>;
declare const isDetailPage: boolean;
declare const isListPage: boolean;

interface Window {
    isDetailPage: boolean;
    isListPage: boolean;
}
declare const __JHS_SYNC_WORKER_SOURCE__: string;
declare const __JHS_VERSION__: string;
