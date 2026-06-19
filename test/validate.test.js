// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
  validateTypeName,
  validatePrefix,
  validateTarget,
  validateVersion,
  validateSources,
} from "../src/validate.js";

// Local copies of the validation patterns, used only to drive generators and
// filters. These mirror the patterns in src/validate.js.
const TYPE_NAME_PATTERN = /^[a-zA-Z0-9]([a-zA-Z0-9._-]*[a-zA-Z0-9])?$/;
const PREFIX_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const SEMVER_PATTERN =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*)?(?:\+[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*)?$/;

const PBT_RUNS = { numRuns: 100 };

// ─── Property Tests ──────────────────────────────────────────────────────────

describe("Feature: dotkiro-fork, Property 6: Input Validation Rejects Invalid Values", () => {
  // ── validateTypeName ──

  it("accepts any string matching the type name pattern (length 1-214)", () => {
    fc.assert(
      fc.property(
        fc
          .stringMatching(TYPE_NAME_PATTERN)
          .filter((s) => s.length >= 1 && s.length <= 214),
        (name) => {
          expect(validateTypeName(name)).toEqual({ valid: true });
        }
      ),
      PBT_RUNS
    );
  });

  it("rejects type names containing disallowed characters or bad boundaries", () => {
    const alnum = fc.stringMatching(/^[a-zA-Z0-9]{1,30}$/);
    const invalidTypeName = fc.oneof(
      // embedded space
      fc.tuple(alnum, alnum).map(([a, b]) => `${a} ${b}`),
      // embedded slash
      fc.tuple(alnum, alnum).map(([a, b]) => `${a}/${b}`),
      // leading dot
      alnum.map((s) => `.${s}`),
      // leading hyphen
      alnum.map((s) => `-${s}`),
      // trailing dot
      alnum.map((s) => `${s}.`),
      // trailing hyphen
      alnum.map((s) => `${s}-`)
    );
    fc.assert(
      fc.property(invalidTypeName, (name) => {
        const result = validateTypeName(name);
        expect(result.valid).toBe(false);
        expect(typeof result.error).toBe("string");
      }),
      PBT_RUNS
    );
  });

  // ── validatePrefix ──

  it("accepts any string matching the prefix pattern (length 1-64)", () => {
    fc.assert(
      fc.property(
        fc
          .stringMatching(PREFIX_PATTERN)
          .filter((s) => s.length >= 1 && s.length <= 64),
        (prefix) => {
          expect(validatePrefix(prefix)).toEqual({ valid: true });
        }
      ),
      PBT_RUNS
    );
  });

  it("rejects prefixes with uppercase letters or a leading special character", () => {
    const lower = fc.stringMatching(/^[a-z0-9]{1,30}$/);
    const invalidPrefix = fc.oneof(
      // contains an uppercase letter (here: leads with one)
      lower.map((s) => `A${s}`),
      // leading hyphen
      lower.map((s) => `-${s}`),
      // leading dot
      lower.map((s) => `.${s}`),
      // embedded space
      fc.tuple(lower, lower).map(([a, b]) => `${a} ${b}`)
    );
    fc.assert(
      fc.property(invalidPrefix, (prefix) => {
        const result = validatePrefix(prefix);
        expect(result.valid).toBe(false);
        expect(typeof result.error).toBe("string");
      }),
      PBT_RUNS
    );
  });

  // ── validateTarget ──

  it("accepts any absolute POSIX path (starts with /)", () => {
    const absolutePath = fc
      .array(fc.stringMatching(/^[a-zA-Z0-9._-]{1,20}$/), { minLength: 1, maxLength: 10 })
      .map((parts) => `/${parts.join("/")}`)
      .filter((p) => p.length <= 4096);
    fc.assert(
      fc.property(absolutePath, (target) => {
        expect(validateTarget(target)).toEqual({ valid: true });
      }),
      PBT_RUNS
    );
  });

  it("rejects relative paths", () => {
    const relativePath = fc
      .array(fc.stringMatching(/^[a-zA-Z0-9._-]{1,20}$/), { minLength: 1, maxLength: 10 })
      .map((parts) => parts.join("/"));
    fc.assert(
      fc.property(relativePath, (target) => {
        const result = validateTarget(target);
        expect(result.valid).toBe(false);
        expect(typeof result.error).toBe("string");
      }),
      PBT_RUNS
    );
  });

  // ── validateVersion ──

  it("accepts valid semver strings with or without a v prefix", () => {
    const semver = fc
      .tuple(
        fc.nat({ max: 9999 }),
        fc.nat({ max: 9999 }),
        fc.nat({ max: 9999 }),
        fc.boolean(),
        fc.option(fc.stringMatching(/^[a-zA-Z0-9]{1,8}$/), { nil: undefined })
      )
      .map(([major, minor, patch, hasV, pre]) => {
        const prefix = hasV ? "v" : "";
        const preStr = pre ? `-${pre}` : "";
        return `${prefix}${major}.${minor}.${patch}${preStr}`;
      });
    fc.assert(
      fc.property(semver, (version) => {
        expect(validateVersion(version)).toEqual({ valid: true });
      }),
      PBT_RUNS
    );
  });

  it("rejects strings that are not valid semver", () => {
    const invalidVersion = fc
      .string({ minLength: 1 })
      .filter((s) => !SEMVER_PATTERN.test(s));
    fc.assert(
      fc.property(invalidVersion, (version) => {
        const result = validateVersion(version);
        expect(result.valid).toBe(false);
        expect(typeof result.error).toBe("string");
      }),
      PBT_RUNS
    );
  });
});

// ─── Unit Tests: Edge Cases ───────────────────────────────────────────────────

describe("validateTypeName - edge cases", () => {
  it("rejects an empty string", () => {
    expect(validateTypeName("").valid).toBe(false);
  });

  it("rejects a non-string input", () => {
    expect(validateTypeName(undefined).valid).toBe(false);
    expect(validateTypeName(null).valid).toBe(false);
    expect(validateTypeName(123).valid).toBe(false);
  });

  it("accepts a 214-character name (boundary)", () => {
    expect(validateTypeName("a".repeat(214)).valid).toBe(true);
  });

  it("rejects a 215-character name (boundary)", () => {
    const result = validateTypeName("a".repeat(215));
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/214/);
  });

  it("accepts mixed allowed characters", () => {
    expect(validateTypeName("react-native").valid).toBe(true);
    expect(validateTypeName("node.js").valid).toBe(true);
    expect(validateTypeName("a_b.c-d2").valid).toBe(true);
    expect(validateTypeName("v2").valid).toBe(true);
  });

  it("rejects leading and trailing special characters", () => {
    expect(validateTypeName("-abc").valid).toBe(false);
    expect(validateTypeName("abc-").valid).toBe(false);
    expect(validateTypeName(".abc").valid).toBe(false);
    expect(validateTypeName("abc.").valid).toBe(false);
    expect(validateTypeName("_abc").valid).toBe(false);
    expect(validateTypeName("abc_").valid).toBe(false);
  });

  it("rejects spaces and slashes", () => {
    expect(validateTypeName("hello world").valid).toBe(false);
    expect(validateTypeName("foo/bar").valid).toBe(false);
    expect(validateTypeName("../etc").valid).toBe(false);
  });
});

