import { YouTrackError, quote } from "./errors.js";

const ARTICLE_MARKER = "A";

export type OwnerKind = "issue" | "article";

export interface Owner {
  readonly kind: OwnerKind;
  readonly id: string;
}

export type IssueId = string;
export type ArticleId = string;
export type OwnerInput = Owner | string;

export interface CharReplacement {
  readonly codePoint: number;
  readonly into: string;
}

export const FIND_BY_LOGIN_OR_NAME =
  "a search of the users by what their login or full name begins with finds the one meant";

const PROJECT_CODE_RE = /^\p{L}[\p{L}\p{N}_]*$/u;
const DIGITS_RE = /^[0-9]+$/;
const INTERNAL_ID_RE = /^[0-9]+-[0-9]+$/;
const HUB_ID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const WHITESPACE_RE = /\s/;

const NOT_A_READABLE_ID =
  "is neither the readable id of an issue, which is a project code, a dash and a number, as " +
  "in DEV-1, nor that of an article, which carries an A between them, as in DEV-A-1";
const LOWER_CASE_MARKER =
  "; the A of an article is upper case, and the server has no article under a lower case one";
const AN_INTERNAL_ID =
  "is an internal id, which addresses an entity that has no readable id of its own; an " +
  "issue is addressed by its idReadable, as in DEV-1, and an article by DEV-A-1";
const AN_ARTICLE_ID =
  "is the readable id of an article, and an issue is a project code, a dash and a number, as " +
  "in DEV-1";
const AN_ISSUE_ID =
  "is the readable id of an issue, and an article carries an A between the code and the number, " +
  "as in DEV-A-1";

/**
 * Validates an instance address: an absolute http or https URL with a host and
 * an optional path, and nothing else (no user, password, query, or fragment).
 * The error message intentionally does not repeat the address.
 */
export function parseAddress(address: string): URL {
  const invalid = (): never => {
    throw new YouTrackError("bad_usage", "the address is not a link like https://example.com");
  };
  if (address === "" || address.includes("?") || address.includes("#")) {
    invalid();
  }
  let parsed: URL;
  try {
    parsed = new URL(address);
  } catch {
    invalid();
  }
  if (
    (parsed!.protocol !== "http:" && parsed!.protocol !== "https:") ||
    parsed!.host === "" ||
    parsed!.username !== "" ||
    parsed!.password !== "" ||
    // Reject empty userinfo like https://@example.com or https://:@example.com
    hasUserinfoDelimiter(address)
  ) {
    invalid();
  }
  return parsed!;
}

function hasUserinfoDelimiter(address: string): boolean {
  const schemeEnd = address.indexOf("://");
  if (schemeEnd < 0) {
    return false;
  }
  const authorityStart = schemeEnd + 3;
  const slashIdx = address.indexOf("/", authorityStart);
  const authority = slashIdx < 0 ? address.slice(authorityStart) : address.slice(authorityStart, slashIdx);
  return authority.includes("@");
}

/**
 * Validates a permanent token: must be non-empty and contain no control
 * characters other than TAB (0x09). Never includes the token in the error.
 */
export function checkToken(token: string): void {
  if (token === "") {
    throw new YouTrackError("bad_usage", "the token is empty");
  }
  for (let i = 0; i < token.length; i++) {
    const code = token.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09) || code === 0x7f) {
      throw new YouTrackError(
        "bad_usage",
        "the token holds a control character, which no header carries",
      );
    }
  }
}

export function isProjectCode(value: string): boolean {
  return PROJECT_CODE_RE.test(value);
}

/**
 * Validates a YouTrack project shortName (a letter followed by letters, digits, or underscores).
 */
export function parseProjectCode(code: string): string {
  if (!isProjectCode(code)) {
    throw new YouTrackError(
      "bad_usage",
      `project code ${quote(code)} is not a letter followed by letters, digits or underscores`,
    );
  }
  return code;
}

/**
 * Returns true if value is an internal YouTrack entity ID (`digits-digits`, e.g. `7-12`).
 */
export function isInternalId(value: string): boolean {
  return INTERNAL_ID_RE.test(value);
}

/**
 * Returns true if value is a Hub UUID (`8-4-4-4-12` hex digits).
 */
export function isHubId(value: string): boolean {
  return HUB_ID_RE.test(value);
}

