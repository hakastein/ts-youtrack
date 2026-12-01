import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { FieldType, type ValueType } from "./field-type.js";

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

const STAR_LIFETIME_MS = 24 * 60 * 60 * 1000;
const CACHE_DIR_MODE = 0o700;
const CACHE_FILE_MODE = 0o600;

interface CachedProjectFieldJson {
  id: string;
  name: string;
  localizedName: string;
  valueType: string;
  isMultiValue: boolean;
  canBeEmpty: boolean;
}

interface CachedCatalogueFieldJson {
  name: string;
  localizedName: string;
}

interface CachedStarJson {
  id: string;
}

/**
 * In-memory metadata cache for long-lived processes or tests.
 */
export class MemoryMetadataCache implements MetadataCache {
  private readonly projectFields = new Map<string, ProjectField[]>();
  private readonly fieldCatalogue = new Map<string, CatalogueField[]>();
  private readonly starIds = new Map<string, { id: string; storedAt: number }>();
  private readonly now: () => number;

  constructor(options?: { now?: () => number }) {
    this.now = options?.now ?? Date.now;
  }

  getProjectFields(target: string): ProjectField[] | null {
    const held = this.projectFields.get(target);
    if (!held || held.length === 0) {
      return null;
    }
    return held.map((f) => ({
      ...f,
      type: new FieldType(f.type.valueType, f.type.multi),
    }));
  }

  setProjectFields(target: string, fields: readonly ProjectField[]): void {
    if (fields.length === 0) {
      return;
    }
    this.projectFields.set(
      target,
      fields.map((f) => ({
        ...f,
        type: new FieldType(f.type.valueType, f.type.multi),
      })),
    );
  }

  getFieldCatalogue(target: string): CatalogueField[] | null {
    const held = this.fieldCatalogue.get(target);
    if (!held || held.length === 0) {
      return null;
    }
    return held.map((f) => ({ ...f }));
  }

  setFieldCatalogue(target: string, catalogue: readonly CatalogueField[]): void {
    if (catalogue.length === 0) {
      return;
    }
    this.fieldCatalogue.set(
      target,
      catalogue.map((f) => ({ ...f })),
    );
  }

  getStarId(target: string): string | null {
    const entry = this.starIds.get(target);
    if (!entry) {
      return null;
    }
    if (this.now() - entry.storedAt > STAR_LIFETIME_MS) {
      this.starIds.delete(target);
      return null;
    }
    return entry.id;
  }

  setStarId(target: string, id: string): void {
    this.starIds.set(target, { id, storedAt: this.now() });
  }

  clear(): void {
    this.projectFields.clear();
    this.fieldCatalogue.clear();
    this.starIds.clear();
  }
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
export class FileMetadataCache implements MetadataCache {
  readonly directory: string;
  private readonly now: () => number;

  constructor(options: FileMetadataCacheOptions) {
    if (options.dir === "") {
      this.directory = "";
    } else {
      const loginHash = createHash("sha256")
        .update(`${options.address}\x00${options.token}`)
        .digest("hex");
      this.directory = join(options.dir, loginHash);
    }
    this.now = options.now ?? Date.now;
  }

  private filePath(target: string): string {
    if (this.directory === "") {
      return "";
    }
    const sum = createHash("sha256").update(target).digest("hex");
    return join(this.directory, sum);
  }

  private async readArray<T>(target: string): Promise<T[] | null> {
    const path = this.filePath(target);
    if (path === "") {
      return null;
    }
    try {
      const raw = await readFile(path, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        return null;
      }
      return parsed as T[];
    } catch {
      return null;
    }
  }

  private async writeJson(target: string, data: unknown): Promise<void> {
    const path = this.filePath(target);
    if (path === "") {
      return;
    }
    const tmpName = join(this.directory, `.metadata-${randomBytes(8).toString("hex")}`);
    try {
      await mkdir(this.directory, { recursive: true, mode: CACHE_DIR_MODE });
      try {
        await chmod(this.directory, CACHE_DIR_MODE);
      } catch {
        // Ignore if chmod fails on exotic filesystems; write still attempts 0600.
      }
      await writeFile(tmpName, JSON.stringify(data), { mode: CACHE_FILE_MODE });
      await chmod(tmpName, CACHE_FILE_MODE);
      await rename(tmpName, path);
    } catch {
      await rm(tmpName, { force: true }).catch(() => {});
    }
  }

  async getProjectFields(target: string): Promise<ProjectField[] | null> {
    const held = await this.readArray<CachedProjectFieldJson>(target);
    if (!held) {
      return null;
    }
    const out: ProjectField[] = [];
    for (const f of held) {
      if (
        typeof f !== "object" ||
        f === null ||
        typeof f.id !== "string" ||
        typeof f.name !== "string" ||
        typeof f.localizedName !== "string" ||
        typeof f.valueType !== "string" ||
        typeof f.isMultiValue !== "boolean"
      ) {
        return null;
      }
      out.push({
        id: f.id,
        name: f.name,
        localizedName: f.localizedName,
        type: new FieldType(f.valueType as ValueType, f.isMultiValue),
        canBeEmpty: Boolean(f.canBeEmpty),
      });
    }
    return out;
  }

  async setProjectFields(target: string, fields: readonly ProjectField[]): Promise<void> {
    const payload: CachedProjectFieldJson[] = fields.map((f) => ({
      id: f.id,
      name: f.name,
      localizedName: f.localizedName,
      valueType: f.type.valueType,
      isMultiValue: f.type.multi,
      canBeEmpty: f.canBeEmpty,
    }));
    await this.writeJson(target, payload);
  }

  async getFieldCatalogue(target: string): Promise<CatalogueField[] | null> {
    const held = await this.readArray<CachedCatalogueFieldJson>(target);
    if (!held) {
      return null;
    }
    const out: CatalogueField[] = [];
    for (const f of held) {
      if (
        typeof f !== "object" ||
        f === null ||
        typeof f.name !== "string" ||
        typeof f.localizedName !== "string"
      ) {
        return null;
      }
      out.push({ name: f.name, localizedName: f.localizedName });
    }
    return out;
  }

  async setFieldCatalogue(target: string, catalogue: readonly CatalogueField[]): Promise<void> {
    const payload: CachedCatalogueFieldJson[] = catalogue.map((f) => ({
      name: f.name,
      localizedName: f.localizedName,
    }));
    await this.writeJson(target, payload);
  }

  async getStarId(target: string): Promise<string | null> {
    const path = this.filePath(target);
    if (path === "") {
      return null;
    }
    try {
      const info = await stat(path);
      if (this.now() - info.mtimeMs > STAR_LIFETIME_MS) {
        return null;
      }
    } catch {
      return null;
    }
    const held = await this.readArray<CachedStarJson>(target);
    if (!held || held.length !== 1 || typeof held[0]?.id !== "string") {
      return null;
    }
    return held[0].id;
  }

  async setStarId(target: string, id: string): Promise<void> {
    const payload: CachedStarJson[] = [{ id }];
    await this.writeJson(target, payload);
  }
}

export class NoopMetadataCache implements MetadataCache {
  getProjectFields(): null {
    return null;
  }
  setProjectFields(): void {}
  getFieldCatalogue(): null {
    return null;
  }
  setFieldCatalogue(): void {}
  getStarId(): null {
    return null;
  }
  setStarId(): void {}
}
