// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for the version resolution module (src/version.js).
 *
 * Covers:
 *  - Property 7: Semver Tag Resolution Correctness (findLatestStable)
 *  - Property 8: Version Check Output Correctness (compareVersions)
 *  - Unit tests for version edge cases (findLatestStable, resolveVersion, fetchRemoteTags)
 *
 * fetchRemoteTags shells out to `git ls-remote --tags <repo>` via
 * `promisify(execFile)`. We mock `node:child_process` so the promisified
 * execFile resolves with canned `{ stdout, stderr }` output.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import fc from "fast-check";
import semver from "semver";

// Mock child_process. Because the module does `promisify(execFile)` at import
// time, our mocked execFile must follow the Node callback convention. We have
// it invoke the callback with `(null, { stdout, stderr })`; promisify (without a
// custom symbol) resolves with that first value, matching what the module
// destructures as `result.stdout`.
vi.mock("node:child_process", () => ({
  execFile: vi.fn(),
}));

import { execFile } from "node:child_process";
import {
  fetchRemoteTags,
  resolveVersion,
  findLatestStable,
  compareVersions,
} from "../src/version.js";

/** Make the mocked git command resolve with the given stdout. */
function setGitOutput(stdout) {
  execFile.mockImplementation((cmd, args, options, callback) => {
    callback(null, { stdout, stderr: "" });
  });
}

/** Make the mocked git command fail with the given error. */
function setGitError(err) {
  execFile.mockImplementation((cmd, args, options, callback) => {
    callback(err);
  });
}

beforeEach(() => {
  execFile.mockReset();
});

// ---------------------------------------------------------------------------
// fast-check generators for valid semver strings
// ---------------------------------------------------------------------------

const stableArb = fc
  .tuple(fc.nat({ max: 50 }), fc.nat({ max: 50 }), fc.nat({ max: 50 }))
  .map(([a, b, c]) => `${a}.${b}.${c}`);

const prereleaseArb = fc
  .tuple(
    fc.nat({ max: 50 }),
    fc.nat({ max: 50 }),
    fc.nat({ max: 50 }),
    fc.constantFrom("alpha", "beta", "rc"),
    fc.nat({ max: 20 })
  )
  .map(([a, b, c, id, n]) => `${a}.${b}.${c}-${id}.${n}`);

const versionArb = fc.oneof(stableArb, prereleaseArb);

// ===========================================================================
// Property 7: Semver Tag Resolution Correctness
// ===========================================================================

describe("Feature: dotkiro-fork, Property 7: Semver Tag Resolution Correctness", () => {
  it("findLatestStable returns the highest stable version (never a pre-release), >= all stable versions", () => {
    fc.assert(
      fc.property(fc.array(versionArb, { maxLength: 30 }), (versions) => {
        const result = findLatestStable(versions);

        const stable = versions.filter((v) => {
          const parsed = semver.parse(v);
          return parsed && parsed.prerelease.length === 0;
        });

        if (stable.length === 0) {
          // No stable versions present -> must be null
          expect(result).toBeNull();
          return;
        }

        // A stable version must be returned
        expect(result).not.toBeNull();
        // The returned value must itself be a valid, stable (non-pre-release) version
        const parsedResult = semver.parse(result);
        expect(parsedResult).not.toBeNull();
        expect(parsedResult.prerelease.length).toBe(0);

        // The returned value must be >= every stable version in the input
        for (const v of stable) {
          expect(semver.gte(result, v)).toBe(true);
        }
      }),
      { numRuns: 100 }
    );
  });

  it("returns null when the list contains only pre-release versions", () => {
    fc.assert(
      fc.property(
        fc.array(prereleaseArb, { minLength: 1, maxLength: 20 }),
        (versions) => {
          expect(findLatestStable(versions)).toBeNull();
        }
      ),
      { numRuns: 100 }
    );
  });

  it("operates on non-prefixed input (fetchRemoteTags strips the leading v)", () => {
    // fetchRemoteTags removes the `v` prefix before returning, so findLatestStable
    // always receives non-prefixed versions. Verify equivalence: stripping the v
    // prefix from a list yields the same selection as the bare versions.
    fc.assert(
      fc.property(fc.array(stableArb, { minLength: 1, maxLength: 20 }), (versions) => {
        const prefixed = versions.map((v) => "v" + v);
        const strippedByFetch = prefixed.map((v) => v.slice(1));

        const result = findLatestStable(strippedByFetch);
        expect(result).not.toBeNull();
        // Result is non-prefixed
        expect(result.startsWith("v")).toBe(false);
        // It is >= all the bare (non-prefixed) versions
        for (const v of versions) {
          expect(semver.gte(result, v)).toBe(true);
        }
      }),
      { numRuns: 100 }
    );
  });
});

