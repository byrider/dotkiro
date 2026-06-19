// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import {
  validateTarget,
  validateVersion,
  validateSources,
  validatePrefix,
  validateTypeName,
} from "./validate.js";

const DEFAULTS = {
  branch: "main",
  target: null,    // null = use CWD-relative .kiro/
  version: null,   // null = resolve latest tag
  sources: null,   // null = use top-level repo field
};

const VALID_TYPE = /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/i;

/**
 * Resolve the effective target directory.
 * @param {object} config - Resolved config
 * @returns {string} Absolute path to target directory
 */
export function resolveTarget(config) {
  if (config.target === null || config.target === undefined) {
    return join(process.cwd(), ".kiro");
  }

  let target = config.target;

  // Expand tilde
  if (target.startsWith("~")) {
    target = join(homedir(), target.slice(1));
  }

  // Validate with validateTarget
  const result = validateTarget(target);
  if (!result.valid) {
    throw new Error(result.error);
  }

  return target;
}

/**
 * Build sync paths for all five convention directories.
 * @param {string[]} types - Type names to include
 * @param {string|null} prefix - Namespace prefix for multi-source
 * @returns {PathEntry[]}
 */
export function buildPaths(types, prefix = null) {
  const paths = [];

  if (prefix) {
    // With prefix: steering → {target}/steering/{prefix}/
    paths.push(
      { src: "steering", dest: `.kiro/steering/${prefix}`, label: `Steering (shared, ${prefix})`, type: "shared" },
      { src: "skills", dest: `.kiro/skills/${prefix}`, label: `Skills (shared, ${prefix})`, type: "shared" },
      { src: "agents", dest: ".kiro/agents", label: `Agents (shared, ${prefix})`, type: "shared" },
      { src: "prompts", dest: ".kiro/prompts", label: `Prompts (shared, ${prefix})`, type: "shared" },
      { src: "hooks", dest: `.kiro/hooks/${prefix}`, label: `Hooks (shared, ${prefix})`, type: "shared" },
    );
  } else {
    // No prefix: standard paths for all 5 directories
    paths.push(
      { src: "steering", dest: ".kiro/steering", label: "Steering (shared)", type: "shared" },
      { src: "skills", dest: ".kiro/skills", label: "Skills (shared)", type: "shared" },
      { src: "agents", dest: ".kiro/agents", label: "Agents (shared)", type: "shared" },
      { src: "prompts", dest: ".kiro/prompts", label: "Prompts (shared)", type: "shared" },
      { src: "hooks", dest: ".kiro/hooks", label: "Hooks (shared)", type: "shared" },
    );
  }

  for (const type of types) {
    if (type && type !== "default") {
      if (!VALID_TYPE.test(type)) {
        throw new Error(`Invalid type name: "${type}". Use only letters, numbers, hyphens, dots, and underscores.`);
      }

      if (prefix) {
        // With prefix + type:
        // steering → {target}/steering/{prefix}-{type}/  (or {prefix}{type} per design — using prefix as subdir with type)
        // skills → {target}/skills/{prefix}/
        // agents/prompts → {target}/agents/ or prompts/ (prefix applied to filename at sync time)
        // hooks → {target}/hooks/{prefix}/
        paths.push(
          { src: `${type}/steering`, dest: `.kiro/steering/${prefix}-${type}`, label: `Steering (${type}, ${prefix})`, type },
          { src: `${type}/skills`, dest: `.kiro/skills/${prefix}`, label: `Skills (${type}, ${prefix})`, type },
          { src: `${type}/agents`, dest: ".kiro/agents", label: `Agents (${type}, ${prefix})`, type },
          { src: `${type}/prompts`, dest: ".kiro/prompts", label: `Prompts (${type}, ${prefix})`, type },
          { src: `${type}/hooks`, dest: `.kiro/hooks/${prefix}`, label: `Hooks (${type}, ${prefix})`, type },
        );
      } else {
        // No prefix, type-specific:
        // steering → {target}/steering/{type}/
        // skills → {target}/skills/ (flattened)
        // agents → {target}/agents/
        // prompts → {target}/prompts/
        // hooks → {target}/hooks/
        paths.push(
          { src: `${type}/steering`, dest: `.kiro/steering/${type}`, label: `Steering (${type})`, type },
          { src: `${type}/skills`, dest: ".kiro/skills", label: `Skills (${type})`, type },
          { src: `${type}/agents`, dest: ".kiro/agents", label: `Agents (${type})`, type },
          { src: `${type}/prompts`, dest: ".kiro/prompts", label: `Prompts (${type})`, type },
          { src: `${type}/hooks`, dest: ".kiro/hooks", label: `Hooks (${type})`, type },
        );
      }
    }
  }

  return paths;
}

