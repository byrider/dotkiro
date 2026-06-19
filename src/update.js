// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readManifest } from "./manifest.js";
import { loadConfig } from "./config.js";
import { init } from "./init.js";

export async function update(cliFlags) {
  const cwd = process.cwd();

  // Read manifest from CWD (manifest always lives at project root)
  const manifest = await readManifest(cwd);

  // Get types from manifest.types (the v2 field, an array)
  const previousTypes = manifest.types || [];

  // If manifest is empty (no version and no files) → print message and return
  if (!manifest.version && Object.keys(manifest.files).length === 0) {
    console.log("Nothing to update — no dotkiro manifest found. Run `dotkiro init` first.");
    return;
  }

  // Load config with the types from the manifest
  const config = await loadConfig(cliFlags, previousTypes);
  await init(config);
}
