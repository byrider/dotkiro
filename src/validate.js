// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Input validation module for dotkiro CLI.
 * Validates type names, prefixes, target paths, version strings, and sources arrays.
 */

const TYPE_NAME_PATTERN = /^[a-zA-Z0-9]([a-zA-Z0-9._-]*[a-zA-Z0-9])?$/;
const PREFIX_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*)?(?:\+[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*)?$/;
const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:[/\\]/;

/**
 * Validate a type name against allowed characters.
 * Pattern: ^[a-zA-Z0-9]([a-zA-Z0-9._-]*[a-zA-Z0-9])?$
 * Length: 1-214 characters
 * @param {string} name
 * @returns {{valid: boolean, error?: string}}
 */
export function validateTypeName(name) {
  if (typeof name !== "string" || name.length === 0) {
    return { valid: false, error: "Type name must be a non-empty string" };
  }

  if (name.length > 214) {
    return { valid: false, error: `Type name must be at most 214 characters, got ${name.length}` };
  }

  if (!TYPE_NAME_PATTERN.test(name)) {
    return {
      valid: false,
      error: "Type name must start and end with an alphanumeric character and contain only letters, numbers, hyphens, dots, and underscores",
    };
  }

  return { valid: true };
}

/**
 * Validate a source prefix.
 * Pattern: ^[a-z0-9][a-z0-9._-]*$
 * Length: 1-64 characters
 * @param {string} prefix
 * @returns {{valid: boolean, error?: string}}
 */
export function validatePrefix(prefix) {
  if (typeof prefix !== "string" || prefix.length === 0) {
    return { valid: false, error: "Prefix must be a non-empty string" };
  }

  if (prefix.length > 64) {
    return { valid: false, error: `Prefix must be at most 64 characters, got ${prefix.length}` };
  }

  if (!PREFIX_PATTERN.test(prefix)) {
    return {
      valid: false,
      error: "Prefix must start with a lowercase letter or digit and contain only lowercase letters, digits, dots, underscores, and hyphens",
    };
  }

  return { valid: true };
}

/**
 * Validate a target path.
 * Must be absolute (starts with / or drive letter on Windows).
 * Max 4096 characters. Tilde expansion handled before validation.
 * @param {string} target
 * @returns {{valid: boolean, error?: string}}
 */
export function validateTarget(target) {
  if (typeof target !== "string" || target.length === 0) {
    return { valid: false, error: "Target path must be a non-empty string" };
  }

  if (target.length > 4096) {
    return { valid: false, error: `Target path must be at most 4096 characters, got ${target.length}` };
  }

  const isAbsolute = target.startsWith("/") || WINDOWS_DRIVE_PATTERN.test(target);
  if (!isAbsolute) {
    return { valid: false, error: "Target path must be an absolute path (starts with / or a drive letter like C:\\)" };
  }

  return { valid: true };
}

/**
 * Validate a version string.
 * Must match semver pattern with or without v prefix.
 * @param {string} version
 * @returns {{valid: boolean, error?: string}}
 */
export function validateVersion(version) {
  if (typeof version !== "string" || version.length === 0) {
    return { valid: false, error: "Version must be a non-empty string" };
  }

  if (!SEMVER_PATTERN.test(version)) {
    return {
      valid: false,
      error: "Version must be a valid semver string (e.g., v1.4.0 or 1.4.0)",
    };
  }

  return { valid: true };
}

/**
 * Validate the sources array schema.
 * 1-50 entries, each with repo (non-empty string) and prefix (valid prefix string).
 * @param {object[]} sources
 * @returns {{valid: boolean, errors: string[]}}
 */
export function validateSources(sources) {
  const errors = [];

  if (!Array.isArray(sources)) {
    return { valid: false, errors: ["Sources must be an array"] };
  }

  if (sources.length === 0) {
    return { valid: false, errors: ["Sources array must contain at least 1 entry"] };
  }

  if (sources.length > 50) {
    return { valid: false, errors: [`Sources array must contain at most 50 entries, got ${sources.length}`] };
  }

  for (let i = 0; i < sources.length; i++) {
    const entry = sources[i];
    const index = i + 1;

    if (!entry || typeof entry !== "object") {
      errors.push(`Source entry ${index}: must be an object`);
      continue;
    }

    if (typeof entry.repo !== "string" || entry.repo.length === 0) {
      errors.push(`Source entry ${index}: missing or empty "repo" field`);
    }

    if (entry.prefix === undefined || entry.prefix === null) {
      errors.push(`Source entry ${index}: missing "prefix" field`);
    } else {
      const prefixResult = validatePrefix(entry.prefix);
      if (!prefixResult.valid) {
        errors.push(`Source entry ${index}: invalid prefix - ${prefixResult.error}`);
      }
    }

    if (entry.version !== undefined && entry.version !== null) {
      const versionResult = validateVersion(entry.version);
      if (!versionResult.valid) {
        errors.push(`Source entry ${index}: invalid version - ${versionResult.error}`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}
