// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Version resolution module for dotkiro CLI.
 * Handles semver tag resolution via `git ls-remote --tags`, latest-stable selection,
 * version comparison, and version resolution priority logic.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import semver from "semver";

const execFileAsync = promisify(execFile);

/**
 * Query remote tags and return all valid semver tags.
 * Shells out to `git ls-remote --tags <repo>`, parses output lines
 * (format: `<sha>\trefs/tags/<tagname>`), filters to valid semver tags
 * (ignoring `^{}` dereferenced tag entries), and returns an array of
 * version strings WITHOUT `v` prefix.
 *
 * @param {string} repo - Git repository URL
 * @param {object} [options] - Options object
 * @param {number} [options.timeout=5000] - Timeout in milliseconds (default 5 seconds)
 * @returns {Promise<string[]>} Array of semver version strings (without v prefix)
 */
export async function fetchRemoteTags(repo, options = {}) {
  const { timeout = 5000 } = options;

  let stdout;
  try {
    const result = await execFileAsync("git", ["ls-remote", "--tags", repo], {
      timeout,
    });
    stdout = result.stdout;
  } catch (err) {
    if (err.killed || err.code === "ETIMEDOUT") {
      throw new Error(
        `Timed out querying tags from ${repo} (exceeded ${timeout}ms)`
      );
    }
    throw new Error(
      `Failed to fetch tags from ${repo}: ${err.message || "network error"}`
    );
  }

  const versions = [];
  const lines = stdout.split("\n");

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Skip dereferenced tag entries (e.g., refs/tags/v1.0.0^{})
    if (trimmed.endsWith("^{}")) continue;

    // Parse format: <sha>\trefs/tags/<tagname>
    const parts = trimmed.split("\t");
    if (parts.length < 2) continue;

    const ref = parts[1];
    const tagPrefix = "refs/tags/";
    if (!ref.startsWith(tagPrefix)) continue;

    const tagName = ref.slice(tagPrefix.length);

    // Strip v prefix for parsing
    const cleaned = tagName.startsWith("v") ? tagName.slice(1) : tagName;

    // Validate as semver
    if (semver.valid(cleaned)) {
      versions.push(cleaned);
    }
  }

  return versions;
}

/**
 * Find the latest stable (non-pre-release) semver tag.
 * Takes an array of semver strings (without v prefix), filters out
 * pre-release versions, sorts by semver precedence, and returns the highest.
 *
 * @param {string[]} versions - Array of semver strings (without v prefix)
 * @returns {string|null} Highest stable version or null if no stable versions exist
 */
export function findLatestStable(versions) {
  const stable = versions.filter((v) => {
    const parsed = semver.parse(v);
    return parsed && parsed.prerelease.length === 0;
  });

  if (stable.length === 0) return null;

  stable.sort(semver.compare);
  return stable[stable.length - 1];
}

/**
 * Resolve the version to clone.
 * Priority:
 *   1. config.branch (escape hatch) -> return { ref: config.branch, version: null }
 *   2. config.version (explicit) -> normalize (strip v prefix), return { ref: "v" + normalized, version: normalized }
 *   3. Auto-resolve -> fetchRemoteTags -> findLatestStable -> return { ref: "v" + latest, version: latest }
 *
 * @param {string} repo - Git repository URL
 * @param {object} config - Configuration object
 * @param {string} [config.branch] - Branch name override (escape hatch)
 * @param {string} [config.version] - Explicit version to use
 * @param {object} [options] - Options passed through to fetchRemoteTags
 * @param {number} [options.timeout] - Timeout for fetchRemoteTags
 * @returns {Promise<{ref: string, version: string|null}>}
 */
export async function resolveVersion(repo, config, options = {}) {
  // Priority 1: branch override (escape hatch)
  if (config.branch) {
    return { ref: config.branch, version: null };
  }

  // Priority 2: explicit version
  if (config.version) {
    const normalized = config.version.startsWith("v")
      ? config.version.slice(1)
      : config.version;
    return { ref: "v" + normalized, version: normalized };
  }

  // Priority 3: auto-resolve latest stable tag
  const versions = await fetchRemoteTags(repo, options);
  const latest = findLatestStable(versions);

  if (!latest) {
    throw new Error(`No valid semver tags found in ${repo}`);
  }

  return { ref: "v" + latest, version: latest };
}

/**
 * Compare two version strings using semver comparison.
 *
 * @param {string} installed - Currently installed version string
 * @param {string} latest - Latest available version string
 * @returns {"up-to-date" | "update-available" | "ahead"}
 */
export function compareVersions(installed, latest) {
  const cmp = semver.compare(latest, installed);

  if (cmp > 0) return "update-available";
  if (cmp === 0) return "up-to-date";
  return "ahead";
}
