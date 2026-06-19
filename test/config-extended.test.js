// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fc from "fast-check";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir, homedir } from "node:os";
import { loadConfig, resolveTarget } from "../src/config.js";

// ─── Helpers ──────────────────────────────────────────────────────────────

async function makeTempDir() {
  const dir = join(
    tmpdir(),
    `dotkiro-cfg-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  await mkdir(dir, { recursive: true });
  return dir;
}

// fast-check generator for a semver string accepted by validateVersion
const semverArb = fc
  .tuple(fc.nat({ max: 99 }), fc.nat({ max: 99 }), fc.nat({ max: 99 }))
  .map(([a, b, c]) => `${a}.${b}.${c}`);

// fast-check generator for a single valid source entry
const sourceEntryArb = fc.record({
  repo: fc.string({ minLength: 1, maxLength: 40 }).map((s) => `https://example.com/${encodeURIComponent(s)}.git`),
  prefix: fc.stringMatching(/^[a-z0-9][a-z0-9._-]{0,10}$/),
});

const sourcesArb = fc.array(sourceEntryArb, { minLength: 1, maxLength: 5 });

// ─── Task 7.2 — Property 12: Configuration Layering Precedence ──────────────

describe("Feature: dotkiro-fork, Property 12: Configuration Layering Precedence", () => {
  const originalCwd = process.cwd;

  afterEach(() => {
    process.cwd = originalCwd;
  });

  // **Validates: Requirements 8.2, 10.6, 10.8**
  it("CLI scalar flags override overlapping project config keys; project-only keys are kept", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          projBranch: fc.string({ minLength: 1, maxLength: 20 }),
          cliBranch: fc.string({ minLength: 1, maxLength: 20 }),
          projVersion: semverArb,
        }),
        async ({ projBranch, cliBranch, projVersion }) => {
          const dir = await makeTempDir();
          const prev = process.cwd;
          process.cwd = () => dir;
          try {
            // Project config defines branch + version (project-only) + repo.
            await writeFile(
              join(dir, ".dotkirorc"),
              JSON.stringify({
                repo: "https://example.com/repo.git",
                branch: projBranch,
                version: projVersion,
              })
            );

            // CLI overrides branch only.
            const config = await loadConfig({ branch: cliBranch }, []);

            // Overlapping scalar key: CLI flag wins.
            expect(config.branch).toBe(cliBranch);
            // Project-only key: project config value is used.
            expect(config.version).toBe(projVersion);
          } finally {
            process.cwd = prev;
            await rm(dir, { recursive: true, force: true });
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  // **Validates: Requirements 10.8**
  it("sources arrays do NOT merge across layers — the highest-precedence layer's array wins entirely", async () => {
    await fc.assert(
      fc.asyncProperty(sourcesArb, sourcesArb, async (projectSources, cliSources) => {
        const dir = await makeTempDir();
        const prev = process.cwd;
        process.cwd = () => dir;
        try {
          // Project config provides one sources array.
          await writeFile(
            join(dir, ".dotkirorc"),
            JSON.stringify({ sources: projectSources })
          );

          // CLI flags provide a different sources array (higher precedence).
          const config = await loadConfig({ sources: cliSources }, []);

          // Result equals the CLI flags array entirely — never a merge.
          expect(config.sources).toEqual(cliSources);
          expect(config.sources).toHaveLength(cliSources.length);
          // It is not the concatenation of both layers.
          expect(config.sources.length).not.toBe(
            projectSources.length + cliSources.length
          );
        } finally {
          process.cwd = prev;
          await rm(dir, { recursive: true, force: true });
        }
      }),
      { numRuns: 100 }
    );
  });
});

// ─── Task 7.3 — Property 5: Target Path Resolution ──────────────────────────

describe("Feature: dotkiro-fork, Property 5: Target Path Resolution", () => {
  // **Validates: Requirements 2.1, 2.2, 2.4**
  it("returns an already-absolute target unchanged (never CWD-relative)", () => {
    fc.assert(
      fc.property(
        // arbitrary absolute paths starting with /
        fc
          .array(fc.stringMatching(/^[A-Za-z0-9._-]{1,12}$/), { minLength: 1, maxLength: 6 })
          .map((segments) => "/" + segments.join("/")),
        (target) => {
          const resolved = resolveTarget({ target });
          // resolveTarget returns the absolute target itself.
          expect(resolved).toBe(target);
          // and never prepends the CWD.
          expect(resolved.startsWith(process.cwd())).toBe(
            target.startsWith(process.cwd())
          );
        }
      ),
      { numRuns: 100 }
    );
  });

  // **Validates: Requirements 2.2**
  it("expands a leading tilde to the home directory", () => {
    const resolved = resolveTarget({ target: "~/foo" });
    expect(resolved.startsWith(homedir())).toBe(true);
    expect(resolved).toBe(join(homedir(), "foo"));
  });

  // **Validates: Requirements 2.4**
  it("returns CWD-relative .kiro when target is null or undefined", () => {
    expect(resolveTarget({ target: null })).toBe(join(process.cwd(), ".kiro"));
    expect(resolveTarget({})).toBe(join(process.cwd(), ".kiro"));
  });
});

// ─── Task 7.4 — Unit tests for config extension edge cases ──────────────────

describe("config extension edge cases", () => {
  const originalCwd = process.cwd;

  afterEach(() => {
    process.cwd = originalCwd;
  });

  it("expands tilde in resolveTarget for nested paths", () => {
    expect(resolveTarget({ target: "~/projects/shared" })).toBe(
      join(homedir(), "projects/shared")
    );
  });

  it("preserves config.sources as the source of truth when both repo and sources are present", async () => {
    process.cwd = () => "/tmp/dotkiro-cfg-nonexistent";
    const sources = [{ repo: "https://example.com/a.git", prefix: "a" }];
    const config = await loadConfig(
      { repo: "https://example.com/top.git", sources },
      []
    );
    // Both fields are kept, but sources is authoritative.
    expect(config.sources).toEqual(sources);
    expect(config.repo).toBe("https://example.com/top.git");
  });

  it("defaults to CWD-relative .kiro when no target is configured", () => {
    expect(resolveTarget({})).toBe(join(process.cwd(), ".kiro"));
  });

  it("throws when resolveTarget is given a relative target path", () => {
    expect(() => resolveTarget({ target: "relative/path" })).toThrow();
  });

  it("throws when neither repo nor sources is configured", async () => {
    process.cwd = () => "/tmp/dotkiro-cfg-nonexistent";
    await expect(loadConfig({}, [])).rejects.toThrow(
      "a repository source must be configured"
    );
  });
});