async function readJson(filePath) {
  try {
    const content = await readFile(filePath, "utf-8");
    return JSON.parse(content);
  } catch {
    return {};
  }
}

/**
 * Normalize the sources configuration.
 * If config.sources is set → return config.sources.
 * If config.repo is set → return [{repo: config.repo, prefix: null, version: config.version}].
 * Otherwise → throw Error.
 * @param {object} config
 * @returns {Array}
 */
function normalizeSources(config) {
  if (config.sources) {
    return config.sources;
  }
  if (config.repo) {
    return [{ repo: config.repo, prefix: null, version: config.version }];
  }
  throw new Error("Configuration error: a repository source must be configured. Set either 'repo' or 'sources' in your configuration.");
}

export async function loadConfig(cliFlags = {}, types = []) {
  const userConfig = await readJson(
    join(homedir(), ".config", "dotkiro", "config.json")
  );
  const projectConfig = await readJson(join(process.cwd(), ".dotkirorc"));

  // Start with defaults
  const config = { ...DEFAULTS, ...userConfig, ...projectConfig };

  // Handle sources array layering: arrays do NOT merge across layers — use highest-precedence layer
  // Precedence: CLI flags > projectConfig > userConfig > DEFAULTS
  if (cliFlags.sources !== undefined) {
    config.sources = cliFlags.sources;
  } else if (projectConfig.sources !== undefined) {
    config.sources = projectConfig.sources;
  } else if (userConfig.sources !== undefined) {
    config.sources = userConfig.sources;
  }

  // Apply CLI flags (scalar overrides)
  for (const [key, val] of Object.entries(cliFlags)) {
    if (val !== undefined && key !== "sources") {
      config[key] = val;
    }
  }

  // When sources array is present, ignore top-level repo field for normalization purposes
  // (sources takes precedence over repo)

  // Validate target if present
  if (config.target !== null && config.target !== undefined) {
    let targetToValidate = config.target;
    // Expand tilde before validating
    if (targetToValidate.startsWith("~")) {
      targetToValidate = join(homedir(), targetToValidate.slice(1));
    }
    const targetResult = validateTarget(targetToValidate);
    if (!targetResult.valid) {
      throw new Error(`Invalid target: ${targetResult.error}`);
    }
  }

  // Validate version if present
  if (config.version !== null && config.version !== undefined) {
    const versionResult = validateVersion(config.version);
    if (!versionResult.valid) {
      throw new Error(`Invalid version: ${versionResult.error}`);
    }
  }

  // Validate sources array if present
  if (config.sources !== null && config.sources !== undefined) {
    const sourcesResult = validateSources(config.sources);
    if (!sourcesResult.valid) {
      throw new Error(`Invalid sources: ${sourcesResult.errors.join("; ")}`);
    }
  }

  // Check that at least repo or sources is present
  if (!config.repo && !config.sources) {
    throw new Error("Configuration error: a repository source must be configured. Set either 'repo' or 'sources' in your configuration.");
  }

  config.types = types.length > 0 ? types : (config.types || []);
  config.paths = buildPaths(config.types);

  return config;
}

/**
 * Read the project .dotkirorc, update its types array, and write it back.
 * Preserves all other fields (repo, branch, etc.).
 */
export async function updateDotkirorc({ addTypes = [], removeTypes = [], clearTypes = false } = {}) {
  const rcPath = join(process.cwd(), ".dotkirorc");
  const rc = await readJson(rcPath);

  let current = rc.types || [];

  if (clearTypes) {
    current = [];
  } else {
    // add new types (deduplicated)
    for (const t of addTypes) {
      if (!current.includes(t)) {
        current.push(t);
      }
    }
    // remove specified types
    if (removeTypes.length > 0) {
      current = current.filter((t) => !removeTypes.includes(t));
    }
  }

  if (current.length > 0) {
    rc.types = current;
  } else {
    delete rc.types;
  }

  await writeFile(rcPath, JSON.stringify(rc, null, 2) + "\n");
}
