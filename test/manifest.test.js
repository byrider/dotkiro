// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fc from "fast-check";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  MANIFEST_FILENAME,
  readManifest,
  writeManifest,
  isManaged,
  migrateManifest,
} from "../src/manifest.js";

// ─── Helpers ──────────────────────────────────────────────────────────────

async function makeTempDir() {
  const dir = join(
    tmpdir(),
    `dotkiro-manifest-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  await mkdir(dir, { recursive: true });
  return dir;
}

// ─── JSON-safe arbitraries ──────────────────────────────────────────────────
// Restrict to printable ASCII so values round-trip faithfully through JSON.

const SAFE_CHARS =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_./ ".split("");
const safeCharArb = fc.constantFrom(...SAFE_CHARS);

const safeString = (opts = {}) =>
  fc.array(safeCharArb, opts).map((chars) => chars.join(""));

// File keys are non-empty relative-path-like strings.
const fileKeyArb = safeString({ minLength: 1, maxLength: 40 });

const hexCharArb = fc.constantFrom(..."0123456789abcdef".split(""));
const hashArb = fc.array(hexCharArb, { minLength: 8, maxLength: 64 }).map((c) => c.join(""));

// FileRecord: { hash, source?, prefix? } — optional fields are either absent or strings.
const fileRecordArb = fc.record(
  {
    hash: hashArb,
    source: safeString({ minLength: 1, maxLength: 30 }),
    prefix: safeString({ minLength: 1, maxLength: 12 }),
  },
  { requiredKeys: ["hash"] }
);

const filesArb = fc.dictionary(fileKeyArb, fileRecordArb, { maxKeys: 12 });

// version: null or a semver-like string (no v-prefix, JSON-safe).
const versionArb = fc.oneof(
  { weight: 1, arbitrary: fc.constant(null) },
  {
    weight: 3,
    arbitrary: fc
      .tuple(fc.nat(50), fc.nat(50), fc.nat(50))
      .map(([a, b, c]) => `${a}.${b}.${c}`),
  }
);

// lastChecked: null or an ISO-8601 timestamp string.
const timestampArb = fc.oneof(
  { weight: 1, arbitrary: fc.constant(null) },
  {
    weight: 3,
    arbitrary: fc
      .date({
        min: new Date("2000-01-01T00:00:00Z"),
        max: new Date("2100-01-01T00:00:00Z"),
        noInvalidDate: true,
      })
      .map((d) => d.toISOString()),
  }
);

const typesArb = fc.array(safeString({ minLength: 1, maxLength: 12 }), { maxLength: 6 });

// A full ManifestV2 object.
const manifestArb = fc.record({
  version: versionArb,
  lastChecked: timestampArb,
  types: typesArb,
  files: filesArb,
});

// ─── Property tests (Task 2.2) ──────────────────────────────────────────────

describe("Feature: dotkiro-fork, Property 4: Manifest Accurately Reflects Synced State", () => {
  // **Validates: Requirements 1.9, 3.7, 3.8, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6**

  it("round-trips an arbitrary ManifestV2 through write then read", async () => {
    await fc.assert(
      fc.asyncProperty(manifestArb, async (manifest) => {
        const dir = await makeTempDir();
        try {
          await writeManifest(dir, manifest);
          const result = await readManifest(dir);
          // readManifest normalizes to exactly these four fields; the generated
          // manifest contains exactly the same four fields, so they must be equal.
          expect(result).toEqual(manifest);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }),
      { numRuns: 100 }
    );
  });

  it("isManaged returns true for every key in files and false for paths not in files", () => {
    fc.assert(
      fc.property(manifestArb, fileKeyArb, (manifest, randomPath) => {
        // Every tracked path is managed.
        for (const key of Object.keys(manifest.files)) {
          expect(isManaged(manifest, key)).toBe(true);
        }
        // A path that is NOT a key must be reported as unmanaged.
        fc.pre(
          !Object.prototype.hasOwnProperty.call(manifest.files, randomPath)
        );
        expect(isManaged(manifest, randomPath)).toBe(false);
      }),
      { numRuns: 100 }
    );
  });
});

// ─── Unit tests (Task 2.3) ──────────────────────────────────────────────────

describe("migrateManifest", () => {
  it("converts v1 types-as-object format to v2 files map, excluding shared from types", () => {
    const v1 = { types: { shared: ["a.md", "b.md"], api: ["c.md"] } };
    const result = migrateManifest(v1);

    expect(result).toEqual({
      version: null,
      lastChecked: null,
      types: ["api"],
      files: {
        "a.md": { hash: null },
        "b.md": { hash: null },
        "c.md": { hash: null },
      },
    });
  });

  it("returns an empty manifest for unrecognized/empty input", () => {
    const empty = { version: null, lastChecked: null, types: [], files: {} };
    expect(migrateManifest(null)).toEqual(empty);
    expect(migrateManifest({})).toEqual(empty);
    expect(migrateManifest({ types: "not-an-object" })).toEqual(empty);
  });
});

describe("readManifest", () => {
  let testDir;

  beforeEach(async () => {
    testDir = await makeTempDir();
  });

  afterEach(async () => {
    await rm(testDir, { recursive: true, force: true });
  });

  it("returns an empty manifest when the manifest file is missing", async () => {
    const result = await readManifest(testDir);
    expect(result).toEqual({ version: null, lastChecked: null, types: [], files: {} });
  });

  it("returns an empty manifest for a non-existent directory", async () => {
    const result = await readManifest(join(testDir, "does-not-exist"));
    expect(result).toEqual({ version: null, lastChecked: null, types: [], files: {} });
  });

  it("returns an empty manifest when the JSON is malformed", async () => {
    await writeFile(join(testDir, MANIFEST_FILENAME), "{ this is : not valid json ");
    const result = await readManifest(testDir);
    expect(result).toEqual({ version: null, lastChecked: null, types: [], files: {} });
  });

  it("auto-migrates a v1 manifest file on disk to v2 format", async () => {
    const v1 = { types: { shared: ["x.md"], api: ["y.md", "z.md"] } };
    await writeFile(join(testDir, MANIFEST_FILENAME), JSON.stringify(v1, null, 2));

    const result = await readManifest(testDir);
    expect(result).toEqual({
      version: null,
      lastChecked: null,
      types: ["api"],
      files: {
        "x.md": { hash: null },
        "y.md": { hash: null },
        "z.md": { hash: null },
      },
    });
  });

  it("round-trips a v2 manifest version field correctly", async () => {
    const manifest = {
      version: "1.4.0",
      lastChecked: "2026-06-18T22:00:00Z",
      types: ["api", "ui"],
      files: {
        ".kiro/steering/coding-standards.md": {
          hash: "a1b2c3d4",
          source: "https://github.com/org/conventions.git",
          prefix: "company",
        },
      },
    };
    await writeManifest(testDir, manifest);
    const result = await readManifest(testDir);
    expect(result.version).toBe("1.4.0");
    expect(result).toEqual(manifest);
  });
});