// ===========================================================================
// Property 8: Version Check Output Correctness
// ===========================================================================

describe("Feature: dotkiro-fork, Property 8: Version Check Output Correctness", () => {
  it("returns 'update-available' iff latest > installed, 'up-to-date' when equal, 'ahead' when installed > latest", () => {
    // Pair generator that sometimes produces equal pairs so all branches are exercised.
    const pairArb = fc.oneof(
      fc.tuple(versionArb, versionArb),
      versionArb.map((v) => [v, v])
    );

    fc.assert(
      fc.property(pairArb, ([installed, latest]) => {
        const result = compareVersions(installed, latest);

        // "update-available" if and only if latest > installed
        const updateAvailable = semver.gt(latest, installed);
        expect(result === "update-available").toBe(updateAvailable);

        if (semver.eq(latest, installed)) {
          expect(result).toBe("up-to-date");
        } else if (semver.gt(installed, latest)) {
          expect(result).toBe("ahead");
        } else {
          expect(result).toBe("update-available");
        }
      }),
      { numRuns: 100 }
    );
  });
});

// ===========================================================================
// Unit tests for version edge cases
// ===========================================================================

describe("findLatestStable edge cases", () => {
  it("returns null for an empty list", () => {
    expect(findLatestStable([])).toBeNull();
  });

  it("returns null when every version is a pre-release", () => {
    expect(
      findLatestStable(["1.0.0-alpha.1", "2.0.0-beta.3", "1.5.0-rc.1"])
    ).toBeNull();
  });

  it("selects the highest stable version, ignoring pre-releases", () => {
    expect(
      findLatestStable(["1.0.0", "2.0.0-beta.1", "1.4.0", "1.4.0-rc.1"])
    ).toBe("1.4.0");
  });
});

describe("resolveVersion priority (no git calls)", () => {
  it("config.branch escape hatch returns { ref: branch, version: null } and does NOT call git", async () => {
    const result = await resolveVersion("https://example.com/repo.git", {
      branch: "main",
    });
    expect(result).toEqual({ ref: "main", version: null });
    expect(execFile).not.toHaveBeenCalled();
  });

  it("config.version normalizes the v prefix and returns { ref: 'v...', version: '...' } without calling git", async () => {
    const withV = await resolveVersion("https://example.com/repo.git", {
      version: "v1.4.0",
    });
    expect(withV).toEqual({ ref: "v1.4.0", version: "1.4.0" });
    expect(execFile).not.toHaveBeenCalled();

    const withoutV = await resolveVersion("https://example.com/repo.git", {
      version: "2.3.1",
    });
    expect(withoutV).toEqual({ ref: "v2.3.1", version: "2.3.1" });
    expect(execFile).not.toHaveBeenCalled();
  });

  it("branch takes precedence over version", async () => {
    const result = await resolveVersion("https://example.com/repo.git", {
      branch: "develop",
      version: "1.0.0",
    });
    expect(result).toEqual({ ref: "develop", version: null });
    expect(execFile).not.toHaveBeenCalled();
  });
});

