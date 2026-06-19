// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { isUnmanagedConflict, checkSourceConflict } from "../src/conflict.js";

// ─── Helpers ──────────────────────────────────────────────────────────────

async function makeTempDir() {
  const dir = join(
    tmpdir(),
    `dotkiro-conflict-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  await mkdir(dir, { recursive: true });
  return dir;
}

// ─── Arbitraries ────────────────────────────────────────────────────────────
// Restrict to safe characters so paths are valid on the filesystem and stable
// keys in the manifest. Avoid path separators and reserved names within a
// single segment, then join segments with "/" to build nested relative paths.

const SEGMENT_CHARS =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_".split("");
const segmentCharArb = fc.constantFrom(...SEGMENT_CHARS);

const segmentArb = fc
  .array(segmentCharArb, { minLength: 1, maxLength: 12 })
  .map((chars) => chars.join(""));

// A relative path of 1–3 non-empty segments, e.g. "a", "dir/file", "x/y/z".
const relativePathArb = fc
  .array(segmentArb, { minLength: 1, maxLength: 3 })
  .map((segments) => segments.join("/"));

// A non-empty set of distinct relative paths.
const distinctPathsArb = fc
  .uniqueArray(relativePathArb, { minLength: 1, maxLength: 8 })
  .filter((paths) => paths.length > 0);

// Build a v2-style manifest from a list of tracked relative paths.
function makeManifest(trackedPaths) {
  const files = {};
  for (const p of trackedPaths) {
    files[p] = { hash: null };
  }
  return { version: null, lastChecked: null, types: [], files };
}

// Source URL-like strings for the multi-source conflict tests.
const sourceArb = fc
  .array(segmentCharArb, { minLength: 1, maxLength: 20 })
  .map((chars) => `https://github.com/${chars.join("")}.git`);

// ─── Task 5.2: Property 11 — Unmanaged File Protection ──────────────────────

describe("Feature: dotkiro-fork, Property 11: Unmanaged File Protection", () => {
  // **Validates: Requirements 6.1, 6.2, 6.3, 6.4**

  it("returns true iff the file exists AND its relative path is not tracked in the manifest", async () => {
    await fc.assert(
      fc.asyncProperty(
        // existing: paths that we will physically create on disk
        // tracked: paths recorded in the manifest
        // candidate: the path we probe with isUnmanagedConflict
        distinctPathsArb,
        distinctPathsArb,
        relativePathArb,
        async (existing, tracked, candidate) => {
          const dir = await makeTempDir();
          try {
            // Physically create every "existing" file (with parent dirs).
            for (const rel of existing) {
              const full = join(dir, rel);
              await mkdir(join(full, ".."), { recursive: true });
              await writeFile(full, "content");
            }

            const manifest = makeManifest(tracked);
            const targetPath = join(dir, candidate);

            const fileExists = existing.includes(candidate);
            const isTracked = tracked.includes(candidate);
            const expected = fileExists && !isTracked;

            const result = await isUnmanagedConflict(targetPath, manifest, dir);
            expect(result).toBe(expected);
          } finally {
            await rm(dir, { recursive: true, force: true });
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it("returns true for an existing file that is NOT in the manifest (conflict)", async () => {
    await fc.assert(
      fc.asyncProperty(relativePathArb, async (rel) => {
        const dir = await makeTempDir();
        try {
          const full = join(dir, rel);
          await mkdir(join(full, ".."), { recursive: true });
          await writeFile(full, "content");

          const manifest = makeManifest([]); // tracks nothing
          const result = await isUnmanagedConflict(full, manifest, dir);
          expect(result).toBe(true);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }),
      { numRuns: 100 }
    );
  });

  it("returns false for an existing file that IS in the manifest (managed)", async () => {
    await fc.assert(
      fc.asyncProperty(relativePathArb, async (rel) => {
        const dir = await makeTempDir();
        try {
          const full = join(dir, rel);
          await mkdir(join(full, ".."), { recursive: true });
          await writeFile(full, "content");

          const manifest = makeManifest([rel]); // tracks the file
          const result = await isUnmanagedConflict(full, manifest, dir);
          expect(result).toBe(false);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }),
      { numRuns: 100 }
    );
  });

  it("returns false when the file does not exist, regardless of manifest contents", async () => {
    await fc.assert(
      fc.asyncProperty(relativePathArb, distinctPathsArb, async (rel, tracked) => {
        const dir = await makeTempDir();
        try {
          // Deliberately do NOT create the file at `rel`.
          const manifest = makeManifest(tracked);
          const result = await isUnmanagedConflict(join(dir, rel), manifest, dir);
          expect(result).toBe(false);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }),
      { numRuns: 100 }
    );
  });
});

// ─── Task 5.3: Property 10 — Multi-Source Conflict Detection ────────────────

describe("Feature: dotkiro-fork, Property 10: Multi-Source Conflict Detection", () => {
  // **Validates: Requirements 5.4, 5.5**

  // Build a Map<path, source> from an array of [path, source] entries,
  // de-duplicating on path (last write wins) so keys are distinct.
  const mapEntriesArb = fc.array(fc.tuple(relativePathArb, sourceArb), {
    maxLength: 8,
  });

  it("returns {conflict:true, existingSource} iff newPath exists in the map with a different source", () => {
    fc.assert(
      fc.property(
        mapEntriesArb,
        relativePathArb,
        sourceArb,
        (entries, newPath, newSource) => {
          const map = new Map(entries);

          const result = checkSourceConflict(map, newPath, newSource);

          const hasPath = map.has(newPath);
          const existing = map.get(newPath);
          const expectConflict = hasPath && existing !== newSource;

          if (expectConflict) {
            expect(result).toEqual({ conflict: true, existingSource: existing });
          } else {
            expect(result.conflict).toBe(false);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it("detects a conflict when newPath maps to a different source", () => {
    fc.assert(
      fc.property(
        relativePathArb,
        sourceArb,
        sourceArb,
        (path, sourceA, sourceB) => {
          fc.pre(sourceA !== sourceB);
          const map = new Map([[path, sourceA]]);
          const result = checkSourceConflict(map, path, sourceB);
          expect(result).toEqual({ conflict: true, existingSource: sourceA });
        }
      ),
      { numRuns: 100 }
    );
  });

  it("reports no conflict when newPath maps to the same source", () => {
    fc.assert(
      fc.property(relativePathArb, sourceArb, (path, source) => {
        const map = new Map([[path, source]]);
        const result = checkSourceConflict(map, path, source);
        expect(result.conflict).toBe(false);
      }),
      { numRuns: 100 }
    );
  });

  it("reports no conflict when newPath is not present in the map", () => {
    fc.assert(
      fc.property(mapEntriesArb, relativePathArb, sourceArb, (entries, newPath, newSource) => {
        const map = new Map(entries);
        fc.pre(!map.has(newPath));
        const result = checkSourceConflict(map, newPath, newSource);
        expect(result.conflict).toBe(false);
      }),
      { numRuns: 100 }
    );
  });
});
