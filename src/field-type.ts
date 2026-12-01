import { YouTrackError, quote } from "./errors.js";
import {
  STRING_FIELD_REWRITES,
  equalFold,
  rewrittenReason,
} from "./validation.js";

/**
 * All 14 custom field value types modelled by ts-youtrack, matching YouTrack's `fieldType.valueType`.
 */
export type ValueType =
  | "enum"
  | "state"
  | "version"
  | "build"
  | "ownedField"
  | "user"
  | "group"
  | "period"
  | "text"
  | "date"
  | "date and time"
  | "integer"
  | "float"
  | "string";

export const ValueTypes = {
  Enum: "enum",
  State: "state",
  Version: "version",
  Build: "build",
  OwnedField: "ownedField",
  User: "user",
  Group: "group",
  Period: "period",
  Text: "text",
  Date: "date",
  DateTime: "date and time",
  Integer: "integer",
  Float: "float",
  String: "string",
} as const satisfies Record<string, ValueType>;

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

type ValueForm = "string" | "text" | "duration" | "day" | "moment" | "integer" | "float";

interface FieldKind {
  readonly valueType: ValueType;
  readonly multi: boolean;
  readonly className: string;
  readonly member: string;
  readonly form: ValueForm;
  readonly bundle: boolean;
}

const FIELD_KINDS: readonly FieldKind[] = [
  { valueType: "enum", multi: false, className: "SingleEnumIssueCustomField", member: "name", form: "string", bundle: true },
  { valueType: "enum", multi: true, className: "MultiEnumIssueCustomField", member: "name", form: "string", bundle: true },
  { valueType: "state", multi: false, className: "StateIssueCustomField", member: "name", form: "string", bundle: true },
  { valueType: "version", multi: false, className: "SingleVersionIssueCustomField", member: "name", form: "string", bundle: true },
  { valueType: "version", multi: true, className: "MultiVersionIssueCustomField", member: "name", form: "string", bundle: true },
  { valueType: "build", multi: false, className: "SingleBuildIssueCustomField", member: "name", form: "string", bundle: true },
  { valueType: "build", multi: true, className: "MultiBuildIssueCustomField", member: "name", form: "string", bundle: true },
  { valueType: "ownedField", multi: false, className: "SingleOwnedIssueCustomField", member: "name", form: "string", bundle: true },
  { valueType: "ownedField", multi: true, className: "MultiOwnedIssueCustomField", member: "name", form: "string", bundle: true },
  { valueType: "user", multi: false, className: "SingleUserIssueCustomField", member: "login", form: "string", bundle: false },
  { valueType: "user", multi: true, className: "MultiUserIssueCustomField", member: "login", form: "string", bundle: false },
  { valueType: "group", multi: false, className: "SingleGroupIssueCustomField", member: "name", form: "string", bundle: false },
  { valueType: "group", multi: true, className: "MultiGroupIssueCustomField", member: "name", form: "string", bundle: false },
  { valueType: "period", multi: false, className: "PeriodIssueCustomField", member: "minutes", form: "duration", bundle: false },
  { valueType: "text", multi: false, className: "TextIssueCustomField", member: "text", form: "text", bundle: false },
  { valueType: "date", multi: false, className: "DateIssueCustomField", member: "", form: "day", bundle: false },
  { valueType: "date and time", multi: false, className: "SimpleIssueCustomField", member: "", form: "moment", bundle: false },
  { valueType: "integer", multi: false, className: "SimpleIssueCustomField", member: "", form: "integer", bundle: false },
  { valueType: "float", multi: false, className: "SimpleIssueCustomField", member: "", form: "float", bundle: false },
  { valueType: "string", multi: false, className: "SimpleIssueCustomField", member: "", form: "string", bundle: false },
];

const MAX_INT32 = 2147483647;
const MIN_INT32 = -2147483648;
const PAST_MAX_INT32 = MAX_INT32 + 1;

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const RFC3339_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/;
const STRICT_INT_RE = /^-?(?:0|[1-9][0-9]*)$/;
const STRICT_JSON_NUMBER_RE = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;

function findKind(valueType: string, multi: boolean): FieldKind | undefined {
  return FIELD_KINDS.find((k) => k.valueType === valueType && k.multi === multi);
}

function isNamedKind(k: FieldKind): boolean {
  return k.member !== "" && k.form === "string";
}