describe("fetchRemoteTags parsing (mocked git ls-remote)", () => {
  const REPO = "https://example.com/repo.git";

  it("parses tags from '<sha>\\trefs/tags/<tag>' format, strips v prefix", async () => {
    const stdout = [
      "abc123\trefs/tags/v1.0.0",
      "aaa111\trefs/tags/v1.2.0",
      "bbb222\trefs/tags/2.0.0",
    ].join("\n");
    setGitOutput(stdout);

    const tags = await fetchRemoteTags(REPO);
    expect(tags).toEqual(["1.0.0", "1.2.0", "2.0.0"]);
  });

  it("ignores dereferenced '^{}' entries", async () => {
    const stdout = [
      "abc123\trefs/tags/v1.0.0",
      "def456\trefs/tags/v1.0.0^{}",
      "aaa111\trefs/tags/v2.0.0",
      "bbb222\trefs/tags/v2.0.0^{}",
    ].join("\n");
    setGitOutput(stdout);

    const tags = await fetchRemoteTags(REPO);
    expect(tags).toEqual(["1.0.0", "2.0.0"]);
  });

  it("filters out non-semver tags", async () => {
    const stdout = [
      "abc123\trefs/tags/v1.0.0",
      "ccc333\trefs/tags/not-a-version",
      "ddd444\trefs/tags/release-2024",
      "eee555\trefs/tags/v1.1.0",
    ].join("\n");
    setGitOutput(stdout);

    const tags = await fetchRemoteTags(REPO);
    expect(tags).toEqual(["1.0.0", "1.1.0"]);
  });

  it("handles a mix of stable, pre-release, dereferenced, and invalid tags", async () => {
    const stdout = [
      "h1\trefs/tags/v1.0.0",
      "h2\trefs/tags/v1.0.0^{}",
      "h3\trefs/tags/v1.2.0",
      "h4\trefs/tags/2.0.0",
      "h5\trefs/tags/not-a-version",
      "h6\trefs/tags/v1.1.0-beta.1",
      "", // blank line should be skipped
    ].join("\n");
    setGitOutput(stdout);

    const tags = await fetchRemoteTags(REPO);
    expect(tags).toEqual(["1.0.0", "1.2.0", "2.0.0", "1.1.0-beta.1"]);
  });

  it("returns an empty array when there are no tags", async () => {
    setGitOutput("");
    const tags = await fetchRemoteTags(REPO);
    expect(tags).toEqual([]);
  });

  it("throws a timeout error when git is killed / times out", async () => {
    setGitError({ killed: true, code: "ETIMEDOUT" });
    await expect(fetchRemoteTags(REPO, { timeout: 5000 })).rejects.toThrow(
      /Timed out/
    );
  });

  it("throws a descriptive error on other git failures", async () => {
    setGitError(new Error("network unreachable"));
    await expect(fetchRemoteTags(REPO)).rejects.toThrow(/Failed to fetch tags/);
  });
});

describe("resolveVersion auto-resolve path (mocked git ls-remote)", () => {
  const REPO = "https://example.com/repo.git";

  it("resolves the latest stable tag via fetchRemoteTags -> findLatestStable", async () => {
    const stdout = [
      "h1\trefs/tags/v1.0.0",
      "h2\trefs/tags/v2.0.0",
      "h3\trefs/tags/v1.5.0",
      "h4\trefs/tags/v3.0.0-beta.1",
    ].join("\n");
    setGitOutput(stdout);

    const result = await resolveVersion(REPO, {});
    expect(result).toEqual({ ref: "v2.0.0", version: "2.0.0" });
    expect(execFile).toHaveBeenCalled();
  });

  it("throws when no valid semver tags are found", async () => {
    setGitOutput("h1\trefs/tags/not-a-version\nh2\trefs/tags/release");
    await expect(resolveVersion(REPO, {})).rejects.toThrow(
      /No valid semver tags/
    );
  });

  it("throws when only pre-release tags exist (no stable version)", async () => {
    setGitOutput("h1\trefs/tags/v1.0.0-beta.1\nh2\trefs/tags/v2.0.0-rc.1");
    await expect(resolveVersion(REPO, {})).rejects.toThrow(
      /No valid semver tags/
    );
  });
});
