// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Sync engine module for dotkiro CLI.
 * Handles recursive copy of all file types, prefix namespacing,
 * content-based comparison via SHA-256 hashing, and stale file removal.
 */

import { createHash } from "node:crypto";
import { readFile, readdir, mkdir, copyFile, rm, access } from "node:fs/promises";
import { join, relative, dirname, basename } from "node:path";
import { isUnmanagedConflict } from "./conflict.js";
import { isManaged } from "./manifest.js";

/** The five convention directories */
export const SYNC_DIRS = ["steering", "skills", "agents", "prompts", "hooks"];

/**
 * Compute SHA-256 hash of file content.
 * @param {string} filePath - Absolute path to file
 * @returns {Promise<string>} Hex digest string
 */
export async function hashFile(filePath) {
  const content = await readFile(filePath);
  return createHash("sha256").update(content).digest("hex");
}

/**
 * Recursively copy all files (any extension, any nesting depth) from srcDir to destDir.
 * Compares content via SHA-256 hash to detect changes.
 * @param {string} srcDir - Source directory to copy from
 * @param {string} destDir - Destination directory to copy to
 * @param {object} manifest - Current manifest for managed file detection
 * @param {object} [options] - { prefix?: string, type?: string, targetDir: string, source?: string }
 * @returns {Promise<{added: number, updated: number, unchanged: number, skipped: number, files: Array<{path: string, hash: string, source?: string, prefix?: string}>}>}
 */
export async function syncDir(srcDir, destDir, manifest, options = {}) {
  const { targetDir, source, prefix } = options;
  const result = { added: 0, updated: 0, unchanged: 0, skipped: 0, files: [] };

  let entries;
  try {
    entries = await readdir(srcDir, { withFileTypes: true });
  } catch {
    // Source directory doesn't exist — skip silently
    return result;
  }

  await mkdir(destDir, { recursive: true });

  for (const entry of entries) {
    const srcPath = join(srcDir, entry.name);
    const destPath = join(destDir, entry.name);

    if (entry.isDirectory()) {
      const sub = await syncDir(srcPath, destPath, manifest, options);
      result.added += sub.added;
      result.updated += sub.updated;
      result.unchanged += sub.unchanged;
      result.skipped += sub.skipped;
      result.files.push(...sub.files);
    } else if (entry.isFile()) {
      const srcHash = await hashFile(srcPath);
      const relativePath = relative(targetDir, destPath);

      // Check if the target file exists
      let targetExists = false;
      let targetHash = null;
      try {
        await access(destPath);
        targetExists = true;
        targetHash = await hashFile(destPath);
      } catch {
        // File doesn't exist at target
      }

      if (!targetExists) {
        // File doesn't exist: copy and mark as added
        await mkdir(dirname(destPath), { recursive: true });
        await copyFile(srcPath, destPath);
        result.added++;
        result.files.push({ path: relativePath, hash: srcHash, source, prefix });
      } else if (srcHash !== targetHash) {
        // File exists and hash differs: check for unmanaged conflict
        const conflict = await isUnmanagedConflict(destPath, manifest, targetDir);
        if (conflict) {
          // Unmanaged file: skip with warning
          console.warn(`  ⚠ Skipped (unmanaged): ${relativePath}`);
          result.skipped++;
        } else {
          // Managed file with different content: overwrite
          await copyFile(srcPath, destPath);
          result.updated++;
          result.files.push({ path: relativePath, hash: srcHash, source, prefix });
        }
      } else {
        // File exists and hash matches: unchanged
        result.unchanged++;
        result.files.push({ path: relativePath, hash: srcHash, source, prefix });
      }
    }
  }

  return result;
}

