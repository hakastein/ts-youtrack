import { describe, expect, it } from "vitest";
import {
  FieldType,
  ValueTypes,
  allValueKeys,
  fieldType,
  isYouTrackError,
  type ValueType,
} from "../src/index.js";

describe("FieldType table (14 ValueTypes, 20 pairs)", () => {
  const all20: Array<{
    vt: ValueType;
    multi: boolean;
    cls: string;
    bundle: boolean;
    key: string;
    named: boolean;
  }> = [
    { vt: "enum", multi: false, cls: "SingleEnumIssueCustomField", bundle: true, key: "name", named: true },
    { vt: "enum", multi: true, cls: "MultiEnumIssueCustomField", bundle: true, key: "name", named: true },
    { vt: "state", multi: false, cls: "StateIssueCustomField", bundle: true, key: "name", named: true },
    { vt: "version", multi: false, cls: "SingleVersionIssueCustomField", bundle: true, key: "name", named: true },
    { vt: "version", multi: true, cls: "MultiVersionIssueCustomField", bundle: true, key: "name", named: true },
    { vt: "build", multi: false, cls: "SingleBuildIssueCustomField", bundle: true, key: "name", named: true },
    { vt: "build", multi: true, cls: "MultiBuildIssueCustomField", bundle: true, key: "name", named: true },
    { vt: "ownedField", multi: false, cls: "SingleOwnedIssueCustomField", bundle: true, key: "name", named: true },
    { vt: "ownedField", multi: true, cls: "MultiOwnedIssueCustomField", bundle: true, key: "name", named: true },
    { vt: "user", multi: false, cls: "SingleUserIssueCustomField", bundle: false, key: "login", named: true },
    { vt: "user", multi: true, cls: "MultiUserIssueCustomField", bundle: false, key: "login", named: true },
    { vt: "group", multi: false, cls: "SingleGroupIssueCustomField", bundle: false, key: "name", named: true },
    { vt: "group", multi: true, cls: "MultiGroupIssueCustomField", bundle: false, key: "name", named: true },
    { vt: "period", multi: false, cls: "PeriodIssueCustomField", bundle: false, key: "minutes", named: false },
    { vt: "text", multi: false, cls: "TextIssueCustomField", bundle: false, key: "text", named: false },
    { vt: "date", multi: false, cls: "DateIssueCustomField", bundle: false, key: "", named: false },
    { vt: "date and time", multi: false, cls: "SimpleIssueCustomField", bundle: false, key: "", named: false },
    { vt: "integer", multi: false, cls: "SimpleIssueCustomField", bundle: false, key: "", named: false },
    { vt: "float", multi: false, cls: "SimpleIssueCustomField", bundle: false, key: "", named: false },
    { vt: "string", multi: false, cls: "SimpleIssueCustomField", bundle: false, key: "", named: false },
  ];

  it("models all 14 ValueTypes and 20 (valueType, multi) pairs", () => {
    expect(Object.values(ValueTypes)).toHaveLength(14);
    expect(all20).toHaveLength(20);
    expect(allValueKeys()).toEqual(["name", "login", "minutes", "text"]);

    for (const row of all20) {
      const ft = new FieldType(row.vt, row.multi);
      expect(ft.known()).toBe(true);
      expect(ft.className()).toBe(row.cls);
      expect(ft.hasBundle()).toBe(row.bundle);
      expect(ft.valueKey()).toBe(row.key);
      expect(ft.named()).toBe(row.named);
      expect(ft.toString()).toBe(row.multi ? `${row.vt} of many` : row.vt);
    }
  });

  it("rejects unmodelled pairs as unknown and upstream_invalid on encode/readValue", () => {
    for (const ft of [
      fieldType("state", true),
      fieldType("string", true),
      fieldType("period", true),
      fieldType("custom", false),
    ]) {
      expect(ft.known()).toBe(false);
      expect(ft.className()).toBe("");
      expect(() => ft.encode("x")).toThrow();
      try {
        ft.encode("x");
      } catch (err) {
        expect(isYouTrackError(err, "upstream_invalid")).toBe(true);
      }
      try {
        ft.readValue("x");
      } catch (err) {
        expect(isYouTrackError(err, "upstream_invalid")).toBe(true);
      }
    }
  });

  it("compares values with case-insensitivity for named types and exact for others", () => {
    expect(fieldType("enum").same("Open", "open")).toBe(true);
    expect(fieldType("user").same("Alice", "alice")).toBe(true);
    expect(fieldType("string").same("Open", "open")).toBe(false);
    expect(fieldType("string").same("Open", "Open")).toBe(true);
  });
});

