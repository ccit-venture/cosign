import { describe, expect, test } from "bun:test";
import { splitStatements } from "../src/data/types";

/**
 * `splitStatements()` feeds D1 `batch()` and the DDL path, so a wrong split is
 * a silent data bug. The naive `split(";")` it replaced broke on semicolons
 * inside literals and comments — the cases below are the regression suite.
 */
describe("splitStatements", () => {
  test("splits plain statements", () => {
    expect(splitStatements("CREATE TABLE a (id TEXT); DROP TABLE a;")).toEqual([
      "CREATE TABLE a (id TEXT)",
      "DROP TABLE a",
    ]);
  });

  test("keeps a trailing statement without a semicolon", () => {
    expect(splitStatements("SELECT 1;\nSELECT 2")).toEqual(["SELECT 1", "SELECT 2"]);
  });

  test("ignores semicolons inside string literals", () => {
    const sql = "INSERT INTO a (v) VALUES ('x;y'); SELECT 1;";
    expect(splitStatements(sql)).toEqual([
      "INSERT INTO a (v) VALUES ('x;y')",
      "SELECT 1",
    ]);
  });

  test("treats doubled quotes as an escape, not the end of the literal", () => {
    const sql = "INSERT INTO a (v) VALUES ('it''s;ok'); SELECT 2;";
    expect(splitStatements(sql)).toEqual([
      "INSERT INTO a (v) VALUES ('it''s;ok')",
      "SELECT 2",
    ]);
  });

  test("ignores semicolons inside quoted identifiers and comments", () => {
    const sql = [
      'CREATE TABLE "we;ird" (id TEXT);',
      "-- a comment; with a semicolon",
      "SELECT 1;",
      "/* block; comment */ SELECT 2;",
    ].join("\n");

    expect(splitStatements(sql)).toEqual([
      'CREATE TABLE "we;ird" (id TEXT)',
      "-- a comment; with a semicolon\nSELECT 1",
      "/* block; comment */ SELECT 2",
    ]);
  });

  test("the real schema splits into statements that all start with a keyword", () => {
    return import("../src/data/schema").then(({ SCHEMA_SQL }) => {
      const statements = splitStatements(SCHEMA_SQL);
      expect(statements.length).toBeGreaterThan(5);
      for (const statement of statements) {
        expect(statement).toMatch(/^(CREATE|INSERT|ALTER|UPDATE|DROP)/i);
      }
    });
  });
});