export function unmodelledTypeMessage(type: { valueType: string; multi: boolean }): string {
  return (
    `valueType ${quote(type.valueType)} with isMultiValue ${type.multi} is not one of the twenty ` +
    `custom-field types the module models`
  );
}

/**
 * Returns the distinct object member names used as value keys across all modelled field types:
 * `["name", "login", "minutes", "text"]`.
 */
export function allValueKeys(): string[] {
  const keys: string[] = [];
  for (const k of FIELD_KINDS) {
    if (k.member !== "" && !keys.includes(k.member)) {
      keys.push(k.member);
    }
  }
  return keys;
}

/**
 * Formats minutes as an ISO 8601 duration in hours and minutes (e.g. `PT1H30M`, `PT0M`).
 */
export function formatDurationMinutes(minutes: number): string {
  let written = "";
  const hours = Math.trunc(minutes / 60);
  if (hours !== 0) {
    written += `${hours}H`;
  }
  const rest = minutes % 60;
  if (rest !== 0) {
    written += `${rest}M`;
  }
  if (written === "") {
    written = "0M";
  }
  return `PT${written}`;
}

/**
 * Computes noon UTC in milliseconds for a calendar date (`YYYY-MM-DD`).
 * Noon UTC falls on the same calendar day in every timezone from UTC-12 to UTC+11:59.
 */
export function noonUtcMillis(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day, 12, 0, 0, 0);
}

/**
 * Formats epoch milliseconds as an ISO 8601 UTC string (dropping `.000` or trailing fractional zeros,
 * matching Go's `time.RFC3339Nano` at millisecond resolution).
 */
export function formatMomentUtc(milliseconds: number): string {
  const iso = new Date(milliseconds).toISOString();
  // `toISOString()` always ends in `.sssZ`. Strip trailing zeros (and dot if `.000`).
  return iso.replace(/(\.\d*?)0+Z$/, "$1Z").replace(/\.Z$/, "Z");
}

/**
 * Formats epoch milliseconds as a UTC calendar day `YYYY-MM-DD`.
 */
export function formatDayUtc(milliseconds: number): string {
  return new Date(milliseconds).toISOString().slice(0, 10);
}

/**
 * Parses a strict calendar day `YYYY-MM-DD` and returns `{ year, month, day }`, or null if invalid.
 */
