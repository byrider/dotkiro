// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Check command module for dotkiro CLI.
 * Checks configured source(s) for available version updates.
 */

import { join } from "node:path";
import { homedir } from "node:os";
import { fetchRemoteTags, findLatestStable, compareVersions } from "./version.js";
import { readManifest } from "./manifest.js";
import { loadConfig } from "./config.js";

/**
 * Resolve the target directory from config.
 * If config has a `target` field, expand tilde and use it.
 * Otherwise default to join(process.cwd(), '.kiro').
 * @param {object} config - Resolved config object
 * @returns {string} Absolute path to target directory
 */
function resolveTarget(config) {
  if (config.target) {
    let target = config.target;
    if (target.startsWith("~")) {
      target = join(homedir(), target.slice(1));
    }
    return target;
  }
  return join(process.cwd(), ".kiro");
}

/**
 * Check a single source for updates.
 * @param {string} repo - Source repository URL
 * @param {string} installedVersion - Currently installed version string
 * @param {object} [options] - Options (unused currently, reserved for future use)
 * @returns {Promise<{updateAvailable: boolean, installed: string, latest: string}>}
 */
export async function checkSource(repo, installedVersion, options) {
  const tags = await fetchRemoteTags(repo, { timeout: 5000 });
  const latest = findLatestStable(tags);

  if (!latest) {
    // No stable tags found — treat as up-to-date
    return { updateAvailable: false, installed: installedVersion, latest: installedVersion };
  }

  const comparison = compareVersions(installedVersion, latest);
  return {
    updateAvailable: comparison === "update-available",
    installed: installedVersion,
    latest,
  };
}

/**
 * Run the version check command.
 * @param {object} options - Command options
 * @param {boolean} [options.json] - Output result as JSON
 * @param {string} [options.repo] - Override configured repo URL
 * @param {string} [options.target] - Override target directory
 * @returns {Promise<void>}
 */
export async function check(options = {}) {
  const config = await loadConfig({ target: options.target }, []);

  const targetDir = resolveTarget(config);
  const manifest = await readManifest(targetDir);

  if (!manifest.version) {
    console.error("No dotkiro manifest found. Run `dotkiro init` first.");
    process.exit(1);
  }

  const installedVersion = manifest.version;

  // Determine which sources to check
  let sources;
  if (options.repo) {
    // Single repo override via --repo flag
    sources = [{ repo: options.repo }];
  } else if (config.sources && Array.isArray(config.sources) && config.sources.length > 0) {
    // Multi-source mode
    sources = config.sources;
  } else if (config.repo) {
    // Single configured repo
    sources = [{ repo: config.repo }];
  } else {
    console.error("No repository source configured.");
    process.exit(1);
  }

  // Check each source
  const results = [];
  for (const source of sources) {
    try {
      const result = await checkSource(source.repo, installedVersion, options);
      results.push(result);
    } catch (err) {
      if (err.message && err.message.includes("Timed out")) {
        process.exit(1);
      }
      console.error(`Error checking ${source.repo}: ${err.message}`);
      process.exit(1);
    }
  }

  // Output results
  if (options.json) {
    if (results.length === 1) {
      console.log(JSON.stringify(results[0]));
    } else {
      console.log(JSON.stringify(results));
    }
  } else {
    for (const result of results) {
      if (result.updateAvailable) {
        console.log(
          `\u26A0\uFE0F  Kiro config update available: ${result.installed} \u2192 ${result.latest}. Run 'dotkiro update'.`
        );
      }
      // If up-to-date, produce no output
    }
  }
}
