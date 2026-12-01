import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { FieldType } from "./field-type.js";
const STAR_LIFETIME_MS = 24 * 60 * 60 * 1000;
const CACHE_DIR_MODE = 0o700;
const CACHE_FILE_MODE = 0o600;
/**
 * In-memory metadata cache for long-lived processes or tests.
 */
export class MemoryMetadataCache {
    projectFields = new Map();
    fieldCatalogue = new Map();
    starIds = new Map();
    now;
    constructor(options) {
        this.now = options?.now ?? Date.now;
    }
    getProjectFields(target) {
        const held = this.projectFields.get(target);
        if (!held || held.length === 0) {
            return null;
        }
        return held.map((f) => ({
            ...f,
            type: new FieldType(f.type.valueType, f.type.multi),
        }));
    }
    setProjectFields(target, fields) {
        if (fields.length === 0) {
            return;
        }
        this.projectFields.set(target, fields.map((f) => ({
            ...f,
            type: new FieldType(f.type.valueType, f.type.multi),
        })));
    }
    getFieldCatalogue(target) {
        const held = this.fieldCatalogue.get(target);
        if (!held || held.length === 0) {
            return null;
        }
        return held.map((f) => ({ ...f }));
    }
    setFieldCatalogue(target, catalogue) {
        if (catalogue.length === 0) {
            return;
        }
        this.fieldCatalogue.set(target, catalogue.map((f) => ({ ...f })));
    }
    getStarId(target) {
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
    setStarId(target, id) {
        this.starIds.set(target, { id, storedAt: this.now() });
    }
    clear() {
        this.projectFields.clear();
        this.fieldCatalogue.clear();
        this.starIds.clear();
    }
}
/**
 * On-disk metadata cache scoped to `(address, token)` via SHA-256 directory hash.
 *
 * Uses `0700` directory mode and `0600` file mode with atomic writes (temp file +
 * chmod + rename). Never writes the token into any file or filename.
 * Unreadable or unwritable cache paths degrade silently to cache misses.
 */
export class FileMetadataCache {
    directory;
    now;
    constructor(options) {
        if (options.dir === "") {
            this.directory = "";
        }
        else {
            const loginHash = createHash("sha256")
                .update(`${options.address}\x00${options.token}`)
                .digest("hex");
            this.directory = join(options.dir, loginHash);
        }
        this.now = options.now ?? Date.now;
    }
    filePath(target) {
        if (this.directory === "") {
            return "";
        }
        const sum = createHash("sha256").update(target).digest("hex");
        return join(this.directory, sum);
    }
    async readArray(target) {
        const path = this.filePath(target);
        if (path === "") {
            return null;
        }
        try {
            const raw = await readFile(path, "utf8");
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed) || parsed.length === 0) {
                return null;
            }
            return parsed;
        }
        catch {
            return null;
        }
    }
    async writeJson(target, data) {
        const path = this.filePath(target);
        if (path === "") {
            return;
        }
        const tmpName = join(this.directory, `.metadata-${randomBytes(8).toString("hex")}`);
        try {
            await mkdir(this.directory, { recursive: true, mode: CACHE_DIR_MODE });
            try {
                await chmod(this.directory, CACHE_DIR_MODE);
            }
            catch {
                // Ignore if chmod fails on exotic filesystems; write still attempts 0600.
            }
            await writeFile(tmpName, JSON.stringify(data), { mode: CACHE_FILE_MODE });
            await chmod(tmpName, CACHE_FILE_MODE);
            await rename(tmpName, path);
        }
        catch {
            await rm(tmpName, { force: true }).catch(() => { });
        }
    }
    async getProjectFields(target) {
        const held = await this.readArray(target);
        if (!held) {
            return null;
        }
        const out = [];
        for (const f of held) {
            if (typeof f !== "object" ||
                f === null ||
                typeof f.id !== "string" ||
                typeof f.name !== "string" ||
                typeof f.localizedName !== "string" ||
                typeof f.valueType !== "string" ||
                typeof f.isMultiValue !== "boolean") {
                return null;
            }
            out.push({
                id: f.id,
                name: f.name,
                localizedName: f.localizedName,
                type: new FieldType(f.valueType, f.isMultiValue),
                canBeEmpty: Boolean(f.canBeEmpty),
            });
        }
        return out;
    }
    async setProjectFields(target, fields) {
        const payload = fields.map((f) => ({
            id: f.id,
            name: f.name,
            localizedName: f.localizedName,
            valueType: f.type.valueType,
            isMultiValue: f.type.multi,
            canBeEmpty: f.canBeEmpty,
        }));
        await this.writeJson(target, payload);
    }
    async getFieldCatalogue(target) {
        const held = await this.readArray(target);
        if (!held) {
            return null;
        }
        const out = [];
        for (const f of held) {
            if (typeof f !== "object" ||
                f === null ||
                typeof f.name !== "string" ||
                typeof f.localizedName !== "string") {
                return null;
            }
            out.push({ name: f.name, localizedName: f.localizedName });
        }
        return out;
    }
    async setFieldCatalogue(target, catalogue) {
        const payload = catalogue.map((f) => ({
            name: f.name,
            localizedName: f.localizedName,
        }));
        await this.writeJson(target, payload);
    }
    async getStarId(target) {
        const path = this.filePath(target);
        if (path === "") {
            return null;
        }
        try {
            const info = await stat(path);
            if (this.now() - info.mtimeMs > STAR_LIFETIME_MS) {
                return null;
            }
        }
        catch {
            return null;
        }
        const held = await this.readArray(target);
        if (!held || held.length !== 1 || typeof held[0]?.id !== "string") {
            return null;
        }
        return held[0].id;
    }
    async setStarId(target, id) {
        const payload = [{ id }];
        await this.writeJson(target, payload);
    }
}
export class NoopMetadataCache {
    getProjectFields() {
        return null;
    }
    setProjectFields() { }
    getFieldCatalogue() {
        return null;
    }
    setFieldCatalogue() { }
    getStarId() {
        return null;
    }
    setStarId() { }
}
//# sourceMappingURL=cache.js.map