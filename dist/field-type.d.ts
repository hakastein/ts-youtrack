/**
 * All 14 custom field value types modelled by ts-youtrack, matching YouTrack's `fieldType.valueType`.
 */
export type ValueType = "enum" | "state" | "version" | "build" | "ownedField" | "user" | "group" | "period" | "text" | "date" | "date and time" | "integer" | "float" | "string";
export declare const ValueTypes: {
    readonly Enum: "enum";
    readonly State: "state";
    readonly Version: "version";
    readonly Build: "build";
    readonly OwnedField: "ownedField";
    readonly User: "user";
    readonly Group: "group";
    readonly Period: "period";
    readonly Text: "text";
    readonly Date: "date";
    readonly DateTime: "date and time";
    readonly Integer: "integer";
    readonly Float: "float";
    readonly String: "string";
};
/**
 * One value of a custom field read from YouTrack.
 */
export interface FieldValue {
    readonly id: string;
    readonly text: string;
    readonly localizedName: string;
}
/**
 * A value encoded for writing to YouTrack: `body` goes under `value` in JSON,
 * and `key` is the canonical value key used for post-write verification.
 */
export interface EncodedValue {
    readonly body: unknown;
    readonly key: string;
}
export declare function unmodelledTypeMessage(type: {
    valueType: string;
    multi: boolean;
}): string;
/**
 * Returns the distinct object member names used as value keys across all modelled field types:
 * `["name", "login", "minutes", "text"]`.
 */
export declare function allValueKeys(): string[];
/**
 * Formats minutes as an ISO 8601 duration in hours and minutes (e.g. `PT1H30M`, `PT0M`).
 */
export declare function formatDurationMinutes(minutes: number): string;
/**
 * Computes noon UTC in milliseconds for a calendar date (`YYYY-MM-DD`).
 * Noon UTC falls on the same calendar day in every timezone from UTC-12 to UTC+11:59.
 */
export declare function noonUtcMillis(year: number, month: number, day: number): number;
/**
 * Formats epoch milliseconds as an ISO 8601 UTC string (dropping `.000` or trailing fractional zeros,
 * matching Go's `time.RFC3339Nano` at millisecond resolution).
 */
export declare function formatMomentUtc(milliseconds: number): string;
/**
 * Formats epoch milliseconds as a UTC calendar day `YYYY-MM-DD`.
 */
export declare function formatDayUtc(milliseconds: number): string;
/**
 * Parses a strict calendar day `YYYY-MM-DD` and returns `{ year, month, day }`, or null if invalid.
 */
export declare function parseStrictDateOnly(text: string): {
    year: number;
    month: number;
    day: number;
} | null;
/**
 * Parses a strict RFC3339 timestamp with explicit offset.
 */
export declare function parseStrictRfc3339(text: string): {
    millis: number;
    subMillisecond: boolean;
    offsetMinutes: number;
    utcYear: number;
    utcMonth: number;
    utcDay: number;
    utcHour: number;
    utcMinute: number;
    utcSecond: number;
    utcMs: number;
} | null;
export declare function formatShortestFloat(n: number): string;
/**
 * Represents a YouTrack custom field type (`fieldType.valueType` + `fieldType.isMultiValue`).
 *
 * Models all 20 valid `(valueType, multi)` pairs across the 14 value types.
 */
export declare class FieldType {
    readonly valueType: ValueType | (string & {});
    readonly multi: boolean;
    constructor(valueType: ValueType | (string & {}), multi?: boolean);
    toString(): string;
    /**
     * Returns true if this `(valueType, multi)` pair is one of the 20 modelled types.
     */
    known(): boolean;
    /**
     * Returns the `$type` class name sent when writing a custom field of this type
     * (e.g. `SingleEnumIssueCustomField`), or `""` if unknown.
     */
    className(): string;
    /**
     * Returns true if this field type has a bundle of values (`enum`, `state`, `version`, `build`, `ownedField`).
     */
    hasBundle(): boolean;
    /**
     * Returns the object member name used as value key (`name`, `login`, `minutes`, `text`),
     * or `""` for scalar types.
     */
    valueKey(): string;
    /**
     * Returns true if YouTrack resolves values by name/login case-insensitively and corrects casing.
     */
    named(): boolean;
    /**
     * Compares a written value key against a value key held by the server
     * (case-insensitive for named types, exact for others).
     */
    same(written: string, held: string): boolean;
    /**
     * Encodes a textual value key into the JSON payload for writing and canonical verification key.
     * Throws `YouTrackError("upstream_invalid")` for unknown field types and `YouTrackError("bad_usage")`
     * for invalid values.
     */
    encode(text: string): EncodedValue;
    /**
     * Internal encode returning either `{ encoded }` or `{ reason }` without throwing for `bad_usage`.
     * @internal
     */
    encodeRaw(text: string): {
        encoded?: EncodedValue;
        reason?: string;
        unmodelled?: boolean;
    };
    /**
     * Decodes one JSON value returned by YouTrack into a `FieldValue`.
     * `present` is false when the value key member is `null`.
     * Throws `YouTrackError("upstream_invalid")` on unknown types or malformed values.
     */
    readValue(item: unknown): {
        value: FieldValue;
        present: boolean;
    };
    /**
     * Internal reader returning a reason string on failure.
     * @internal
     */
    readRaw(item: unknown): {
        value?: FieldValue;
        present: boolean;
        reason?: string;
    };
}
export declare function fieldType(valueType: ValueType | (string & {}), multi?: boolean): FieldType;
//# sourceMappingURL=field-type.d.ts.map