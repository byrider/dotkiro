// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { readManifest, writeManifest } from "./manifest.js";
import { resolveVersion } from "./version.js";
import { syncSource } from "./sync.js";
import { resolveTarget, updateDotkirorc } from "./config.js";
import { validateTypeName } from "./validate.js";
import { copyDir } from "./init.js";

const exec = promisify(execFile);

export async function add(config) {
  const { repo, branch, types } = config;

  // Normalize sources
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

  if (!types || types.length === 0) {
    console.error("Usage: dotkiro add <types...>");
    process.exit(1);
  }

  // Validate type names
  for (const type of types) {
    const result = validateTypeName(type);
    if (!result.valid) {
      console.error(`Invalid type name "${type}": ${result.error}`);
      process.exit(1);
    }
  }

  // Resolve target directory
  const targetDir = resolveTarget(config);

  // Read existing manifest from CWD (manifest always lives at project root,
  // consistent with init/update/remove). The file paths stored inside are
  // relative to targetDir.
  const cwd = process.cwd();
  const manifest = await readManifest(cwd);

  let totalAdded = 0;
  let totalUpdated = 0;
  let totalUnchanged = 0;
  let totalSkipped = 0;

  const allFiles = { ...manifest.files };

  for (const source of sources) {
    const tmpDir = join(tmpdir(), `cel-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    try {
      // Resolve version for this source
      const versionConfig = {};
      if (config.branch && config.branch !== "main") {
        versionConfig.branch = config.branch;
      } else if (!source.version) {
        versionConfig.branch = config.branch || "main";
      }
      if (source.version) {
        versionConfig.version = source.version;
      }

      const { ref } = await resolveVersion(source.repo, versionConfig);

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

      // Use syncSource but only for the type-specific paths (not shared)
      const syncResult = await syncSource(tmpDir, targetDir, {
        prefix: source.prefix || null,
        types: types,
        manifest: manifest,
        source: source.repo,
      });

      totalAdded += syncResult.added;
      totalUpdated += syncResult.updated;
      totalUnchanged += syncResult.unchanged;
      totalSkipped += syncResult.skipped;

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

  // Write updated manifest
  const updatedManifest = {
    version: manifest.version,
    lastChecked: manifest.lastChecked,
    types: [...new Set([...(manifest.types || []), ...types])],
    files: allFiles,
  };
  await writeManifest(cwd, updatedManifest);

  // update .dotkirorc so the project manifest declares these types
  await updateDotkirorc({ addTypes: types });

  const total = totalAdded + totalUpdated + totalUnchanged;
  if (total === 0) {
    console.log(`No files found for ${types.join(", ")}.`);
  } else {
    const parts = [];
    if (totalAdded > 0) parts.push(`${totalAdded} added`);
    if (totalUpdated > 0) parts.push(`${totalUpdated} updated`);
    if (totalUnchanged > 0) parts.push(`${totalUnchanged} unchanged`);
    if (totalSkipped > 0) parts.push(`${totalSkipped} skipped`);
    console.log(`Done. ${parts.join(", ")}.`);
  }
}
