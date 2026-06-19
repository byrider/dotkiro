// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Conflict detection module for dotkiro CLI.
 * Detects conflicts between sync operations and existing files.
 */

import { access } from "node:fs/promises";
import { relative } from "node:path";
import { isManaged } from "./manifest.js";

/**
 * Check if a target path is occupied by an unmanaged file.
 * Returns true if the file exists AND is NOT tracked in the manifest.
 * Returns false if the file does not exist (no conflict).
 * @param {string} targetPath - Absolute path to check
 * @param {object} manifest - The v2 manifest object
 * @param {string} targetDir - Base target directory for relative path calculation
 * @returns {Promise<boolean>}
 */
export async function isUnmanagedConflict(targetPath, manifest, targetDir) {
  try {
    await access(targetPath);
  } catch {
    // File does not exist — no conflict
    return false;
  }

  // File exists — check if it's managed
  const relativePath = relative(targetDir, targetPath);
  return !isManaged(manifest, relativePath);
}

/**
 * Check for path collisions between multiple sources.
 * @param {Map<string, string>} pathToSource - Map of target paths to source repo URLs
 * @param {string} newPath - New path being added
 * @param {string} newSource - Source repo URL for the new path
 * @returns {{conflict: boolean, existingSource?: string}}
 */
export function checkSourceConflict(pathToSource, newPath, newSource) {
  if (pathToSource.has(newPath) && pathToSource.get(newPath) !== newSource) {
    return { conflict: true, existingSource: pathToSource.get(newPath) };
  }
  return { conflict: false };
}