/**
 * Compute the destination directory for a given sync directory category.
 * Applies prefix-based path routing per the design:
 * - steering (with prefix) → {target}/steering/{prefix}/
 * - steering (no prefix) → {target}/steering/
 * - skills (with prefix) → {target}/skills/{prefix}/
 * - skills (no prefix) → {target}/skills/
 * - hooks (with prefix) → {target}/hooks/{prefix}/
 * - hooks (no prefix) → {target}/hooks/
 * - agents (with prefix) → {target}/agents/ (prefix applied to filename)
 * - agents (no prefix) → {target}/agents/
 * - prompts (with prefix) → {target}/prompts/ (prefix applied to filename)
 * - prompts (no prefix) → {target}/prompts/
 *
 * For type-based directories:
 * - {type}/steering/ (with prefix) → {target}/steering/{prefix}{type}/
 * - {type}/steering/ (no prefix) → {target}/steering/{type}/
 * - {type}/skills/ (with prefix) → {target}/skills/{prefix}/
 * - {type}/skills/ (no prefix) → {target}/skills/
 * - {type}/agents/ → same as shared agents
 * - {type}/prompts/ → same as shared prompts
 * - {type}/hooks/ (with prefix) → {target}/hooks/{prefix}/
 * - {type}/hooks/ (no prefix) → {target}/hooks/
 */
function computeDestDir(targetDir, dirName, prefix, type) {
  const dirCategory = dirName; // steering, skills, agents, prompts, hooks

  if (type) {
    // Type-specific directories
    switch (dirCategory) {
      case "steering":
        if (prefix) {
          return join(targetDir, "steering", `${prefix}${type}`);
        }
        return join(targetDir, "steering", type);
      case "skills":
        if (prefix) {
          return join(targetDir, "skills", prefix);
        }
        return join(targetDir, "skills");
      case "agents":
        return join(targetDir, "agents");
      case "prompts":
        return join(targetDir, "prompts");
      case "hooks":
        if (prefix) {
          return join(targetDir, "hooks", prefix);
        }
        return join(targetDir, "hooks");
      default:
        return join(targetDir, dirCategory);
    }
  } else {
    // Shared (non-type) directories
    switch (dirCategory) {
      case "steering":
        if (prefix) {
          return join(targetDir, "steering", prefix);
        }
        return join(targetDir, "steering");
      case "skills":
        if (prefix) {
          return join(targetDir, "skills", prefix);
        }
        return join(targetDir, "skills");
      case "hooks":
        if (prefix) {
          return join(targetDir, "hooks", prefix);
        }
        return join(targetDir, "hooks");
      case "agents":
        return join(targetDir, "agents");
      case "prompts":
        return join(targetDir, "prompts");
      default:
        return join(targetDir, dirCategory);
    }
  }
}

/**
 * Recursively copy files with prefix applied to filenames (for agents/prompts).
 * When prefix is set, each filename gets the prefix prepended: {prefix}-{filename}
 * @param {string} srcDir
 * @param {string} destDir
 * @param {object} manifest
 * @param {string} prefix
 * @param {object} options - { targetDir, source }
 * @returns {Promise<{added: number, updated: number, unchanged: number, skipped: number, files: Array}>}
 */
async function syncDirWithFilenamePrefix(srcDir, destDir, manifest, prefix, options) {
  const { targetDir, source } = options;
  const result = { added: 0, updated: 0, unchanged: 0, skipped: 0, files: [] };

  let entries;
  try {
    entries = await readdir(srcDir, { withFileTypes: true });
  } catch {
    return result;
  }

  await mkdir(destDir, { recursive: true });

  for (const entry of entries) {
    const srcPath = join(srcDir, entry.name);

    if (entry.isDirectory()) {
      // For subdirectories, recurse but apply filename prefix to files within
      const subDestDir = join(destDir, entry.name);
      const sub = await syncDirWithFilenamePrefix(srcPath, subDestDir, manifest, prefix, options);
      result.added += sub.added;
      result.updated += sub.updated;
      result.unchanged += sub.unchanged;
      result.skipped += sub.skipped;
      result.files.push(...sub.files);
    } else if (entry.isFile()) {
      const destFileName = `${prefix}-${entry.name}`;
      const destPath = join(destDir, destFileName);
      const srcHash = await hashFile(srcPath);
      const relativePath = relative(targetDir, destPath);

      let targetExists = false;
      let targetHash = null;
      try {
        await access(destPath);
        targetExists = true;
        targetHash = await hashFile(destPath);
      } catch {
        // File doesn't exist
      }

      if (!targetExists) {
        await mkdir(dirname(destPath), { recursive: true });
        await copyFile(srcPath, destPath);
        result.added++;
        result.files.push({ path: relativePath, hash: srcHash, source, prefix });
      } else if (srcHash !== targetHash) {
        const conflict = await isUnmanagedConflict(destPath, manifest, targetDir);
        if (conflict) {
          console.warn(`  ⚠ Skipped (unmanaged): ${relativePath}`);
          result.skipped++;
        } else {
          await copyFile(srcPath, destPath);
          result.updated++;
          result.files.push({ path: relativePath, hash: srcHash, source, prefix });
        }
      } else {
        result.unchanged++;
        result.files.push({ path: relativePath, hash: srcHash, source, prefix });
      }
    }
  }

  return result;
}

