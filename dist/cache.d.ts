import { FieldType } from "./field-type.js";
/**
 * Custom field binding on a YouTrack project.
 * `id` is the binding ID (`ProjectCustomField.id`), not the global field ID.
 */
export interface ProjectField {
    readonly id: string;
    readonly name: string;
    readonly localizedName: string;
    readonly type: FieldType;
    readonly canBeEmpty: boolean;
}
/**
 * Entry in the instance-wide custom field catalogue (`GET /api/admin/customFieldSettings/customFields`).
 */
export interface CatalogueField {
    readonly name: string;
    readonly localizedName: string;
}
/**
 * Cache interface for project metadata, instance custom field catalogue, and
 * the current user's star tag ID.
 *
 * The cache confirms and never refuses: any discrepancy with the server is
 * treated as a cache miss and re-read from YouTrack.
 */
export interface MetadataCache {
    getProjectFields(target: string): Promise<ProjectField[] | null> | ProjectField[] | null;
    setProjectFields(target: string, fields: readonly ProjectField[]): Promise<void> | void;
    getFieldCatalogue(target: string): Promise<CatalogueField[] | null> | CatalogueField[] | null;
    setFieldCatalogue(target: string, catalogue: readonly CatalogueField[]): Promise<void> | void;
    getStarId(target: string): Promise<string | null> | string | null;
    setStarId(target: string, id: string): Promise<void> | void;
}
/**
 * In-memory metadata cache for long-lived processes or tests.
 */
export declare class MemoryMetadataCache implements MetadataCache {
    private readonly projectFields;
    private readonly fieldCatalogue;
    private readonly starIds;
    private readonly now;
    constructor(options?: {
        now?: () => number;
    });
    getProjectFields(target: string): ProjectField[] | null;
    setProjectFields(target: string, fields: readonly ProjectField[]): void;
    getFieldCatalogue(target: string): CatalogueField[] | null;
    setFieldCatalogue(target: string, catalogue: readonly CatalogueField[]): void;
    getStarId(target: string): string | null;
    setStarId(target: string, id: string): void;
    clear(): void;
}
export interface FileMetadataCacheOptions {
    readonly dir: string;
    readonly address: string;
    readonly token: string;
    readonly now?: () => number;
}
/**
 * On-disk metadata cache scoped to `(address, token)` via SHA-256 directory hash.
 *
 * Uses `0700` directory mode and `0600` file mode with atomic writes (temp file +
 * chmod + rename). Never writes the token into any file or filename.
 * Unreadable or unwritable cache paths degrade silently to cache misses.
 */
export declare class FileMetadataCache implements MetadataCache {
    readonly directory: string;
    private readonly now;
    constructor(options: FileMetadataCacheOptions);
    private filePath;
    private readArray;
    private writeJson;
    getProjectFields(target: string): Promise<ProjectField[] | null>;
    setProjectFields(target: string, fields: readonly ProjectField[]): Promise<void>;
    getFieldCatalogue(target: string): Promise<CatalogueField[] | null>;
    setFieldCatalogue(target: string, catalogue: readonly CatalogueField[]): Promise<void>;
    getStarId(target: string): Promise<string | null>;
    setStarId(target: string, id: string): Promise<void>;
}
export declare class NoopMetadataCache implements MetadataCache {
    getProjectFields(): null;
    setProjectFields(): void;
    getFieldCatalogue(): null;
    setFieldCatalogue(): void;
    getStarId(): null;
    setStarId(): void;
}
//# sourceMappingURL=cache.d.ts.map