describe("FieldType.encode", () => {
  it("encodes named values, users, and text", () => {
    expect(fieldType("enum").encode("High")).toEqual({ body: { name: "High" }, key: "High" });
    expect(fieldType("user").encode("alice")).toEqual({ body: { login: "alice" }, key: "alice" });
    expect(fieldType("text").encode("line 1\nline 2")).toEqual({
      body: { text: "line 1\nline 2" },
      key: "line 1\nline 2",
    });
  });

  it("encodes ISO-8601 periods in hours and minutes", () => {
    expect(fieldType("period").encode("PT1H30M")).toEqual({
      body: { minutes: 90 },
      key: "PT1H30M",
    });
    expect(fieldType("period").encode("PT90M")).toEqual({
      body: { minutes: 90 },
      key: "PT1H30M",
    });
    expect(fieldType("period").encode("PT0M")).toEqual({
      body: { minutes: 0 },
      key: "PT0M",
    });
    expect(fieldType("period").encode("PT2H")).toEqual({
      body: { minutes: 120 },
      key: "PT2H",
    });

    for (const bad of ["", "P1D", "PT1S", "PT", "1h30m", "PT-1M", "PT9999999999M"]) {
      let caught: unknown;
      try {
        fieldType("period").encode(bad);
      } catch (err) {
        caught = err;
      }
      expect(isYouTrackError(caught, "bad_usage")).toBe(true);
    }
  });

  it("encodes dates as noon UTC and date-times as RFC3339 ms", () => {
    expect(fieldType("date").encode("2026-09-16")).toEqual({
      body: Date.UTC(2026, 8, 16, 12, 0, 0, 0),
      key: "2026-09-16",
    });
    for (const bad of ["2026-02-30", "2026-9-1", "2026-09-16T00:00:00Z"]) {
      expect(() => fieldType("date").encode(bad)).toThrow();
    }

    expect(fieldType("date and time").encode("2026-08-31T03:00:00.123+03:00")).toEqual({
      body: Date.UTC(2026, 7, 31, 0, 0, 0, 123),
      key: "2026-08-31T00:00:00.123Z",
    });
    expect(fieldType("date and time").encode("2026-08-31T00:00:00Z")).toEqual({
      body: Date.UTC(2026, 7, 31, 0, 0, 0, 0),
      key: "2026-08-31T00:00:00Z",
    });
    for (const bad of [
      "2026-08-31T00:00:00",
      "2026-08-31T00:00:00.1234Z",
      "2026-02-30T00:00:00Z",
    ]) {
      expect(() => fieldType("date and time").encode(bad)).toThrow();
    }
  });

  it("encodes integer, float, and string with rewrite/trim checks", () => {
    expect(fieldType("integer").encode("42")).toEqual({ body: 42, key: "42" });
    expect(fieldType("integer").encode("-2147483648")).toEqual({
      body: -2147483648,
      key: "-2147483648",
    });
    for (const bad of ["2147483648", "1.5", " 1", "01", ""]) {
      expect(() => fieldType("integer").encode(bad)).toThrow();
    }

    expect(fieldType("float").encode("1.5")).toEqual({ body: 1.5, key: "1.5" });
    expect(fieldType("float").encode("1e3")).toEqual({ body: 1000, key: "1000" });
    for (const bad of [".5", "NaN", "Infinity", "1e400", " 1.5"]) {
      expect(() => fieldType("float").encode(bad)).toThrow();
    }

    expect(fieldType("string").encode("hello world")).toEqual({
      body: "hello world",
      key: "hello world",
    });
    for (const bad of [
      "",
      " lead",
      "trail ",
      "\x1cfoo",
      "a\u0085b",
      "a\u2028b",
      "a\u2029b",
      "bad\uD800surrogate",
    ]) {
      let caught: unknown;
      try {
        fieldType("string").encode(bad);
      } catch (err) {
        caught = err;
      }
      expect(isYouTrackError(caught, "bad_usage")).toBe(true);
    }
  });
});

describe("FieldType.readValue", () => {
  it("reads bundle, user, period, date, datetime, integer, float, string, text", () => {
    expect(
      fieldType("state").readValue({ id: "10-1", name: "In Progress", localizedName: "В работе" }),
    ).toEqual({
      value: { id: "10-1", text: "In Progress", localizedName: "В работе" },
      present: true,
    });

    expect(fieldType("state").readValue({ id: "10-1", name: null })).toEqual({
      value: { id: "", text: "", localizedName: "" },
      present: false,
    });

    expect(fieldType("period").readValue({ minutes: 90 })).toEqual({
      value: { id: "", text: "PT1H30M", localizedName: "" },
      present: true,
    });

    expect(fieldType("date").readValue(Date.UTC(2026, 8, 16, 12, 0, 0))).toEqual({
      value: { id: "", text: "2026-09-16", localizedName: "" },
      present: true,
    });

    expect(fieldType("date and time").readValue(Date.UTC(2026, 7, 31, 0, 0, 0, 50))).toEqual({
      value: { id: "", text: "2026-08-31T00:00:00.05Z", localizedName: "" },
      present: true,
    });

    expect(fieldType("integer").readValue(7)).toEqual({
      value: { id: "", text: "7", localizedName: "" },
      present: true,
    });

    expect(fieldType("float").readValue(2.5)).toEqual({
      value: { id: "", text: "2.5", localizedName: "" },
      present: true,
    });

    expect(fieldType("text").readValue({ text: "hello" })).toEqual({
      value: { id: "", text: "hello", localizedName: "" },
      present: true,
    });
  });

  it("throws upstream_invalid on malformed server values", () => {
    for (const fn of [
      () => fieldType("state").readValue({ id: 123, name: "Open" }),
      () => fieldType("state").readValue({ localizedName: 42, name: "Open" }),
      () => fieldType("state").readValue({ other: "x" }),
      () => fieldType("period").readValue({ minutes: "90" }),
      () => fieldType("integer").readValue(1.5),
    ]) {
      let caught: unknown;
      try {
        fn();
      } catch (err) {
        caught = err;
      }
      expect(isYouTrackError(caught, "upstream_invalid")).toBe(true);
    }
  });
});
