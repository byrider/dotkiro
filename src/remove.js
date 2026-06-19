// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { rm, rmdir, access } from "node:fs/promises";
import { join, dirname } from "node:path";
import { readManifest, writeManifest, MANIFEST_FILENAME } from "./manifest.js";
import { updateDotkirorc, resolveTarget } from "./config.js";
import { removeFiles, MANIFEST_PATH } from "./init.js";

/**
 * Resolve a manifest-relative file path to an absolute path on disk.
 *
 * The v2 manifest stores paths relative to the target directory (e.g.
 * "steering/code-style.md"), while legacy v1 manifests stored paths relative
 * to the project root (e.g. ".kiro/steering/code-style.md"). To support both,
 * resolve against the target dir first and fall back to the project root.
 *
 * @param {string} filePath - Manifest-relative file path
 * @param {string} cwd - Project root
 * @param {string} targetDir - Resolved target directory
 * @returns {Promise<string>} Absolute path that exists, or the target-relative path if neither exists
 */
async function resolveExisting(filePath, cwd, targetDir) {
  const targetCandidate = join(targetDir, filePath);
  const cwdCandidate = join(cwd, filePath);
  try {
    await access(targetCandidate);
    return targetCandidate;
  } catch {
    // fall through
  }
  try {
    await access(cwdCandidate);
    return cwdCandidate;
  } catch {
    // neither exists — default to target-relative path (no-op removal)
    return targetCandidate;
  }
}

export async function remove(types, config = {}) {
  const cwd = process.cwd();

  // Resolve the target directory (where synced files physically live).
  const targetDir = resolveTarget(config);

  // Read manifest from CWD (manifest always lives at project root)
  const manifest = await readManifest(cwd);

  // If no files tracked, nothing to remove
  if (Object.keys(manifest.files).length === 0) {
    console.log("Nothing to remove — no dotkiro manifest found.");
    return;
  }

  // Determine which types to remove
  const allTypes = manifest.types || [];
  const typesToRemove = types.length > 0 ? types : [...allTypes, "shared"];

  // If no types specified, remove everything
  const removeAll = types.length === 0;

  let totalRemoved = 0;
  const filesToKeep = {};
  const filesToRemove = [];

  if (removeAll) {
    // Remove all managed files
    for (const [filePath] of Object.entries(manifest.files)) {
      filesToRemove.push(filePath);
    }
  } else {
    // Find files that belong to the types we want to remove
    // Track which types actually had files
    const typesWithFiles = new Set();

    for (const [filePath, fileRecord] of Object.entries(manifest.files)) {
      let belongsToRemovedType = false;

      for (const type of typesToRemove) {
        // Check if the file path contains the type in its path structure
        // e.g., "steering/api/" for type "api", or "steering/prefix-api/" for prefixed type
        if (
          filePath.includes(`/${type}/`) ||
          filePath.includes(`steering/${type}/`) ||
          filePath.includes(`-${type}/`)
        ) {
          belongsToRemovedType = true;
          typesWithFiles.add(type);
          break;
        }
      }

      if (belongsToRemovedType) {
        filesToRemove.push(filePath);
      } else {
        filesToKeep[filePath] = fileRecord;
      }
    }

    // Report types that had no files
    for (const type of typesToRemove) {
      if (!typesWithFiles.has(type)) {
        console.log(`  No files found for type "${type}" — skipping.`);
      }
    }
  }

  // Remove files from disk. Manifest paths may be relative to the target dir
  // (v2) or the project root (legacy v1); resolveExisting handles both.
  const removedAbsPaths = [];
  for (const filePath of filesToRemove) {
    const absPath = await resolveExisting(filePath, cwd, targetDir);
    try {
      await rm(absPath, { force: true });
      totalRemoved++;
      removedAbsPaths.push(absPath);
    } catch {
      // already gone
    }
  }

  // Clean up empty directories, deepest first (using the resolved absolute paths)
  const dirs = new Set(removedAbsPaths.map((f) => dirname(f)));
  const sorted = [...dirs].sort((a, b) => b.split("/").length - a.split("/").length);
  for (const dir of sorted) {
    try {
      await rmdir(dir);
    } catch {
      // not empty or doesn't exist
    }
  }

  if (removeAll) {
    // Remove the manifest file too (at CWD)
    try {
      await rm(join(cwd, MANIFEST_FILENAME), { force: true });
    } catch {
      // already gone
    }
  } else {
    // Update manifest: keep remaining files and remove the types from the types array
    const remainingTypes = (manifest.types || []).filter((t) => !typesToRemove.includes(t));
    const updatedManifest = {
      version: manifest.version,
      lastChecked: manifest.lastChecked,
      types: remainingTypes,
      files: filesToKeep,
    };
    await writeManifest(cwd, updatedManifest);
  }

  if (totalRemoved === 0) {
    console.log("Nothing to remove.");
  } else {
    const label = types.length > 0 ? types.join(", ") : "all";
    console.log(`Removed ${totalRemoved} file(s) (${label}).`);
  }

  // update .dotkirorc to reflect the removal
  if (types.length > 0) {
    await updateDotkirorc({ removeTypes: types });
  } else {
    await updateDotkirorc({ clearTypes: true });
  }
}
