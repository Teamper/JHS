export interface FileRequest {
    order?: "newest";
    verifyAfterRename?: boolean;
    scope?: unknown;
    offset?: number;
    limit?: number;
    force?: boolean;
    verify?: boolean;
    verifyFileId?: string;
}

export interface UploadFile {
    accountId: string;
    folderId: string;
    filename: string;
    bytes: ArrayBuffer;
}

export type UploadPurpose = "subtitle" | "sync" | "backup" | "movie-nfo" | "movie-poster" | "movie-fanart";

export interface SmallFileUpload extends UploadFile {
    purpose: UploadPurpose;
}

interface FilePage<T> {
    items: readonly T[];
    nextOffset: number;
    hasMore: boolean;
    total: number | null;
}

interface VideoFile {
    fileId: string | null;
    folderId: string;
    videoId: string;
    name: string;
    size: number;
    createTime: string;
    isVideo: boolean;
}

export interface DirectoryEntry {
    pickCode?: string;
    directoryId?: string;
    fileId: string;
    folderId: string;
    name: string;
    size: number;
    sha1: string;
    isFolder: boolean;
    isVideo?: boolean;
    conflictingParent?: boolean;
}

export interface SyncRequest {
    scope?: any;
    accountId: string;
    assertCurrent: () => Promise<void>;
}

export interface CloudFileProvider {
    syncDirectory?(options: SyncRequest): Promise<string>;
    syncEntries?(folder: string, options: SyncRequest): Promise<DirectoryEntry[]>;
    downloadSnapshot?(entry: DirectoryEntry, options: SyncRequest): Promise<string>;
    pruneSnapshot?(entry: DirectoryEntry, replicaId: string, options: SyncRequest): Promise<void>;
    searchFiles(keyword: string, options: FileRequest): Promise<readonly VideoFile[]>;
    searchFilePage(keyword: string, options: FileRequest): Promise<FilePage<VideoFile> & { scanned: number }>;
    getTaskFileDetails?(fileId: string, options: FileRequest): Promise<{
        parentId: string | null, accountId: string | null, video: { fileId: string, name: string, size: number } | null
    } | null>;
    getTaskFileParent?(fileId: string, options: FileRequest): Promise<string | null>;
    confirmFileAccount(files: { fileId: string, name: string }[], options: FileRequest & { expectedAccountId?: string }): Promise<{ accountId: string }>;
    listDirectory(folderId: string, options: FileRequest): Promise<FilePage<DirectoryEntry> & { directoryId?: string, parentId?: string, directoryName?: string }>;
    uploadSmallFile?(file: SmallFileUpload, options: FileRequest & { onMutationDispatch?: () => void, beforeDispatch?: () => Promise<void> }): Promise<{ success: boolean, fileId: string }>;
    uploadSubtitle(file: UploadFile, options: FileRequest & { onMutationDispatch?: () => void, beforeDispatch?: () => Promise<void> }): Promise<{ success: boolean, fileId: string }>;
    renameFile(fileId: string, newName: string, options: FileRequest & { expectedAccountId?: string, expectedName?: string, canRename?: () => boolean }): Promise<{ success: boolean, accountId: string }>;
}