type IdForm = "none" | "issue" | "article" | "internal";

function articleMarkerOf(arg: string): string | null {
  const firstDash = arg.indexOf("-");
  if (firstDash < 0) {
    return null;
  }
  const code = arg.slice(0, firstDash);
  if (!isProjectCode(code)) {
    return null;
  }
  const rest = arg.slice(firstDash + 1);
  const secondDash = rest.indexOf("-");
  if (secondDash < 0) {
    return null;
  }
  const marker = rest.slice(0, secondDash);
  const num = rest.slice(secondDash + 1);
  if (!DIGITS_RE.test(num)) {
    return null;
  }
  return marker;
}

function formOf(arg: string): IdForm {
  const dash = arg.indexOf("-");
  if (dash < 0) {
    return "none";
  }
  const code = arg.slice(0, dash);
  const rest = arg.slice(dash + 1);
  if (!isProjectCode(code)) {
    return isInternalId(arg) ? "internal" : "none";
  }
  if (DIGITS_RE.test(rest)) {
    return "issue";
  }
  const marker = articleMarkerOf(arg);
  if (marker === ARTICLE_MARKER) {
    return "article";
  }
  return "none";
}

function invalidIdError(arg: string, wrong: IdForm): YouTrackError {
  let reason = NOT_A_READABLE_ID;
  const marker = articleMarkerOf(arg);
  if (wrong === "internal") {
    reason = AN_INTERNAL_ID;
  } else if (wrong === "article") {
    reason = AN_ARTICLE_ID;
  } else if (wrong === "issue") {
    reason = AN_ISSUE_ID;
  } else if (marker !== null && marker.toLowerCase() === ARTICLE_MARKER.toLowerCase()) {
    reason = NOT_A_READABLE_ID + LOWER_CASE_MARKER;
  }
  return new YouTrackError("bad_usage", `id ${quote(arg)} ${reason}`);
}

/**
 * Parses a readable ID of an issue (`DEV-1`) or an article (`DEV-A-1`) into an `Owner`.
 * Also validates an existing `Owner` object.
 */
export function parseOwner(input: OwnerInput): Owner {
  if (typeof input === "string") {
    const shape = formOf(input);
    if (shape === "issue") {
      return { kind: "issue", id: input };
    }
    if (shape === "article") {
      return { kind: "article", id: input };
    }
    throw invalidIdError(input, shape);
  }
  if (!input || typeof input !== "object") {
    throw new YouTrackError("bad_usage", "no issue or article is named");
  }
  if (input.kind === "article") {
    return { kind: "article", id: parseArticleId(input.id) };
  }
  if (input.kind === "issue") {
    return { kind: "issue", id: parseIssueId(input.id) };
  }
  throw new YouTrackError("bad_usage", "no issue or article is named");
}

/**
 * Validates a readable issue ID (e.g. `DEV-1`).
 */
export function parseIssueId(id: string): IssueId {
  const owner = parseOwner(id);
  if (owner.kind !== "issue") {
    throw invalidIdError(id, "article");
  }
  return owner.id;
}

/**
 * Validates a readable article ID (e.g. `DEV-A-1`).
 */
export function parseArticleId(id: string): ArticleId {
  const owner = parseOwner(id);
  if (owner.kind !== "article") {
    throw invalidIdError(id, "issue");
  }
  return owner.id;
}

/**
 * Validates an internal child entity ID (comment, attachment, work item), e.g. `7-12`.
 */
export function parseChildId(
  id: string,
  noun = "child",
  ownerNoun = "the issue or the article",
): string {
  if (!isInternalId(id)) {
    throw new YouTrackError(
      "bad_usage",
      `${noun} id ${quote(id)} is not an internal id, which is digits, a dash and digits, as in ` +
        `7-12: the ${noun} is addressed by the id its record carries among the ${noun}s of ${ownerNoun} it hangs from`,
    );
  }
  return id;
}

/**
 * Validates a YouTrack user login before sending it to `/api/users/{login}`.
 */