/**
 * Perform a full sync for a single source repository.
 * Iterates over all SYNC_DIRS, applies type-based path routing,
 * respects prefix namespacing, and detects/removes stale files.
 * @param {string} cloneDir - Path to shallow clone
 * @param {string} targetDir - Resolved target directory
 * @param {object} options - { prefix?: string|null, types: string[], manifest, source?: string }
 * @returns {Promise<{added: number, updated: number, unchanged: number, skipped: number, removed: number, staleFiles: string[], files: Array<{path: string, hash: string, source?: string, prefix?: string}>}>}
 */
export async function syncSource(cloneDir, targetDir, options = {}) {
  const { prefix = null, types = [], manifest, source } = options;

  const aggregated = {
    added: 0,
    updated: 0,
    unchanged: 0,
    skipped: 0,
    removed: 0,
    staleFiles: [],
    files: [],
  };

  // Track all synced file paths for stale detection
  const syncedPaths = new Set();

  /**
   * Sync a single directory with appropriate routing
   */
  async function syncOneDir(srcDir, dirName, type) {
    const destDir = computeDestDir(targetDir, dirName, prefix, type);
    const needsFilenamePrefix = prefix && (dirName === "agents" || dirName === "prompts");

    let result;
    if (needsFilenamePrefix) {
      result = await syncDirWithFilenamePrefix(srcDir, destDir, manifest, prefix, {
        targetDir,
        source,
      });
    } else {
      result = await syncDir(srcDir, destDir, manifest, {
        prefix,
        type: type || undefined,
        targetDir,
        source,
      });
    }

    aggregated.added += result.added;
    aggregated.updated += result.updated;
    aggregated.unchanged += result.unchanged;
    aggregated.skipped += result.skipped;
    aggregated.files.push(...result.files);

    for (const file of result.files) {
      syncedPaths.add(file.path);
    }
  }

  // Process shared directories (top-level SYNC_DIRS)
  for (const dirName of SYNC_DIRS) {
    const srcDir = join(cloneDir, dirName);
    await syncOneDir(srcDir, dirName, null);
  }

  // Process type-specific directories
  for (const type of types) {
    for (const dirName of SYNC_DIRS) {
      const srcDir = join(cloneDir, type, dirName);
      await syncOneDir(srcDir, dirName, type);
    }
  }

  // Detect and remove stale files
  // Stale files are those in the manifest (matching this source/prefix) but not in current sync
  if (manifest && manifest.files) {
    for (const [filePath, fileRecord] of Object.entries(manifest.files)) {
      // Only consider files from the same source/prefix
      const matchesSource = !source || fileRecord.source === source;
      const matchesPrefix = (prefix === null && (!fileRecord.prefix || fileRecord.prefix === null)) ||
        fileRecord.prefix === prefix;

      if (matchesSource && matchesPrefix && !syncedPaths.has(filePath)) {
        // This file was previously synced from this source but is no longer in the source
        const absolutePath = join(targetDir, filePath);
        try {
          await rm(absolutePath, { force: true });
          aggregated.removed++;
          aggregated.staleFiles.push(filePath);
        } catch {
          // File may already be gone
        }
      }
    }
  }

  return aggregated;
}