describe("validatePrefix - edge cases", () => {
  it("rejects an empty string", () => {
    expect(validatePrefix("").valid).toBe(false);
  });

  it("rejects a non-string input", () => {
    expect(validatePrefix(undefined).valid).toBe(false);
    expect(validatePrefix(null).valid).toBe(false);
  });

  it("accepts a 64-character prefix (boundary)", () => {
    expect(validatePrefix("a".repeat(64)).valid).toBe(true);
  });

  it("rejects a 65-character prefix (boundary)", () => {
    const result = validatePrefix("a".repeat(65));
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/64/);
  });

  it("accepts trailing special characters (prefix pattern allows them)", () => {
    expect(validatePrefix("team-").valid).toBe(true);
    expect(validatePrefix("a.b_c-").valid).toBe(true);
  });

  it("rejects uppercase letters", () => {
    expect(validatePrefix("Team").valid).toBe(false);
    expect(validatePrefix("teamA").valid).toBe(false);
  });

  it("rejects a leading special character", () => {
    expect(validatePrefix("-team").valid).toBe(false);
    expect(validatePrefix(".team").valid).toBe(false);
    expect(validatePrefix("_team").valid).toBe(false);
  });

  it("accepts a digit-leading prefix", () => {
    expect(validatePrefix("2team").valid).toBe(true);
  });
});