export function parseLogin(login: string): string {
  const fail = (reason: string): never => {
    throw new YouTrackError("bad_usage", `login ${quote(login)} ${reason}`);
  };
  if (login === "" || login === "." || login === "..") {
    fail("would reach an endpoint other than the one user it names");
  }
  if (WHITESPACE_RE.test(login)) {
    fail(`holds a space, which no login does, and ${FIND_BY_LOGIN_OR_NAME}`);
  }
  if (isInternalId(login)) {
    fail("is the internal id of a user, which the server reads in place of a login");
  }
  if (isHubId(login)) {
    fail("is a Hub id, which the server reads in place of a login");
  }
  if (login === "me") {
    fail("is the owner of the token to the server, not a login of its own");
  }
  return login;
}

export function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= text.length) {
        return true;
      }
      const next = text.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        return true;
      }
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export const STRING_FIELD_REWRITES: readonly CharReplacement[] = [
  { codePoint: 0x85, into: "nothing at all" },
  { codePoint: 0x2028, into: "a space" },
  { codePoint: 0x2029, into: "a space" },
];

export const LINE_BREAK_REWRITES: readonly CharReplacement[] = [
  { codePoint: 0x0a, into: "a space" },
  { codePoint: 0x0d, into: "a space" },
];

export const DESCRIPTION_REWRITES: readonly CharReplacement[] = [
  { codePoint: 0x0d, into: "nothing at all" },
];

export function rewrittenReason(
  what: string,
  text: string,
  replacements: readonly CharReplacement[] = [],
): string {
  if (hasLoneSurrogate(text)) {
    return `${what} is no valid UTF-8, and every byte of it that is none would reach YouTrack as ${quote("\uFFFD")}`;
  }
  for (const r of replacements) {
    if (text.includes(String.fromCodePoint(r.codePoint))) {
      const hex = r.codePoint.toString(16).toUpperCase().padStart(4, "0");
      return `${what} holds U+${hex}, which YouTrack stores as ${r.into}`;
    }
  }
  return "";
}

export function rejectRewritten(
  what: string,
  text: string,
  replacements: readonly CharReplacement[] = [],
): void {
  const reason = rewrittenReason(what, text, replacements);
  if (reason !== "") {
    throw new YouTrackError("bad_usage", reason);
  }
}

export function rejectReplaced(
  what: string,
  text: string,
  emptyReason: string,
  replacements: readonly CharReplacement[] = [],
): void {
  if (text === "") {
    throw new YouTrackError("bad_usage", `${what} ${emptyReason}`);
  }
  rejectRewritten(what, text, replacements);
}

export function equalFold(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

export function soleMatch<T>(
  candidates: readonly T[],
  asked: string,
  spelling: (item: T) => string,
): T | undefined {
  let list = candidates;
  if (list.length > 1) {
    list = list.filter((c) => spelling(c) === asked);
  }
  return list.length === 1 ? list[0] : undefined;
}

export interface Suggestion {
  readonly name: string;
  readonly also?: readonly string[];
}

export function levenshtein(a: string, b: string): number {
  const aChars = Array.from(a);
  const bChars = Array.from(b);
  let previous = new Array<number>(bChars.length + 1);
  let current = new Array<number>(bChars.length + 1);
  for (let j = 0; j <= bChars.length; j++) {
    previous[j] = j;
  }
  for (let i = 1; i <= aChars.length; i++) {
    current[0] = i;
    for (let j = 1; j <= bChars.length; j++) {
      const sub = previous[j - 1]! + (aChars[i - 1] === bChars[j - 1] ? 0 : 1);
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, sub);
    }
    const tmp = previous;
    previous = current;
    current = tmp;
  }
  return previous[bChars.length]!;
}

export function nearest(
  asked: string,
  among: readonly Suggestion[],
  fallback: readonly string[],
): string[] {
  const lowered = asked.toLowerCase();
  const near: Array<{ name: string; distance: number }> = [];
  for (const s of among) {
    let closest = levenshtein(lowered, s.name.toLowerCase());
    if (s.also) {
      for (const alt of s.also) {
        closest = Math.min(closest, levenshtein(lowered, alt.toLowerCase()));
      }
    }
    if (closest <= 2) {
      near.push({ name: s.name, distance: closest });
    }
  }
  if (near.length === 0) {
    return [...fallback];
  }
  near.sort((a, b) => a.distance - b.distance || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return near.slice(0, 5).map((n) => n.name);
}

export function nearestNames(asked: string, names: readonly string[]): string[] {
  return nearest(
    asked,
    names.map((name) => ({ name })),
    names,
  );
}
