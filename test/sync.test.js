// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for the sync engine module (src/sync.js).
 * Covers property-based tests for:
 *   - Property 1: Recursive Sync Completeness
 *   - Property 2: Type-Based Path Routing
 *   - Property 3: Content-Based Overwrite Decision
 *   - Property 9: Prefix Namespacing Produces Correct Paths
 *   - Property 13: Stale File Removal
 * Plus unit tests for hashFile.
 */

import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { mkdir, writeFile, readFile, readdir, rm, access } from "node:fs/promises";
import { join, relative, dirname } from "node:path";
import { tmpdir } from "node:os";
import { SYNC_DIRS, hashFile, syncDir, syncSource } from "../src/sync.js";

// ─── Constants ──────────────────────────────────────────────────────────────

const EMPTY_MANIFEST = () => ({ version: null, lastChecked: null, types: [], files: {} });

// ─── Temp dir helper ─────────────────────────────────────────────────────────

async function makeTempDir() {
  const dir = join(
    tmpdir(),
    `dotkiro-sync-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  await mkdir(dir, { recursive: true });
  return dir;
}

// ─── Directory-tree helpers ────────────────────────────────────────────────

/**
 * Write a map of relativePath -> content under `root`, creating directories.
 * @param {string} root
 * @param {Map<string,string>|Iterable<[string,string]>} fileMap
 */
async function writeFiles(root, fileMap) {
  for (const [rel, content] of fileMap) {
    const full = join(root, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}

/**
 * Recursively read every file under `dir` into a Map of relativePath -> content.
 * @param {string} dir
 * @param {string} [base]
 * @param {Map<string,string>} [out]
 * @returns {Promise<Map<string,string>>}
 */
async function readAllFiles(dir, base = dir, out = new Map()) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      await readAllFiles(p, base, out);
    } else if (entry.isFile()) {
      out.set(relative(base, p), await readFile(p, "utf-8"));
    }
  }
  return out;
}

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

// ─── Arbitraries ─────────────────────────────────────────────────────────────

const ALNUM = "abcdefghijklmnopqrstuvwxyz0123456789".split("");
const alnumArb = fc.constantFrom(...ALNUM);
const innerArb = fc.constantFrom(...[...ALNUM, "-", "_", "."]);

/**
 * Generate a name that conforms to the validation pattern
 *   ^[a-z0-9][a-z0-9._-]*[a-z0-9]?$
 * (lowercase subset — valid for both type names and prefixes).
 */
function validNameArb(maxLen) {
  return fc.integer({ min: 1, max: maxLen }).chain((len) => {
    if (len === 1) return alnumArb;
    return fc
      .tuple(alnumArb, fc.array(innerArb, { minLength: len - 2, maxLength: len - 2 }), alnumArb)
      .map(([first, mid, last]) => first + mid.join("") + last);
  });
}

// Text content restricted to ASCII so it round-trips faithfully through utf-8.
const TEXT_CHARS =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 \n\t.,-_#=:/".split("");
const contentArb = fc.array(fc.constantFrom(...TEXT_CHARS), { maxLength: 60 }).map((c) => c.join(""));

const EXT_ARB = fc.constantFrom(".md", ".js", ".json", ".txt", ".yml", "");

// A single file entry: up to 2 nested directories + a filename with an extension.
const entryArb = fc.record({
  dirs: fc.array(validNameArb(6), { maxLength: 2 }),
  base: validNameArb(6),
  ext: EXT_ARB,
  content: contentArb,
});

const treeArb = fc.array(entryArb, { minLength: 1, maxLength: 8 });

/**
 * Build a consistent file map from raw entries, resolving any file/directory
 * collisions (a path cannot be both a file and a directory). Returns a Map of
 * relativePath -> content. Always contains at least one file.
 */
function buildFileMap(entries) {
  const files = new Map();
  const dirPaths = new Set();
  outer: for (const e of entries) {
    const fileName = e.base + e.ext;
    const segs = [...e.dirs, fileName];
    const rel = segs.join("/");

    // Already used as a file or as a directory.
    if (files.has(rel) || dirPaths.has(rel)) continue;

    // Ancestor directories of this file.
    const ancestors = [];
    for (let i = 1; i < segs.length; i++) ancestors.push(segs.slice(0, i).join("/"));

    // Any ancestor already used as a file => collision, skip.
    for (const a of ancestors) {
      if (files.has(a)) continue outer;
    }
    // This file path is an ancestor directory of an existing file => collision.
    for (const existing of files.keys()) {
      if (existing.startsWith(rel + "/")) continue outer;
    }

    files.set(rel, e.content);
    for (const a of ancestors) dirPaths.add(a);
  }
  return files;
}

// ─── Property 1: Recursive Sync Completeness (Task 6.2) ─────────────────────

describe("Feature: dotkiro-fork, Property 1: Recursive Sync Completeness", () => {
  // **Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.5**

  it("copies every source file to the target with byte-for-byte identical content", async () => {
    await fc.assert(
      fc.asyncProperty(treeArb, async (entries) => {
        const fileMap = buildFileMap(entries);
        const root = await makeTempDir();
        const srcDir = join(root, "src");
        const destDir = join(root, "dest");
        try {
          await mkdir(srcDir, { recursive: true });
          await writeFiles(srcDir, fileMap);

          await syncDir(srcDir, destDir, EMPTY_MANIFEST(), { targetDir: destDir });

          const got = await readAllFiles(destDir);
          // Every source file must appear at the destination with identical content.
          for (const [rel, content] of fileMap) {
            expect(got.has(rel)).toBe(true);
            expect(got.get(rel)).toBe(content);
          }
          // And the destination must contain exactly the source files (no extras).
          expect(got.size).toBe(fileMap.size);
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      }),
      { numRuns: 100 }
    );
  });
});

// ─── Property 2: Type-Based Path Routing (Task 6.3) ─────────────────────────

describe("Feature: dotkiro-fork, Property 2: Type-Based Path Routing", () => {
  // **Validates: Requirements 1.6, 8.6**

  it("routes type steering to steering/{type}/ and other dirs to their top-level dirs", async () => {
    await fc.assert(
      fc.asyncProperty(
        validNameArb(12),
        fc.record({
          steering: contentArb,
          skills: contentArb,
          agents: contentArb,
          prompts: contentArb,
          hooks: contentArb,
        }),
        async (type, contents) => {
          const root = await makeTempDir();
          const cloneDir = join(root, "clone");
          const targetDir = join(root, "target");
          try {
            // Build {type}/{dir}/item.md for each SYNC_DIR.
            for (const dir of SYNC_DIRS) {
              const full = join(cloneDir, type, dir, "item.md");
              await mkdir(dirname(full), { recursive: true });
              await writeFile(full, contents[dir]);
            }

            await syncSource(cloneDir, targetDir, {
              types: [type],
              manifest: EMPTY_MANIFEST(),
            });

            // steering goes under steering/{type}/
            const steeringPath = join(targetDir, "steering", type, "item.md");
            expect(await exists(steeringPath)).toBe(true);
            expect(await readFile(steeringPath, "utf-8")).toBe(contents.steering);

            // skills, agents, prompts, hooks land in their top-level directories.
            for (const dir of ["skills", "agents", "prompts", "hooks"]) {
              const p = join(targetDir, dir, "item.md");
              expect(await exists(p)).toBe(true);
              expect(await readFile(p, "utf-8")).toBe(contents[dir]);
            }
          } finally {
            await rm(root, { recursive: true, force: true });
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ─── Property 3: Content-Based Overwrite Decision (Task 6.4) ────────────────

describe("Feature: dotkiro-fork, Property 3: Content-Based Overwrite Decision", () => {
  // **Validates: Requirements 1.8, 8.4**

  it("overwrites a managed file iff source hash differs from target hash", async () => {
    await fc.assert(
      fc.asyncProperty(contentArb, contentArb, async (targetContent, sourceContent) => {
        const root = await makeTempDir();
        const srcDir = join(root, "src");
        const destDir = join(root, "dest");
        const rel = "f.md";
        try {
          await mkdir(srcDir, { recursive: true });
          await mkdir(destDir, { recursive: true });

          // Existing managed target file with content A.
          await writeFile(join(destDir, rel), targetContent);
          // Source file with content B.
          await writeFile(join(srcDir, rel), sourceContent);

          // The target file is tracked in the manifest (managed).
          const manifest = EMPTY_MANIFEST();
          manifest.files[rel] = { hash: null };

          const result = await syncDir(srcDir, destDir, manifest, { targetDir: destDir });

          const targetHash = await hashFile(join(destDir, rel));
          const sourceHash = await hashFile(join(srcDir, rel));

          if (targetContent !== sourceContent) {
            // Hashes differ → file is overwritten and counted as updated.
            expect(result.updated).toBe(1);
            expect(result.unchanged).toBe(0);
            expect(targetHash).toBe(sourceHash);
          } else {
            // Hashes match → file is unchanged.
            expect(result.unchanged).toBe(1);
            expect(result.updated).toBe(0);
            expect(targetHash).toBe(sourceHash);
          }
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      }),
      { numRuns: 100 }
    );
  });
});

// ─── Property 9: Prefix Namespacing Produces Correct Paths (Task 6.5) ───────

describe("Feature: dotkiro-fork, Property 9: Prefix Namespacing Produces Correct Paths", () => {
  // **Validates: Requirements 5.2**

  it("namespaces steering/skills/hooks by subdirectory and agents/prompts by filename prefix", async () => {
    await fc.assert(
      fc.asyncProperty(
        validNameArb(20),
        fc.record({
          steering: contentArb,
          skills: contentArb,
          agents: contentArb,
          prompts: contentArb,
          hooks: contentArb,
        }),
        async (prefix, contents) => {
          const root = await makeTempDir();
          const cloneDir = join(root, "clone");
          const targetDir = join(root, "target");
          try {
            // Shared (non-type) directories, each with item.md.
            for (const dir of SYNC_DIRS) {
              const full = join(cloneDir, dir, "item.md");
              await mkdir(dirname(full), { recursive: true });
              await writeFile(full, contents[dir]);
            }

            await syncSource(cloneDir, targetDir, {
              prefix,
              types: [],
              manifest: EMPTY_MANIFEST(),
            });

            // steering/skills/hooks → {target}/{dir}/{prefix}/item.md
            for (const dir of ["steering", "skills", "hooks"]) {
              const p = join(targetDir, dir, prefix, "item.md");
              expect(await exists(p)).toBe(true);
              expect(await readFile(p, "utf-8")).toBe(contents[dir]);
            }

            // agents/prompts → {target}/{dir}/{prefix}-item.md
            for (const dir of ["agents", "prompts"]) {
              const p = join(targetDir, dir, `${prefix}-item.md`);
              expect(await exists(p)).toBe(true);
              expect(await readFile(p, "utf-8")).toBe(contents[dir]);
            }
          } finally {
            await rm(root, { recursive: true, force: true });
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ─── Property 13: Stale File Removal (Task 6.6) ─────────────────────────────

describe("Feature: dotkiro-fork, Property 13: Stale File Removal", () => {
  // **Validates: Requirements 8.5**

  const SOURCE = "https://github.com/org/conventions.git";

  // Disjoint name sets so "current" and "stale" relative paths never collide.
  const currentNamesArb = fc.uniqueArray(validNameArb(6), { minLength: 0, maxLength: 4 });
  const staleNamesArb = fc.uniqueArray(validNameArb(6), { minLength: 1, maxLength: 4 });

  it("removes manifest-tracked files absent from the current source and reports them", async () => {
    await fc.assert(
      fc.asyncProperty(
        currentNamesArb,
        staleNamesArb,
        contentArb,
        async (currentNames, staleNames, content) => {
          // Ensure the two sets are disjoint (prefix the stale ones to be safe).
          const stale = staleNames.map((n) => `stale${n}`);
          const current = currentNames.map((n) => `cur${n}`);
          const root = await makeTempDir();
          const cloneDir = join(root, "clone");
          const targetDir = join(root, "target");
          try {
            const manifest = EMPTY_MANIFEST();

            // Current files: present in clone AND tracked in the manifest.
            for (const name of current) {
              const rel = join("steering", `${name}.md`);
              const cloneFile = join(cloneDir, "steering", `${name}.md`);
              await mkdir(dirname(cloneFile), { recursive: true });
              await writeFile(cloneFile, content);
              manifest.files[rel] = { hash: null, source: SOURCE, prefix: null };
            }

            // Stale files: tracked in the manifest and present on disk, but NOT in the clone.
            const staleRelPaths = [];
            for (const name of stale) {
              const rel = join("steering", `${name}.md`);
              staleRelPaths.push(rel);
              const targetFile = join(targetDir, rel);
              await mkdir(dirname(targetFile), { recursive: true });
              await writeFile(targetFile, "stale content");
              manifest.files[rel] = { hash: null, source: SOURCE, prefix: null };
            }

            const result = await syncSource(cloneDir, targetDir, {
              types: [],
              prefix: null,
              manifest,
              source: SOURCE,
            });

            // Every stale file is removed from disk and reported.
            for (const rel of staleRelPaths) {
              expect(await exists(join(targetDir, rel))).toBe(false);
              expect(result.staleFiles).toContain(rel);
            }
            expect(result.removed).toBe(staleRelPaths.length);

            // Current files survive (they exist in the source and were synced).
            for (const name of current) {
              const rel = join("steering", `${name}.md`);
              expect(await exists(join(targetDir, rel))).toBe(true);
              expect(result.staleFiles).not.toContain(rel);
            }
          } finally {
            await rm(root, { recursive: true, force: true });
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ─── Unit tests: hashFile ────────────────────────────────────────────────────

describe("hashFile", () => {
  it("produces the same hash for identical content", async () => {
    const dir = await makeTempDir();
    try {
      const a = join(dir, "a.txt");
      const b = join(dir, "b.txt");
      await writeFile(a, "hello world");
      await writeFile(b, "hello world");
      expect(await hashFile(a)).toBe(await hashFile(b));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("produces different hashes for different content", async () => {
    const dir = await makeTempDir();
    try {
      const a = join(dir, "a.txt");
      const b = join(dir, "b.txt");
      await writeFile(a, "hello world");
      await writeFile(b, "goodbye world");
      expect(await hashFile(a)).not.toBe(await hashFile(b));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("returns a 64-character hex SHA-256 digest", async () => {
    const dir = await makeTempDir();
    try {
      const a = join(dir, "a.txt");
      await writeFile(a, "content");
      const hash = await hashFile(a);
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
