// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { execFile } from "node:child_process";
import { mkdir, readdir, copyFile, rm, readFile, writeFile, rmdir } from "node:fs/promises";
import { join, dirname, relative } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { updateDotkirorc, resolveTarget } from "./config.js";
import { resolveVersion } from "./version.js";
import { syncSource } from "./sync.js";
import { readManifest as readManifestV2, writeManifest as writeManifestV2, MANIFEST_FILENAME } from "./manifest.js";

const exec = promisify(execFile);
export const MANIFEST_PATH = MANIFEST_FILENAME;

const GITIGNORE_ENTRY = MANIFEST_PATH;

async function ensureGitignore(cwd) {
  const gitignorePath = join(cwd, ".gitignore");
  let content;
  try {
    content = await readFile(gitignorePath, "utf-8");
  } catch {
    console.log(`  No .gitignore found — consider adding "${GITIGNORE_ENTRY}" manually.`);
    return;
  }

  if (content.includes(GITIGNORE_ENTRY)) {
    return;
  }

  const newline = content.endsWith("\n") ? "" : "\n";
  await writeFile(gitignorePath, content + newline + GITIGNORE_ENTRY + "\n");
  console.log(`  Added "${GITIGNORE_ENTRY}" to .gitignore`);
}

async function filesEqual(a, b) {
  try {
    const [contentA, contentB] = await Promise.all([
      readFile(a),
      readFile(b),
    ]);
    return contentA.equals(contentB);
  } catch {
    return false;
  }
}

export async function copyDir(srcDir, destDir, label) {
  let entries;
  try {
    entries = await readdir(srcDir, { withFileTypes: true });
  } catch {
    return { added: 0, updated: 0, unchanged: 0, files: [] };
  }

  await mkdir(destDir, { recursive: true });

  let added = 0;
  let updated = 0;
  let unchanged = 0;
  const files = [];

  for (const entry of entries) {
    const srcPath = join(srcDir, entry.name);
    const destPath = join(destDir, entry.name);

    if (entry.isDirectory()) {
      const sub = await copyDir(srcPath, destPath, null);
      added += sub.added;
      updated += sub.updated;
      unchanged += sub.unchanged;
      files.push(...sub.files);
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      const equal = await filesEqual(srcPath, destPath);
      if (equal) {
        unchanged++;
      } else {
        const isNew = !(await readFile(destPath).then(() => true, () => false));
        await copyFile(srcPath, destPath);
        if (isNew) added++;
        else updated++;
      }
      files.push(destPath);
    }
  }

  if (label) {
    const total = added + updated + unchanged;
    if (total > 0) {
      const details = [];
      if (added > 0) details.push(`${added} added`);
      if (updated > 0) details.push(`${updated} updated`);
      if (unchanged > 0) details.push(`${unchanged} unchanged`);
      console.log(`  ${label}: ${details.join(", ")} → ${destDir}`);
    }
  }

  return { added, updated, unchanged, files };
}

/**
 * Read manifest from CWD in the OLD format (backward-compat).
 * Returns an object like { shared: [...], python: [...] }
 * Works with both v1 (types-as-object) and v2 (files map) formats on disk.
 */
export async function readManifest(cwd) {
  try {
    const content = await readFile(join(cwd, MANIFEST_PATH), "utf-8");
    const data = JSON.parse(content);

    // V2 format: has files as object and types as array
    if (data.files && typeof data.files === "object" && !Array.isArray(data.files) &&
        Array.isArray(data.types)) {
      // Convert v2 to old format for backward compat
      const result = {};
      // All files go to "shared" by default, type-specific files grouped by type
      const types = data.types || [];

      // Group files by type based on path patterns
      for (const [filePath] of Object.entries(data.files)) {
        let assignedType = "shared";
        for (const type of types) {
          if (filePath.includes(`/${type}/`) || filePath.includes(`steering/${type}/`)) {
            assignedType = type;
            break;
          }
        }
        if (!result[assignedType]) result[assignedType] = [];
        result[assignedType].push(filePath);
      }

      // Ensure all declared types appear even if empty
      if (Object.keys(result).length === 0 && Object.keys(data.files).length > 0) {
        result.shared = Object.keys(data.files);
      }

      return result;
    }

    // V1 format: { types: { shared: [...], python: [...] } }
    if (data.types && typeof data.types === "object" && !Array.isArray(data.types)) {
      return data.types;
    }

    // Legacy format: { files: [...] }
    if (data.files && Array.isArray(data.files)) {
      return { shared: data.files };
    }

    return {};
  } catch {
    return {};
  }
}

/**
 * Write manifest in the OLD format (backward-compat).
 * Writes { types: { shared: [...], python: [...] } }
 */
