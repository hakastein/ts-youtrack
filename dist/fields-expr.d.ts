/**
 * Parsed node in a YouTrack `fields=` expression.
 */
export interface RequestedField {
    name: string;
    children?: RequestedField[];
    quoted?: boolean;
    bare?: boolean;
    fromCaller?: boolean;
}
/**
 * Validates that `key` conforms to module key grammar: ASCII letters, digits, `_`, and `$`,
 * not starting with a digit, and not a YAML 1.1 bool/null word.
 */
export declare function checkKey(key: string): void;
export declare function fieldPath(parents: readonly string[], name: string): string;
export declare function formatFieldName(field: RequestedField): string;
/**
 * Formats parsed `RequestedField[]` back into a YouTrack `fields=` query expression.
 */
export declare function formatFields(fields: readonly RequestedField[]): string;
export declare function cloneFields(fields: readonly RequestedField[] | undefined): RequestedField[] | undefined;
export declare function mergeField(fields: RequestedField[], field: RequestedField): RequestedField[];
export declare function withFields(requested: readonly RequestedField[], ...extra: RequestedField[]): RequestedField[];
export declare function findFieldPath(name: string, requested: readonly RequestedField[], parents?: readonly string[]): string | null;
export interface ParseFieldsOptions {
    /**
     * When true, allows double-quoted field names and arbitrary Unicode names
     * directly under top-level `customFields(...)` (used for Issue expressions).
     */
    readonly allowQuotedCustomFields?: boolean;
    /**
     * Internal: treat parsed fields as module-supplied rather than caller-supplied.
     */
    readonly fromCaller?: boolean;
}
/**
 * Parses and validates a YouTrack `fields=` expression.
 *
 * Supports nested parentheses (`attachments(name,url)`), deduplicates/merges
 * repeated keys, rejects empty expressions, rejects `base64Content`, validates
 * key grammar (`checkKey`), and supports quoted/Unicode names directly under
 * top-level `customFields(...)` when `allowQuotedCustomFields` is enabled.
 */
export declare function parseFields(expression: string, options?: ParseFieldsOptions): RequestedField[];
export declare function ownFields(expression: string): RequestedField[];
//# sourceMappingURL=fields-expr.d.ts.map