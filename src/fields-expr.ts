import { YouTrackError, quote } from "./errors.js";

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

const ASCII_NAME_BYTE_RE = /^[a-zA-Z0-9_$]+$/;
const UNICODE_NAME_CHAR_RE = /^[\p{L}\p{M}\p{N}_$]$/u;
const YAML_BOOL_OR_NULL = new Set([
  "",
  "null",
  "true",
  "false",
  "yes",
  "no",
  "on",
  "off",
  "y",
  "n",
]);

const FILE_CONTENT_KEY = "base64Content";
const FILE_CONTENT_MESSAGE =
  "is the file itself, which the module does not download; the url of an attachment is " +
  "a signed link, and whoever holds it fetches the file with any client";

/**
 * Validates that `key` conforms to module key grammar: ASCII letters, digits, `_`, and `$`,
 * not starting with a digit, and not a YAML 1.1 bool/null word.
 */
export function checkKey(key: string): void {
  if (!ASCII_NAME_BYTE_RE.test(key)) {
    if (key === "") {
      throw new YouTrackError("bad_usage", `the key ${quote(key)} reads as a bool or null`);
    }
    throw new YouTrackError(
      "bad_usage",
      `the key ${quote(key)} holds more than ASCII letters, digits, _ and $`,
    );
  }
  const first = key.charCodeAt(0);
  if (first >= 0x30 && first <= 0x39) {
    throw new YouTrackError("bad_usage", `the key ${quote(key)} starts with a digit`);
  }
  if (YAML_BOOL_OR_NULL.has(key.toLowerCase())) {
    throw new YouTrackError("bad_usage", `the key ${quote(key)} reads as a bool or null`);
  }
}

export function fieldPath(parents: readonly string[], name: string): string {
  const parts = [...parents, name];
  return parts.join("(") + ")".repeat(parents.length);
}

export function formatFieldName(field: RequestedField): string {
  if (!field.quoted) {
    return field.name;
  }
  const escaped = field.name.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${escaped}"`;
}

/**
 * Formats parsed `RequestedField[]` back into a YouTrack `fields=` query expression.
 */
export function formatFields(fields: readonly RequestedField[]): string {
  return fields
    .map((f) => {
      const name = formatFieldName(f);
      if (f.children === undefined) {
        return name;
      }
      return `${name}(${formatFields(f.children)})`;
    })
    .join(",");
}

export function cloneFields(fields: readonly RequestedField[] | undefined): RequestedField[] | undefined {
  if (fields === undefined) {
    return undefined;
  }
  return fields.map((f) => ({
    ...f,
    ...(f.children !== undefined ? { children: cloneFields(f.children) } : {}),
  }));
}

export function mergeField(
  fields: RequestedField[],
  field: RequestedField,
): RequestedField[] {
  for (let i = 0; i < fields.length; i++) {
    const existing = fields[i]!;
    if (existing.name === field.name) {
      if (field.children !== undefined) {
        let mergedChildren = existing.children ? [...existing.children] : [];
        for (const child of field.children) {
          mergedChildren = mergeField(mergedChildren, child);
        }
        existing.children = mergedChildren;
      }
      existing.bare = field.bare;
      existing.fromCaller = Boolean(existing.fromCaller || field.fromCaller);
      return fields;
    }
  }
  return [...fields, field];
}

export function withFields(
  requested: readonly RequestedField[],
  ...extra: RequestedField[]
): RequestedField[] {
  let asked = cloneFields(requested) ?? [];
  for (const field of extra) {
    asked = mergeField(asked, cloneFields([field])![0]!);
  }
  return asked;
}

