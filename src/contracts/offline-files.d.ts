export interface OfflineFile {
    readonly index: number;
    readonly name: string;
    readonly size: number;
    readonly recommended: boolean;
}

export interface OfflineSelection {
    readonly infoHash: string;
    readonly files: readonly OfflineFile[];
    readonly indices: readonly number[];
}
