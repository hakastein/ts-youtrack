import { YouTrackError, type ErrorDetails } from "./errors.js";
import { FieldType, type FieldValue } from "./field-type.js";
import { type RequestedField } from "./fields-expr.js";
import { ALL_RECORDS_WINDOW, type NormalizedPage, type PageResult, type QueryWindow } from "./page.js";
import { decodedSent, type DecodedResponse } from "./transport.js";
import { type OwnerKind } from "./validation.js";
export declare function isPlainObject(value: unknown): value is Record<string, unknown>;
export declare function memberOf(value: unknown, key: string): unknown;
export declare function readOptionalText(value: unknown): {
    text: string;
    ok: boolean;
};
export declare function parseSafeInt(value: unknown): {
    value: number;
    ok: boolean;
};
export declare function readReadableIdAt(decoded: DecodedResponse, holder: Record<string, unknown>, kind: OwnerKind, what: string): string;
export declare function readReadableId(decoded: DecodedResponse, kind: OwnerKind, what: string): string;
export declare function responseId(decoded: DecodedResponse, key: string): string | null;
export interface Mismatch {
    readonly field: string;
    readonly expected: unknown;
    readonly actual: unknown;
}
export declare function textMismatch(wrong: Mismatch[], field: string, sent: string, actual: unknown): void;
export declare function emptyMismatch(wrong: Mismatch[], field: string, actual: unknown): void;
export declare function emptyObjectMismatch(wrong: Mismatch[], field: string, actual: unknown, shownBy: string): void;
export declare function throwIfMismatch(decoded: DecodedResponse, wrong: readonly Mismatch[], identity?: ErrorDetails): void;
export declare function resolveInstanceUrlField(decoded: DecodedResponse, atPath: string, value: unknown): string | null;
export declare function formatDurationNode(decoded: DecodedResponse, value: unknown): string;
export declare function formatInstantNode(decoded: DecodedResponse, key: string, value: unknown): string;
export interface ProjectHooks {
    readonly onField?: (field: RequestedField, value: unknown, parents: readonly string[]) => unknown | typeof USE_DEFAULT;
}
export declare const USE_DEFAULT: unique symbol;
/**
 * Projects a raw JSON object returned by YouTrack into a clean plain object
 * matching the caller's `requested` fields expression order and normalizing
 * timestamps, durations, and instance-relative URLs.
 */
export declare function projectObject(decoded: DecodedResponse, requested: readonly RequestedField[], obj: Record<string, unknown>, hooks?: ProjectHooks, parents?: readonly string[]): Record<string, unknown>;
export declare function checkMoreThanAsked(decoded: DecodedResponse, plural: string, limit: number, top: number): void;
export declare function fetchPageList<T>(options: {
    plural: string;
    page: NormalizedPage;
    fetchWindow: (w: QueryWindow) => Promise<DecodedResponse>;
    mapItem: (decoded: DecodedResponse, raw: Record<string, unknown>) => T;
    countTotal?: () => Promise<number | null>;
    fetchAllIds?: () => Promise<DecodedResponse>;
}): Promise<PageResult<T>>;
export { ALL_RECORDS_WINDOW };
export interface FieldInfo {
    readonly name: string;
    readonly localizedName: string;
    readonly kind?: FieldType;
}
export declare function findFieldMatches(name: string, catalogue: readonly FieldInfo[]): number[];
export declare function canonicalNames(catalogue: readonly FieldInfo[]): string[];
export declare function nearestFieldNames(asked: string, catalogue: readonly FieldInfo[]): string[];
export declare function matchUniqueName(name: string, catalogue: readonly FieldInfo[]): number;
export declare class FieldNameResolver {
    private readonly catalogue;
    private readonly reported;
    readonly unknown: Array<{
        field: string;
        nearest: string[];
    }>;
    readonly ambiguous: Array<{
        field: string;
        candidates: string[];
    }>;
    constructor(catalogue: readonly FieldInfo[]);
    place(name: string, written?: string): number;
    resolveRequestedFields(asked: readonly RequestedField[]): RequestedField[];
    get isResolved(): boolean;
    buildError(requestStr: string | undefined, againstKey: string, againstValue: string, amongLabel: string): YouTrackError | null;
}
export declare function fieldTypeRequested(): RequestedField;
export declare function fieldInfoRequested(): RequestedField;
export declare function customFieldsRequested(translated: boolean, includeValueMeta?: boolean): RequestedField[];
export declare function readFieldTypeObj(field: unknown): {
    type: FieldType;
    ok: boolean;
};
export declare function readFieldNamesObj(field: unknown): {
    name: string;
    localizedName: string;
    ok: boolean;
};
export declare function readFieldInfoObj(obj: unknown): {
    name: string;
    localizedName: string;
    type: FieldType;
    ok: boolean;
};
export interface ParsedIssueCustomField {
    readonly name: string;
    readonly localizedName: string;
    readonly type: FieldType;
    readonly value: unknown;
    readonly ordinal: number;
    readonly binding: string;
}
export declare function compareIssueCustomFields(a: ParsedIssueCustomField, b: ParsedIssueCustomField): number;
export declare function readIssueCustomFields(decoded: DecodedResponse, raw: unknown): ParsedIssueCustomField[];
export declare function extractCustomFieldValues(decoded: DecodedResponse, f: ParsedIssueCustomField): {
    values: FieldValue[];
    rawItems: unknown[];
};
export declare function formatCustomFieldProjectedValue(decoded: DecodedResponse, f: ParsedIssueCustomField): {
    value: unknown;
    present: boolean;
};
export declare function projectCustomFields(decoded: DecodedResponse, asked: RequestedField, raw: unknown): Record<string, unknown>;
export declare function formatFieldsForError(requested: readonly RequestedField[]): string;
export { decodedSent };
//# sourceMappingURL=normalize.d.ts.map