export function findFieldPath(
  name: string,
  requested: readonly RequestedField[],
  parents: readonly string[] = [],
): string | null {
  for (const field of requested) {
    if (field.name === name && !field.quoted) {
      return fieldPath(parents, field.name);
    }
    if (field.children) {
      const found = findFieldPath(name, field.children, [...parents, field.name]);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
}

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

class FieldsReader {
  private readonly text: string;
  private readonly allowQuoted: boolean;
  private readonly fromCaller: boolean;
  private at = 0;

  constructor(text: string, allowQuoted: boolean, fromCaller: boolean) {
    this.text = text;
    this.allowQuoted = allowQuoted;
    this.fromCaller = fromCaller;
  }

  readAll(): RequestedField[] {
    this.skipSpace();
    if (this.at >= this.text.length) {
      throw new YouTrackError(
        "bad_usage",
        "the fields expression is empty, and every field to read is named in it",
      );
    }
    const fields = this.readList();
    this.skipSpace();
    if (this.at < this.text.length) {
      throw this.unexpected();
    }
    return fields;
  }

  private readList(): RequestedField[] {
    let fields: RequestedField[] = [];
    for (;;) {
      const item = this.readItem();
      fields = mergeField(fields, item);
      if (!this.take(",")) {
        return fields;
      }
    }
  }

  private readItem(): RequestedField {
    const field = this.readItemName();
    if (!this.take("(")) {
      field.bare = true;
      return field;
    }
    const children = this.readList();
    if (!this.take(")")) {
      throw this.unexpected();
    }
    field.children = children;
    return field;
  }

  private readItemName(): RequestedField {
    this.skipSpace();
    if (this.allowQuoted && this.at < this.text.length && this.text[this.at] === '"') {
      return this.readQuotedName();
    }
    const start = this.at;
    while (this.at < this.text.length) {
      const cp = this.text.codePointAt(this.at)!;
      const ch = String.fromCodePoint(cp);
      if (!isNameChar(cp, ch)) {
        break;
      }
      this.at += ch.length;
    }
    if (this.at === start) {
      throw this.unexpected();
    }
    return { name: this.text.slice(start, this.at), fromCaller: this.fromCaller };
  }

  private readQuotedName(): RequestedField {
    this.at++; // skip opening "
    let name = "";
    while (this.at < this.text.length) {
      const ch = this.text[this.at]!;
      if (ch === '"') {
        if (name.length === 0) {
          throw this.unexpected();
        }
        this.at++;
        return { name, quoted: true, fromCaller: this.fromCaller };
      }
      if (ch === "\\") {
        this.at++;
        if (
          this.at >= this.text.length ||
          (this.text[this.at] !== '"' && this.text[this.at] !== "\\")
        ) {
          throw this.unexpected();
        }
        name += this.text[this.at]!;
      } else {
        name += ch;
      }
      this.at++;
    }
    throw this.unexpected();
  }

  private take(ch: string): boolean {
    this.skipSpace();
    if (this.at < this.text.length && this.text[this.at] === ch) {
      this.at++;
      return true;
    }
    return false;
  }

  private skipSpace(): void {
    while (this.at < this.text.length && (this.text[this.at] === " " || this.text[this.at] === "\t")) {
      this.at++;
    }
  }

  private unexpected(): YouTrackError {
    let found = "end";
    if (this.at < this.text.length) {
      const cp = this.text.codePointAt(this.at)!;
      found = quote(String.fromCodePoint(cp));
    }
    const col = Array.from(this.text.slice(0, this.at)).length + 1;
    return new YouTrackError(
      "bad_usage",
      `fields ${quote(this.text)}: unexpected ${found} at column ${col}`,
    );
  }
}

function isNameChar(cp: number, ch: string): boolean {
  if (cp < 0x80) {
    return (
      (cp >= 0x61 && cp <= 0x7a) ||
      (cp >= 0x41 && cp <= 0x5a) ||
      (cp >= 0x30 && cp <= 0x39) ||
      cp === 0x5f || // _
      cp === 0x24 // $
    );
  }
  return UNICODE_NAME_CHAR_RE.test(ch);
}

/**
 * Parses and validates a YouTrack `fields=` expression.
 *
 * Supports nested parentheses (`attachments(name,url)`), deduplicates/merges
 * repeated keys, rejects empty expressions, rejects `base64Content`, validates
 * key grammar (`checkKey`), and supports quoted/Unicode names directly under
 * top-level `customFields(...)` when `allowQuotedCustomFields` is enabled.
 */
export function parseFields(
  expression: string,
  options: ParseFieldsOptions = {},
): RequestedField[] {
  const allowQuoted = options.allowQuotedCustomFields ?? false;
  const fromCaller = options.fromCaller ?? true;
  const requested = new FieldsReader(expression, allowQuoted, fromCaller).readAll();

  const fileContentPath = findFieldPath(FILE_CONTENT_KEY, requested);
  if (fileContentPath !== null) {
    throw new YouTrackError(
      "bad_usage",
      `fields ${quote(expression)}: ${fileContentPath} ${FILE_CONTENT_MESSAGE}`,
    );
  }

  const ownCustomFields = allowQuoted
    ? requested.find((f) => f.name === "customFields" && !f.quoted)
    : undefined;

  const validateKeys = (
    fields: readonly RequestedField[],
    parents: readonly string[],
    insideOwnCustomFields: boolean,
  ): void => {
    for (const field of fields) {
      const written = formatFieldName(field);
      if (field.quoted && !insideOwnCustomFields) {
        throw new YouTrackError(
          "bad_usage",
          `fields ${quote(expression)}: ${fieldPath(parents, written)} is a name in double quotes, ` +
            "which is how a custom field of the issue is named, and such a name stands only under customFields of the issue asked for",
        );
      }
      if (!field.quoted && !insideOwnCustomFields) {
        try {
          checkKey(field.name);
        } catch (err) {
          const reason = err instanceof YouTrackError ? err.message.replace(/^bad_usage: /, "") : String(err);
          throw new YouTrackError(
            "bad_usage",
            `fields ${quote(expression)}: ${fieldPath(parents, field.name)} cannot be printed: ${reason}`,
          );
        }
      }
      if (insideOwnCustomFields && field.children !== undefined) {
        throw new YouTrackError(
          "bad_usage",
          `fields ${quote(expression)}: ${fieldPath(["customFields"], written)} names a custom field of the issue, ` +
            "which is printed as the one value it holds, so no name stands under it",
        );
      }
      const isOwn = field === ownCustomFields;
      if (isOwn && field.bare) {
        field.children = undefined;
      }
      if (field.children !== undefined) {
        validateKeys(field.children, [...parents, written], isOwn);
      }
    }
  };

  validateKeys(requested, [], false);
  return requested;
}

export function ownFields(expression: string): RequestedField[] {
  return parseFields(expression, { allowQuotedCustomFields: false, fromCaller: false });
}
