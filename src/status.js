// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readManifest } from "./manifest.js";
import { resolveTarget } from "./config.js";

export async function status(config = {}) {
  // Read manifest from CWD (manifest always lives at project root)
  const cwd = process.cwd();
  const manifest = await readManifest(cwd);

  const fileCount = Object.keys(manifest.files).length;

  if (fileCount === 0 && !manifest.version) {
    console.log("No dotkiro files synced. Run `dotkiro init` to get started.");
    return;
  }

  // Show installed version
  if (manifest.version) {
    console.log(`Version: ${manifest.version}`);
  }

  // Show last checked timestamp
  if (manifest.lastChecked) {
    console.log(`Last checked: ${manifest.lastChecked}`);
  }

  // Show types
  if (manifest.types && manifest.types.length > 0) {
    console.log(`Types: ${manifest.types.join(", ")}`);
  }

  // Group files by type for per-type display
  const types = manifest.types || [];
  const typeFileCounts = {};

  for (const filePath of Object.keys(manifest.files)) {
    let assignedType = "shared";
    for (const type of types) {
      if (filePath.includes(`/${type}/`) || filePath.includes(`steering/${type}/`)) {
        assignedType = type;
        break;
      }
    }
    if (!typeFileCounts[assignedType]) typeFileCounts[assignedType] = 0;
    typeFileCounts[assignedType]++;
  }

  // Show per-type file counts
  for (const [type, count] of Object.entries(typeFileCounts)) {
    console.log(`  ${type}: ${count} file(s)`);
  }
  console.log(`Total: ${fileCount} file(s)`);

  // Multi-source: group files by their source field and show count per source
  const sourceGroups = {};
  for (const [filePath, fileRecord] of Object.entries(manifest.files)) {
    if (fileRecord && fileRecord.source) {
      const source = fileRecord.source;
      if (!sourceGroups[source]) {
        sourceGroups[source] = 0;
      }
      sourceGroups[source]++;
    }
  }

  const sourceKeys = Object.keys(sourceGroups);
  if (sourceKeys.length > 1) {
    console.log("Sources:");
    for (const [source, count] of Object.entries(sourceGroups)) {
      console.log(`  ${source}: ${count} file(s)`);
    }
  }
}
