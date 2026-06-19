// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Manifest module for dotkiro CLI.
 * Manages .dotkiro-manifest.json files: reading, writing, migration from v1 to v2 format.
 */

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";

export const MANIFEST_FILENAME = ".dotkiro-manifest.json";

/**
 * Create an empty v2 manifest.
 * @returns {{version: null, lastChecked: null, types: string[], files: Object}}
 */
function emptyManifest() {
  return { version: null, lastChecked: null, types: [], files: {} };
}

/**
 * Migrate a v1 manifest to v2 format.
 * V1 format: { types: { shared: ["path1", "path2"], api: ["path3"] } }
 * V2 format: { version: null, lastChecked: null, types: [...non-shared], files: { path: { hash: null } } }
 * @param {object} raw - The raw v1 manifest object
 * @returns {{version: null, lastChecked: null, types: string[], files: Object}}
 */
export function migrateManifest(raw) {
  const manifest = emptyManifest();

  if (!raw || typeof raw !== "object" || !raw.types || typeof raw.types !== "object") {
    return manifest;
  }

  const types = new Set();
  const files = {};

  for (const [typeName, paths] of Object.entries(raw.types)) {
    if (typeName !== "shared") {
      types.add(typeName);
    }
    if (Array.isArray(paths)) {
      for (const filePath of paths) {
        if (typeof filePath === "string") {
          files[filePath] = { hash: null };
        }
      }
    }
  }

  manifest.types = [...types];
  manifest.files = files;
  return manifest;
}

/**
 * Detect if a raw object is in v1 format.
 * V1 format has a `types` key whose value is an object of arrays.
 * @param {object} raw
 * @returns {boolean}
 */
function isV1Format(raw) {
  if (!raw || typeof raw !== "object") return false;
  if (!raw.types || typeof raw.types !== "object" || Array.isArray(raw.types)) return false;
  // V2 has types as an array; v1 has types as an object with array values
  return true;
}

/**
 * Read the manifest from a target directory.
 * Auto-migrates v1 format to v2 format.
 * Returns an empty manifest on missing or malformed JSON.
 * @param {string} targetDir - The directory to read the manifest from
 * @returns {Promise<{version: string|null, lastChecked: string|null, types: string[], files: Object}>}
 */
export async function readManifest(targetDir) {
  try {
    const content = await readFile(join(targetDir, MANIFEST_FILENAME), "utf-8");
    const raw = JSON.parse(content);

    if (!raw || typeof raw !== "object") {
      return emptyManifest();
    }

    // Detect v1 format and auto-migrate
    if (isV1Format(raw)) {
      return migrateManifest(raw);
    }

    // Already v2 format - return as-is with defaults for missing fields
    return {
      version: raw.version ?? null,
      lastChecked: raw.lastChecked ?? null,
      types: Array.isArray(raw.types) ? raw.types : [],
      files: raw.files && typeof raw.files === "object" ? raw.files : {},
    };
  } catch {
    return emptyManifest();
  }
}

/**
 * Write the manifest to a target directory with 2-space indentation.
 * @param {string} targetDir - The directory to write the manifest to
 * @param {object} manifest - The manifest object to write
 * @returns {Promise<void>}
 */
export async function writeManifest(targetDir, manifest) {
  const filePath = join(targetDir, MANIFEST_FILENAME);
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true });
  await writeFile(filePath, JSON.stringify(manifest, null, 2) + "\n");
}

/**
 * Check if a relative path is managed by the manifest.
 * @param {object} manifest - The v2 manifest object
 * @param {string} relativePath - The relative path to check
 * @returns {boolean}
 */
export function isManaged(manifest, relativePath) {
  if (!manifest || !manifest.files || typeof manifest.files !== "object") {
    return false;
  }
  return Object.prototype.hasOwnProperty.call(manifest.files, relativePath);
}
