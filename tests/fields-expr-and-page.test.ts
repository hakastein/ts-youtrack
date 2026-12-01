import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIMIT,
  checkKey,
  formatFields,
  isYouTrackError,
  parseFields,
  parsePage,
  withFields,
} from "../src/index.js";

describe("fields expression parser", () => {
  it("parses nested expressions and preserves order while merging duplicates", () => {
    const parsed = parseFields("idReadable, summary, attachments(name, url), attachments(size)");
    expect(formatFields(parsed)).toBe("idReadable,summary,attachments(name,url,size)");
  });

  it("supports quoted and Unicode names under customFields for issues", () => {
    const parsed = parseFields(
      'idReadable,customFields("Имя с пробелами",State,Категория,"With \\"quote\\" and \\\\slash",1C,Yes)',
      { allowQuotedCustomFields: true },
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[1]!.name).toBe("customFields");
    expect(parsed[1]!.children?.map((c) => c.name)).toEqual([
      "Имя с пробелами",
      "State",
      "Категория",
      'With "quote" and \\slash',
      "1C",
      "Yes",
    ]);
    expect(formatFields(parsed)).toBe(
      'idReadable,customFields("Имя с пробелами",State,Категория,"With \\"quote\\" and \\\\slash",1C,Yes)',
    );
  });

  it("rejects invalid expressions with bad_usage", () => {
    for (const bad of [
      "",
      "   ",
      "id,",
      "id,,summary",
      "attachments()",
      "attachments(name",
      "attachments(name))",
      "base64Content",
      "attachments(name,base64Content)",
      "yes",
      "null",
      "1abc",
      "имя",
    ]) {
      let caught: unknown;
      try {
        parseFields(bad, { allowQuotedCustomFields: true });
      } catch (err) {
        caught = err;
      }
      expect(isYouTrackError(caught, "bad_usage"), `expected bad_usage for ${bad}`).toBe(true);
    }

    // Quoted name outside customFields
    expect(() => parseFields('"summary"', { allowQuotedCustomFields: true })).toThrow();
    // Subfields under named custom field
    expect(() => parseFields("customFields(State(name))", { allowQuotedCustomFields: true })).toThrow();
    // Empty quoted name
    expect(() => parseFields('customFields("")', { allowQuotedCustomFields: true })).toThrow();
    // Invalid escape in quotes
    expect(() => parseFields('customFields("a\\nb")', { allowQuotedCustomFields: true })).toThrow();
  });

  it("validates checkKey and merges fields via withFields", () => {
    expect(() => checkKey("idReadable")).not.toThrow();
    expect(() => checkKey("$type")).not.toThrow();
    expect(() => checkKey("foo_1")).not.toThrow();
    expect(() => checkKey("true")).toThrow();
    expect(() => checkKey("no")).toThrow();
    expect(() => checkKey("1foo")).toThrow();

    const base = parseFields("id,project(name)");
    const merged = withFields(base, { name: "project", children: [{ name: "shortName" }] });
    expect(formatFields(merged)).toBe("id,project(name,shortName)");
    expect(formatFields(base)).toBe("id,project(name)");
  });
});

describe("parsePage", () => {
  it("applies default limit and validates bounds", () => {
    expect(parsePage()).toEqual({ skip: 0, limit: DEFAULT_LIMIT });
    expect(parsePage({ limit: 0, skip: 10 })).toEqual({ skip: 10, limit: DEFAULT_LIMIT });
    expect(parsePage({ limit: 20, skip: 5 })).toEqual({ skip: 5, limit: 20 });

    for (const bad of [
      { limit: -1 },
      { skip: -1 },
      { limit: 1.5 },
      { limit: 100, maxLimit: 50 },
    ]) {
      expect(() =>
        parsePage({ limit: bad.limit, skip: bad.skip }, bad.maxLimit),
      ).toThrow();
    }
  });
});