export async function writeManifest(cwd, types) {
  const manifestDir = dirname(join(cwd, MANIFEST_PATH));
  await mkdir(manifestDir, { recursive: true });
  await writeFile(
    join(cwd, MANIFEST_PATH),
    JSON.stringify({ types }, null, 2) + "\n"
  );
}

export async function removeFiles(cwd, files) {
  for (const filePath of files) {
    try {
      await rm(join(cwd, filePath), { force: true });
    } catch {
      // already gone
    }
  }

  // clean up empty directories, deepest first
  const dirs = new Set(files.map((f) => dirname(f)));
  const sorted = [...dirs].sort((a, b) => b.split("/").length - a.split("/").length);

  for (const dir of sorted) {
    try {
      await rmdir(join(cwd, dir));
    } catch {
      // not empty or doesn't exist
    }
  }
}

export async function init(config) {
  const { repo, branch, types, gitignore } = config;

  // Normalize sources: use config.sources if present, otherwise create single source from config.repo
  const sources = config.sources
    ? config.sources
    : repo
      ? [{ repo, prefix: null, version: config.version || null }]
      : null;

  if (!sources || sources.length === 0) {
    console.error(
      "No repo configured. Set it via --repo, .dotkirorc, or ~/.config/dotkiro/config.json"
    );
    process.exit(1);
  }

  const cwd = process.cwd();

  // Resolve the target directory (where synced files go)
  const targetDir = resolveTarget(config);

  // Read existing manifest from CWD (manifest always lives at project root)
  const existingManifest = await readManifestV2(cwd);

  let totalAdded = 0;
  let totalUpdated = 0;
  let totalUnchanged = 0;
  let totalSkipped = 0;
  let totalRemoved = 0;
  const allFiles = {};
  let resolvedVersion = null;

  for (const source of sources) {
    const tmpDir = join(tmpdir(), `cel-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    try {
      // Resolve version for this source
      const versionConfig = {};
      if (config.branch && config.branch !== "main") {
        versionConfig.branch = config.branch;
      } else if (source.version) {
        versionConfig.version = source.version;
      } else {
        // Use branch from config (which defaults to "main")
        versionConfig.branch = config.branch || "main";
      }

      const { ref, version } = await resolveVersion(source.repo, versionConfig);

      if (version) {
        resolvedVersion = version;
      }

      console.log(`Fetching from ${source.repo} (${ref})...`);

      await exec("git", [
        "clone",
        "--depth",
        "1",
        "--branch",
        ref,
        "--single-branch",
        source.repo,
        tmpDir,
      ]);

      // Use the new syncSource engine
      const syncResult = await syncSource(tmpDir, targetDir, {
        prefix: source.prefix || null,
        types: types || [],
        manifest: existingManifest,
        source: source.repo,
      });

      totalAdded += syncResult.added;
      totalUpdated += syncResult.updated;
      totalUnchanged += syncResult.unchanged;
      totalSkipped += syncResult.skipped;
      totalRemoved += syncResult.removed;

      // Merge sync result files into allFiles
      for (const file of syncResult.files) {
        allFiles[file.path] = {
          hash: file.hash,
          source: file.source || source.repo,
          prefix: file.prefix || source.prefix || null,
        };
      }
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }

  // Build the new manifest (written at CWD, not targetDir)
  const newManifest = {
    version: resolvedVersion || existingManifest.version || null,
    lastChecked: new Date().toISOString(),
    types: types || [],
    files: allFiles,
  };

  // Write the new manifest at project root (CWD)
  await writeManifestV2(cwd, newManifest);

  // persist declared types to .dotkirorc so the project manifest is the source of truth
  const declaredTypes = (types || []).filter((t) => t !== "shared");
  if (declaredTypes.length > 0) {
    await updateDotkirorc({ addTypes: declaredTypes });
  } else {
    await updateDotkirorc({ clearTypes: true });
  }

  // Print summary
  const total = totalAdded + totalUpdated + totalUnchanged;
  if (total === 0 && totalRemoved === 0) {
    console.log("No files found in the configured paths.");
  } else {
    const parts = [];
    if (totalAdded > 0) parts.push(`${totalAdded} added`);
    if (totalUpdated > 0) parts.push(`${totalUpdated} updated`);
    if (totalUnchanged > 0) parts.push(`${totalUnchanged} unchanged`);
    if (totalSkipped > 0) parts.push(`${totalSkipped} skipped`);
    if (totalRemoved > 0) parts.push(`${totalRemoved} removed`);
    console.log(`Done. ${parts.join(", ")}.`);
  }

  if (gitignore) {
    await ensureGitignore(cwd);
  }
}