export function parseStrictDateOnly(
  text: string,
): { year: number; month: number; day: number } | null {
  const m = DATE_ONLY_RE.exec(text);
  if (!m) {
    return null;
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

/**
 * Parses a strict RFC3339 timestamp with explicit offset.
 */
export function parseStrictRfc3339(text: string): {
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
} | null {
  const m = RFC3339_RE.exec(text);
  if (!m) {
    return null;
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const frac = m[7] ?? "";
  const zulu = m[8];
  const sign = m[9];
  const offH = m[10] ? Number(m[10]) : 0;
  const offM = m[11] ? Number(m[11]) : 0;

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  if (hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  if (!zulu && (offH > 23 || offM > 59)) {
    return null;
  }
  // Check calendar day validity (e.g., reject Feb 30).
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  let ms = 0;
  let subMillisecond = false;
  if (frac.length > 0) {
    const firstThree = frac.slice(0, 3).padEnd(3, "0");
    ms = Number(firstThree);
    if (frac.length > 3 && /[1-9]/.test(frac.slice(3))) {
      subMillisecond = true;
    }
  }

  const offsetMinutes = zulu ? 0 : (sign === "-" ? -1 : 1) * (offH * 60 + offM);
  const millis =
    Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMinutes * 60_000;
  const utc = new Date(millis);
  return {
    millis,
    subMillisecond,
    offsetMinutes,
    utcYear: utc.getUTCFullYear(),
    utcMonth: utc.getUTCMonth() + 1,
    utcDay: utc.getUTCDate(),
    utcHour: utc.getUTCHours(),
    utcMinute: utc.getUTCMinutes(),
    utcSecond: utc.getUTCSeconds(),
    utcMs: utc.getUTCMilliseconds(),
  };
}

function countBefore(
  text: string,
  mark: string,
): { count: number; rest: string; given: boolean; ok: boolean } {
  const idx = text.indexOf(mark);
  if (idx < 0) {
    return { count: 0, rest: text, given: false, ok: true };
  }
  const before = text.slice(0, idx);
  const after = text.slice(idx + 1);
  if (before === "") {
    return { count: 0, rest: "", given: false, ok: false };
  }
  let count = 0;
  for (let i = 0; i < before.length; i++) {
    const ch = before.charCodeAt(i);
    if (ch < 0x30 || ch > 0x39) {
      return { count: 0, rest: "", given: false, ok: false };
    }
    count = Math.min(count * 10 + (ch - 0x30), PAST_MAX_INT32);
  }
  return { count, rest: after, given: true, ok: true };
}

function parsePeriodMinutes(text: string): { minutes: number; ok: boolean } {
  if (!text.startsWith("PT")) {
    return { minutes: 0, ok: false };
  }
  let rest = text.slice(2);
  const h = countBefore(rest, "H");
  if (!h.ok) {
    return { minutes: 0, ok: false };
  }
  rest = h.rest;
  const m = countBefore(rest, "M");
  if (!m.ok || m.rest !== "" || (!h.given && !m.given)) {
    return { minutes: 0, ok: false };
  }
  return { minutes: Math.min(h.count * 60, PAST_MAX_INT32) + m.count, ok: true };
}

function emptyValueReason(k: FieldKind): string {
  const leftAlone =
    "; a write empties a field outright when it is asked to, and leaves a field the call does not " +
    "name as it stands";
  if (k.valueType === "string" || k.valueType === "text") {
    return (
      `YouTrack keeps a ${k.valueType} field it is given nothing for as holding nothing at all` +
      leftAlone
    );
  }
  if (isNamedKind(k)) {
    return (
      `a value of a ${k.valueType} field is a name, and no value is named by nothing` + leftAlone
    );
  }
  return `no value of a ${k.valueType} field is empty` + leftAlone;
}

function isTrimmedByYouTrack(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  if (cp >= 0x1c && cp <= 0x1f) {
    return true;
  }
  // Matches Unicode White_Space (same set as Go unicode.IsSpace: \t \n \v \f \r ' ' U+0085 U+00A0 and Zs/Zl/Zp).
  return /^\s$/u.test(ch) || cp === 0x85;
}

function encodeKind(k: FieldKind, text: string): { encoded?: EncodedValue; reason?: string } {
  if (text === "") {
    return { reason: emptyValueReason(k) };
  }
  switch (k.form) {
    case "duration": {
      const parsed = parsePeriodMinutes(text);
      if (!parsed.ok) {
        return {
          reason:
            "a period is written in hours and minutes, as in PT1H30M, PT90M or PT0M: a day of " +
            "YouTrack is the working day of the instance, and a second is no part of what a period field holds",
        };
      }
      if (parsed.minutes > MAX_INT32) {
        return { reason: `a period field holds at most ${MAX_INT32} minutes` };
      }
      return {
        encoded: {
          body: { minutes: parsed.minutes },
          key: formatDurationMinutes(parsed.minutes),
        },
      };
    }
    case "day": {
      const parsed = parseStrictDateOnly(text);
      if (!parsed) {
        return { reason: "a date field holds a day, written as in 2026-09-16" };
      }
      return {
        encoded: {
          body: noonUtcMillis(parsed.year, parsed.month, parsed.day),
          key: text,
        },
      };
    }
    case "moment": {
      const parsed = parseStrictRfc3339(text);
      if (!parsed) {
        return {
          reason:
            "a date and time field holds a moment, written as in 2026-08-31T03:00:00.123+03:00, " +
            "with the offset from UTC on it",
        };
      }
      if (parsed.subMillisecond) {
        return {
          reason:
            "YouTrack keeps a moment to the millisecond, and this one is written finer than that",
        };
      }
      return {
        encoded: {
          body: parsed.millis,
          key: formatMomentUtc(parsed.millis),
        },
      };
    }
    case "integer": {
      if (!STRICT_INT_RE.test(text)) {
        return {
          reason: `an integer field holds a whole number between ${MIN_INT32} and ${MAX_INT32}`,
        };
      }
      const n = Number(text);
      if (!Number.isSafeInteger(n) || n < MIN_INT32 || n > MAX_INT32) {
        return {
          reason: `an integer field holds a whole number between ${MIN_INT32} and ${MAX_INT32}`,
        };
      }
      const normalized = n === 0 ? 0 : n;
      return { encoded: { body: normalized, key: String(normalized) } };
    }
    case "float": {
      if (!STRICT_JSON_NUMBER_RE.test(text)) {
        return {
          reason:
            "a float field holds a number written the way JSON writes one, as in 1.5, -0.25 or 1e3",
        };
      }
      const n = Number(text);
      if (!Number.isFinite(n)) {
        return {
          reason:
            "a float field holds a finite number, and this one is past the largest one there is",
        };
      }
      return { encoded: { body: n, key: formatShortestFloat(n) } };
    }
    case "text": {
      const reason = rewrittenReason("the value", text);
      if (reason !== "") {
        return { reason };
      }
      return { encoded: { body: { text }, key: text } };
    }
    case "string": {
      if (k.member === "") {
        const reason = rewrittenReason("the value", text, STRING_FIELD_REWRITES);
        if (reason !== "") {
          return { reason };
        }
        const chars = Array.from(text);
        if (
          chars.length > 0 &&
          (isTrimmedByYouTrack(chars[0]!) || isTrimmedByYouTrack(chars[chars.length - 1]!))
        ) {
          return {
            reason:
              "YouTrack trims the spaces off a string, so it would keep less than what was written",
          };
        }
        return { encoded: { body: text, key: text } };
      }
      return { encoded: { body: { [k.member]: text }, key: text } };
    }
  }
}

export function formatShortestFloat(n: number): string {
  if (Object.is(n, -0)) {
    return "-0";
  }
  return String(n);
}

function shapeLabel(k: FieldKind): string {
  switch (k.form) {
    case "duration":
      return "a whole number of minutes";
    case "day":
    case "moment":
      return "a whole number of milliseconds since the epoch";
    case "integer":
    case "float":
      return "a number";
    default:
      return "text";
  }
}

function readOptionalText(value: unknown): { text: string; ok: boolean } {
  if (typeof value === "string") {
    return { text: value, ok: true };
  }
  if (value === null || value === undefined) {
    return { text: "", ok: true };
  }
  return { text: "", ok: false };
}

function readKeyText(k: FieldKind, held: unknown): { text: string; ok: boolean } {
  switch (k.form) {
    case "duration":
      if (typeof held === "number" && Number.isSafeInteger(held)) {
        return { text: formatDurationMinutes(held), ok: true };
      }
      return { text: "", ok: false };
    case "day":
      if (typeof held === "number" && Number.isSafeInteger(held)) {
        return { text: formatDayUtc(held), ok: true };
      }
      return { text: "", ok: false };
    case "moment":
      if (typeof held === "number" && Number.isSafeInteger(held)) {
        return { text: formatMomentUtc(held), ok: true };
      }
      return { text: "", ok: false };
    case "integer":
      if (typeof held === "number" && Number.isSafeInteger(held)) {
        return { text: String(held), ok: true };
      }
      return { text: "", ok: false };
    case "float":
      if (typeof held === "number" && Number.isFinite(held)) {
        return { text: formatShortestFloat(held), ok: true };
      }
      return { text: "", ok: false };
    default:
      if (typeof held === "string") {
        return { text: held, ok: true };
      }
      return { text: "", ok: false };
  }
}

/**
 * Represents a YouTrack custom field type (`fieldType.valueType` + `fieldType.isMultiValue`).
 *
 * Models all 20 valid `(valueType, multi)` pairs across the 14 value types.
 */
export class FieldType {
  readonly valueType: ValueType | (string & {});
  readonly multi: boolean;

  constructor(valueType: ValueType | (string & {}), multi = false) {
    this.valueType = valueType;
    this.multi = multi;
  }

  toString(): string {
    return this.multi ? `${this.valueType} of many` : this.valueType;
  }

  /**
   * Returns true if this `(valueType, multi)` pair is one of the 20 modelled types.
   */
  known(): boolean {
    return findKind(this.valueType, this.multi) !== undefined;
  }

  /**
   * Returns the `$type` class name sent when writing a custom field of this type
   * (e.g. `SingleEnumIssueCustomField`), or `""` if unknown.
   */
  className(): string {
    return findKind(this.valueType, this.multi)?.className ?? "";
  }

  /**
   * Returns true if this field type has a bundle of values (`enum`, `state`, `version`, `build`, `ownedField`).
   */
  hasBundle(): boolean {
    return findKind(this.valueType, this.multi)?.bundle ?? false;
  }

  /**
   * Returns the object member name used as value key (`name`, `login`, `minutes`, `text`),
   * or `""` for scalar types.
   */
  valueKey(): string {
    return findKind(this.valueType, this.multi)?.member ?? "";
  }

  /**
   * Returns true if YouTrack resolves values by name/login case-insensitively and corrects casing.
   */
  named(): boolean {
    const k = findKind(this.valueType, this.multi);
    return k !== undefined && isNamedKind(k);
  }

  /**
   * Compares a written value key against a value key held by the server
   * (case-insensitive for named types, exact for others).
   */
  same(written: string, held: string): boolean {
    if (this.named()) {
      return equalFold(written, held);
    }
    return written === held;
  }

  /**
   * Encodes a textual value key into the JSON payload for writing and canonical verification key.
   * Throws `YouTrackError("upstream_invalid")` for unknown field types and `YouTrackError("bad_usage")`
   * for invalid values.
   */
  encode(text: string): EncodedValue {
    const k = findKind(this.valueType, this.multi);
    if (!k) {
      throw new YouTrackError(
        "upstream_invalid",
        `value ${quote(text)} is written into a field of the type ${unmodelledTypeMessage(this)}`,
      );
    }
    const res = encodeKind(k, text);
    if (res.reason !== undefined) {
      throw new YouTrackError("bad_usage", `value ${quote(text)}: ${res.reason}`);
    }
    return res.encoded!;
  }

  /**
   * Internal encode returning either `{ encoded }` or `{ reason }` without throwing for `bad_usage`.
   * @internal
   */
  encodeRaw(text: string): { encoded?: EncodedValue; reason?: string; unmodelled?: boolean } {
    const k = findKind(this.valueType, this.multi);
    if (!k) {
      return { unmodelled: true };
    }
    return encodeKind(k, text);
  }

  /**
   * Decodes one JSON value returned by YouTrack into a `FieldValue`.
   * `present` is false when the value key member is `null`.
   * Throws `YouTrackError("upstream_invalid")` on unknown types or malformed values.
   */
  readValue(item: unknown): { value: FieldValue; present: boolean } {
    const res = this.readRaw(item);
    if (res.reason !== undefined) {
      throw new YouTrackError("upstream_invalid", res.reason);
    }
    return { value: res.value!, present: res.present };
  }

  /**
   * Internal reader returning a reason string on failure.
   * @internal
   */
  readRaw(item: unknown): { value?: FieldValue; present: boolean; reason?: string } {
    const k = findKind(this.valueType, this.multi);
    if (!k) {
      return { present: false, reason: `the value is of a field of the type ${unmodelledTypeMessage(this)}` };
    }
    let held: unknown = item;
    let id = "";
    let localizedName = "";
    if (k.member !== "") {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        return {
          present: false,
          reason: `the value holds no ${k.member}, which is what a field of its type is named by`,
        };
      }
      const obj = item as Record<string, unknown>;
      if (!(k.member in obj)) {
        return {
          present: false,
          reason: `the value holds no ${k.member}, which is what a field of its type is named by`,
        };
      }
      const inside = obj[k.member];
      if (inside === null) {
        return { value: { id: "", text: "", localizedName: "" }, present: false };
      }
      held = inside;
      if (isNamedKind(k)) {
        const parsedId = readOptionalText(obj["id"]);
        const parsedLoc = readOptionalText(obj["localizedName"]);
        if (!parsedId.ok || !parsedLoc.ok) {
          return {
            present: false,
            reason: "the id or the translation of the value is neither text nor null",
          };
        }
        id = parsedId.text;
        localizedName = parsedLoc.text;
      }
    }
    const parsedKey = readKeyText(k, held);
    if (!parsedKey.ok) {
      const what = k.member !== "" ? `the ${k.member} of the value` : "the value";
      return { present: false, reason: `${what} is not ${shapeLabel(k)}` };
    }
    return {
      value: { id, text: parsedKey.text, localizedName },
      present: true,
    };
  }
}

export function fieldType(valueType: ValueType | (string & {}), multi = false): FieldType {
  return new FieldType(valueType, multi);
}
