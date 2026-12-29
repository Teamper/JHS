import type { SyncRecoveryFile } from "./webdav-sync.js";

/** A round-scoped client. Writes are immutable and confirmed by a verified read and listing. */
export interface SnapshotTransport {
    ensureFolder(name: string): Promise<void>;
    listSyncFiles(): Promise<SyncRecoveryFile[]>;
    readSyncFile(name: string, missingOK?: boolean): Promise<string | null>;
    writeSyncFile(name: string, content: string): Promise<void>;
    deleteSyncFile(name: string, replicaId: string): Promise<void>;
    verifyAccount?(): Promise<void>;
}