describe("validateTarget - edge cases", () => {
  it("rejects an empty string", () => {
    expect(validateTarget("").valid).toBe(false);
  });

  it("rejects a non-string input", () => {
    expect(validateTarget(undefined).valid).toBe(false);
    expect(validateTarget(null).valid).toBe(false);
  });

  it("accepts a 4096-character absolute path (boundary)", () => {
    const target = "/" + "a".repeat(4095);
    expect(target.length).toBe(4096);
    expect(validateTarget(target).valid).toBe(true);
  });

  it("rejects a 4097-character absolute path (boundary)", () => {
    const target = "/" + "a".repeat(4096);
    expect(target.length).toBe(4097);
    const result = validateTarget(target);
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/4096/);
  });

  it("accepts a simple absolute POSIX path", () => {
    expect(validateTarget("/home/user/.kiro").valid).toBe(true);
    expect(validateTarget("/").valid).toBe(true);
  });

  it("rejects relative paths", () => {
    expect(validateTarget("relative/path").valid).toBe(false);
    expect(validateTarget(".kiro").valid).toBe(false);
    expect(validateTarget("./foo").valid).toBe(false);
    expect(validateTarget("../foo").valid).toBe(false);
  });

  it("accepts Windows drive-letter paths", () => {
    expect(validateTarget("C:\\Users\\foo").valid).toBe(true);
    expect(validateTarget("C:/Users/foo").valid).toBe(true);
    expect(validateTarget("d:\\kiro").valid).toBe(true);
  });

  it("rejects a bare drive letter without a separator", () => {
    expect(validateTarget("C:").valid).toBe(false);
  });
});

describe("validateVersion - edge cases", () => {
  it("rejects an empty string", () => {
    expect(validateVersion("").valid).toBe(false);
  });

  it("rejects a non-string input", () => {
    expect(validateVersion(undefined).valid).toBe(false);
    expect(validateVersion(null).valid).toBe(false);
  });

  it("accepts semver with and without v prefix", () => {
    expect(validateVersion("1.4.0").valid).toBe(true);
    expect(validateVersion("v1.4.0").valid).toBe(true);
    expect(validateVersion("0.0.0").valid).toBe(true);
    expect(validateVersion("v10.20.30").valid).toBe(true);
  });

  it("accepts pre-release and build metadata", () => {
    expect(validateVersion("1.4.0-beta").valid).toBe(true);
    expect(validateVersion("v1.4.0-rc.1").valid).toBe(true);
    expect(validateVersion("1.4.0+build.5").valid).toBe(true);
  });

  it("rejects incomplete or malformed versions", () => {
    expect(validateVersion("1.4").valid).toBe(false);
    expect(validateVersion("1").valid).toBe(false);
    expect(validateVersion("1.4.0.0").valid).toBe(false);
    expect(validateVersion("1.4.x").valid).toBe(false);
    expect(validateVersion("abc").valid).toBe(false);
    expect(validateVersion("vv1.4.0").valid).toBe(false);
  });
});

describe("validateSources - edge cases", () => {
  const validEntry = (i = 0) => ({ repo: `https://example.com/repo${i}.git`, prefix: `p${i}` });

  it("rejects a non-array input", () => {
    const result = validateSources("not-an-array");
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("rejects an empty array", () => {
    const result = validateSources([]);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("accepts an array with 50 entries (boundary)", () => {
    const sources = Array.from({ length: 50 }, (_, i) => validEntry(i));
    expect(validateSources(sources).valid).toBe(true);
  });

  it("rejects an array with 51 entries (boundary)", () => {
    const sources = Array.from({ length: 51 }, (_, i) => validEntry(i));
    const result = validateSources(sources);
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatch(/50/);
  });

  it("rejects an entry missing the repo field", () => {
    const result = validateSources([{ prefix: "team" }]);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /repo/.test(e))).toBe(true);
  });

  it("rejects an entry missing the prefix field", () => {
    const result = validateSources([{ repo: "https://example.com/r.git" }]);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /prefix/.test(e))).toBe(true);
  });

  it("rejects an entry with an invalid prefix", () => {
    const result = validateSources([{ repo: "https://example.com/r.git", prefix: "BAD" }]);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /prefix/.test(e))).toBe(true);
  });

  it("accepts a single valid entry", () => {
    expect(validateSources([validEntry(1)]).valid).toBe(true);
  });

  it("rejects an entry with an invalid version field", () => {
    const result = validateSources([
      { repo: "https://example.com/r.git", prefix: "team", version: "not-semver" },
    ]);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => /version/.test(e))).toBe(true);
  });
});
