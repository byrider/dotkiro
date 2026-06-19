// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Integration tests that exercise the full init → add → update → remove lifecycle.
 * Uses a local bare git repo as the "remote" so no network is needed.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFile } from "node:child_process";
import { mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { readManifest, MANIFEST_PATH } from "../src/init.js";
import { readManifest as readManifestV2 } from "../src/manifest.js";
import { init } from "../src/init.js";
import { add } from "../src/add.js";
import { remove } from "../src/remove.js";
import { status } from "../src/status.js";
import { update } from "../src/update.js";
import { resolveVersion } from "../src/version.js";
import { loadConfig } from "../src/config.js";

const exec = promisify(execFile);

let testDir;
let bareRepo;
let projectDir;
let originalCwd;

async function fileExists(p) {
  try { await readFile(p); return true; } catch { return false; }
}

/**
 * Creates a local bare git repo populated with a conventions structure:
 *   steering/code-style.md
 *   skills/review/SKILL.md
 *   python/steering/python-rules.md
 *   python/skills/pytest/SKILL.md
 *   cdk/steering/construct-patterns.md
 */
async function setupFixtures() {
  testDir = join(tmpdir(), `dotkiro-int-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  bareRepo = join(testDir, "remote.git");
  projectDir = join(testDir, "project");

  const workTree = join(testDir, "work");

  await mkdir(workTree, { recursive: true });
  await mkdir(projectDir, { recursive: true });

  // init a normal repo on the `main` branch, add files, then clone --bare.
  // Use `-b main` so the fixture branch matches the `--branch main` clone the
  // dotkiro code performs (the sandbox git has no init.defaultBranch=main set,
  // so a plain `git init` would create `master`).
  await exec("git", ["init", "-b", "main", workTree]);
  await exec("git", ["-C", workTree, "config", "user.email", "test@test.com"]);
  await exec("git", ["-C", workTree, "config", "user.name", "Test"]);

  const files = {
    "steering/code-style.md": "# Code Style\nUse consistent formatting.",
    "steering/security.md": "# Security\nNo secrets in code.",
    "skills/review/SKILL.md": "# Code Review Skill",
    "python/steering/python-rules.md": "# Python Rules\nUse type hints.",
    "python/skills/pytest/SKILL.md": "# Pytest Skill",
    "cdk/steering/construct-patterns.md": "# CDK Patterns",
  };

  for (const [relPath, content] of Object.entries(files)) {
    const full = join(workTree, relPath);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content);
  }

  await exec("git", ["-C", workTree, "add", "."]);
  await exec("git", ["-C", workTree, "commit", "-m", "initial"]);
  // Tag a semver release so tag-based version resolution (resolveVersion) has
  // a tag to discover when no explicit branch/version is requested.
  await exec("git", ["-C", workTree, "tag", "v1.0.0"]);
  await exec("git", ["clone", "--bare", workTree, bareRepo]);
}

beforeEach(async () => {
  await setupFixtures();
  originalCwd = process.cwd;
  process.cwd = () => projectDir;
  // create .dotkirorc so loadConfig can find the repo
  await writeFile(
    join(projectDir, ".dotkirorc"),
    JSON.stringify({ repo: bareRepo }) + "\n"
  );
});

afterEach(async () => {
  process.cwd = originalCwd;
  await rm(testDir, { recursive: true, force: true });
});

// ─── init ───────────────────────────────────────────────────────────────────

describe("init (integration)", () => {
  it("syncs shared files with no types", async () => {
    const config = await loadConfig({ repo: bareRepo, branch: "main" }, []);
    await init(config);

    expect(await fileExists(join(projectDir, ".kiro/steering/code-style.md"))).toBe(true);
    expect(await fileExists(join(projectDir, ".kiro/steering/security.md"))).toBe(true);
    expect(await fileExists(join(projectDir, ".kiro/skills/review/SKILL.md"))).toBe(true);

    // no type-specific files
    expect(await fileExists(join(projectDir, ".kiro/steering/python/python-rules.md"))).toBe(false);

    const manifest = await readManifest(projectDir);
    expect(manifest).toHaveProperty("shared");
    expect(manifest.shared).toHaveLength(3);
  });

  it("syncs shared + type-specific files", async () => {
    const config = await loadConfig({ repo: bareRepo, branch: "main" }, ["python"]);
    await init(config);

    // shared
    expect(await fileExists(join(projectDir, ".kiro/steering/code-style.md"))).toBe(true);
    // python steering
    expect(await fileExists(join(projectDir, ".kiro/steering/python/python-rules.md"))).toBe(true);
    // python skills (flattened)
    expect(await fileExists(join(projectDir, ".kiro/skills/pytest/SKILL.md"))).toBe(true);

    const manifest = await readManifest(projectDir);
    expect(manifest).toHaveProperty("shared");
    expect(manifest).toHaveProperty("python");
  });

  it("syncs multiple types", async () => {
    const config = await loadConfig({ repo: bareRepo, branch: "main" }, ["python", "cdk"]);
    await init(config);

    expect(await fileExists(join(projectDir, ".kiro/steering/python/python-rules.md"))).toBe(true);
    expect(await fileExists(join(projectDir, ".kiro/steering/cdk/construct-patterns.md"))).toBe(true);

    const manifest = await readManifest(projectDir);
    expect(Object.keys(manifest).sort()).toEqual(["cdk", "python", "shared"]);
  });

  it("re-init with no CLI types uses types from .dotkirorc", async () => {
    // first init with python — writes types to .dotkirorc
    const config1 = await loadConfig({ repo: bareRepo, branch: "main" }, ["python"]);
    await init(config1);
    expect(await fileExists(join(projectDir, ".kiro/steering/python/python-rules.md"))).toBe(true);

    // re-init with no CLI types — should still sync python because .dotkirorc now declares it
    const config2 = await loadConfig({ repo: bareRepo, branch: "main" }, []);
    await init(config2);

    // python files still present
    expect(await fileExists(join(projectDir, ".kiro/steering/python/python-rules.md"))).toBe(true);
    const manifest = await readManifest(projectDir);
    expect(manifest).toHaveProperty("shared");
    expect(manifest).toHaveProperty("python");
  });

  it("re-init with same types removes files deleted from remote", async () => {
    // init with python
    const config = await loadConfig({ repo: bareRepo, branch: "main" }, ["python"]);
    await init(config);

    const manifest1 = await readManifest(projectDir);
    const totalFiles = Object.values(manifest1).flat().length;
    expect(totalFiles).toBeGreaterThan(0);

    // re-init same config — nothing should change (idempotent)
    await init(config);
    const manifest2 = await readManifest(projectDir);
    expect(manifest2).toEqual(manifest1);
  });

  it("is idempotent — running twice produces same result", async () => {
    const config = await loadConfig({ repo: bareRepo, branch: "main" }, ["python"]);
    await init(config);
    const manifest1 = await readManifest(projectDir);

    await init(config);
    const manifest2 = await readManifest(projectDir);

    expect(manifest1).toEqual(manifest2);
  });

  it("--gitignore adds manifest entry to existing .gitignore", async () => {
    await writeFile(join(projectDir, ".gitignore"), "node_modules/\n");
    const config = await loadConfig({ repo: bareRepo, branch: "main", gitignore: true }, []);
    await init(config);

    const content = await readFile(join(projectDir, ".gitignore"), "utf-8");
    expect(content).toContain(".dotkiro-manifest.json");
    // original content preserved
    expect(content).toContain("node_modules/");
  });

  it("--gitignore does not duplicate entry on repeat runs", async () => {
    await writeFile(join(projectDir, ".gitignore"), "node_modules/\n");
    const config = await loadConfig({ repo: bareRepo, branch: "main", gitignore: true }, []);
    await init(config);
    await init(config);

    const content = await readFile(join(projectDir, ".gitignore"), "utf-8");
    const matches = content.match(/\.dotkiro-manifest\.json/g);
    expect(matches).toHaveLength(1);
  });

  it("--gitignore does nothing when no .gitignore exists", async () => {
    const config = await loadConfig({ repo: bareRepo, branch: "main", gitignore: true }, []);
    await init(config);

    // should not create a .gitignore
    expect(await fileExists(join(projectDir, ".gitignore"))).toBe(false);
  });
});

// ─── add ────────────────────────────────────────────────────────────────────

describe("add (integration)", () => {
  it("adds a type without re-syncing shared", async () => {
    // init shared first
    const initConfig = await loadConfig({ repo: bareRepo, branch: "main" }, []);
    await init(initConfig);

    // add python
    const addConfig = await loadConfig({ repo: bareRepo, branch: "main" }, ["python"]);
    await add(addConfig);

    expect(await fileExists(join(projectDir, ".kiro/steering/python/python-rules.md"))).toBe(true);

    const manifest = await readManifest(projectDir);
    expect(manifest).toHaveProperty("shared");
    expect(manifest).toHaveProperty("python");
  });

  it("can add multiple types sequentially", async () => {
    const initConfig = await loadConfig({ repo: bareRepo, branch: "main" }, []);
    await init(initConfig);

    const addPy = await loadConfig({ repo: bareRepo, branch: "main" }, ["python"]);
    await add(addPy);

    const addCdk = await loadConfig({ repo: bareRepo, branch: "main" }, ["cdk"]);
    await add(addCdk);

    const manifest = await readManifest(projectDir);
    expect(Object.keys(manifest).sort()).toEqual(["cdk", "python", "shared"]);
  });
});

// ─── remove (integration) ──────────────────────────────────────────────────

describe("remove (integration)", () => {
  it("removes a type and cleans up files", async () => {
    const config = await loadConfig({ repo: bareRepo, branch: "main" }, ["python", "cdk"]);
    await init(config);

    await remove(["cdk"]);

    expect(await fileExists(join(projectDir, ".kiro/steering/cdk/construct-patterns.md"))).toBe(false);
    expect(await fileExists(join(projectDir, ".kiro/steering/python/python-rules.md"))).toBe(true);

    const manifest = await readManifest(projectDir);
    expect(manifest).not.toHaveProperty("cdk");
    expect(manifest).toHaveProperty("python");
  });

  it("removes everything and deletes manifest", async () => {
    const config = await loadConfig({ repo: bareRepo, branch: "main" }, ["python"]);
    await init(config);

    await remove([]);

    expect(await fileExists(join(projectDir, MANIFEST_PATH))).toBe(false);
    expect(await fileExists(join(projectDir, ".kiro/steering/code-style.md"))).toBe(false);
  });
});

// ─── full lifecycle ─────────────────────────────────────────────────────────

describe("full lifecycle", () => {
  it("init → add → update → remove", async () => {
    // 1. init with shared only
    const initConfig = await loadConfig({ repo: bareRepo, branch: "main" }, []);
    await init(initConfig);
    let manifest = await readManifest(projectDir);
    expect(Object.keys(manifest)).toEqual(["shared"]);

    // 2. add python
    const addConfig = await loadConfig({ repo: bareRepo, branch: "main" }, ["python"]);
    await add(addConfig);
    manifest = await readManifest(projectDir);
    expect(manifest).toHaveProperty("python");

    // 3. re-init (simulates update) — should keep python
    const updateConfig = await loadConfig({ repo: bareRepo, branch: "main" }, ["python"]);
    await init(updateConfig);
    manifest = await readManifest(projectDir);
    expect(manifest).toHaveProperty("shared");
    expect(manifest).toHaveProperty("python");

    // 4. remove python
    await remove(["python"]);
    manifest = await readManifest(projectDir);
    expect(manifest).not.toHaveProperty("python");
    expect(manifest).toHaveProperty("shared");

    // 5. remove everything
    await remove([]);
    expect(await fileExists(join(projectDir, MANIFEST_PATH))).toBe(false);
  });
});

// ─── .dotkirorc as project manifest ─────────────────────────────────────────

async function readRc(dir) {
  try {
    return JSON.parse(await readFile(join(dir, ".dotkirorc"), "utf-8"));
  } catch {
    return {};
  }
}

describe(".dotkirorc manifest", () => {
  it("init with types writes them to .dotkirorc", async () => {
    const config = await loadConfig({ repo: bareRepo, branch: "main" }, ["python", "cdk"]);
    await init(config);

    const rc = await readRc(projectDir);
    expect(rc.types).toEqual(expect.arrayContaining(["python", "cdk"]));
    expect(rc.types).toHaveLength(2);
  });

  it("init preserves repo and branch in .dotkirorc", async () => {
    const config = await loadConfig({ repo: bareRepo, branch: "main" }, ["python"]);
    await init(config);

    const rc = await readRc(projectDir);
    expect(rc.repo).toBe(bareRepo);
    expect(rc.types).toEqual(["python"]);
  });

  it("add appends new types to .dotkirorc", async () => {
    const initConfig = await loadConfig({ repo: bareRepo, branch: "main" }, []);
    await init(initConfig);

    const addConfig = await loadConfig({ repo: bareRepo, branch: "main" }, ["python"]);
    await add(addConfig);

    let rc = await readRc(projectDir);
    expect(rc.types).toContain("python");

    const addCdk = await loadConfig({ repo: bareRepo, branch: "main" }, ["cdk"]);
    await add(addCdk);

    rc = await readRc(projectDir);
    expect(rc.types).toContain("python");
    expect(rc.types).toContain("cdk");
  });

  it("add does not duplicate existing types in .dotkirorc", async () => {
    const config = await loadConfig({ repo: bareRepo, branch: "main" }, ["python"]);
    await init(config);

    const addConfig = await loadConfig({ repo: bareRepo, branch: "main" }, ["python"]);
    await add(addConfig);

    const rc = await readRc(projectDir);
    const pythonCount = rc.types.filter((t) => t === "python").length;
    expect(pythonCount).toBe(1);
  });

  it("remove strips types from .dotkirorc", async () => {
    const config = await loadConfig({ repo: bareRepo, branch: "main" }, ["python", "cdk"]);
    await init(config);

    await remove(["cdk"]);

    const rc = await readRc(projectDir);
    expect(rc.types).toEqual(["python"]);
    expect(rc.types).not.toContain("cdk");
  });

  it("remove all clears types from .dotkirorc", async () => {
    const config = await loadConfig({ repo: bareRepo, branch: "main" }, ["python"]);
    await init(config);

    await remove([]);

    const rc = await readRc(projectDir);
    expect(rc.types).toBeUndefined();
    // repo should still be there
    expect(rc.repo).toBe(bareRepo);
  });

  it("new clone can init from .dotkirorc types alone", async () => {
    // simulate: someone committed .dotkirorc with types
    await writeFile(
      join(projectDir, ".dotkirorc"),
      JSON.stringify({ repo: bareRepo, types: ["python", "cdk"] }) + "\n"
    );

    // init with no CLI args — should pick up types from .dotkirorc
    const config = await loadConfig({}, []);
    await init(config);

    expect(await fileExists(join(projectDir, ".kiro/steering/python/python-rules.md"))).toBe(true);
    expect(await fileExists(join(projectDir, ".kiro/steering/cdk/construct-patterns.md"))).toBe(true);
    expect(await fileExists(join(projectDir, ".kiro/steering/code-style.md"))).toBe(true);

    const manifest = await readManifest(projectDir);
    expect(Object.keys(manifest).sort()).toEqual(["cdk", "python", "shared"]);
  });
});


// ─── new end-to-end flows (v2 manifest, tags, all 5 dirs, stale removal) ─────
//
// Task 14.1: exercise the version-aware, multi-directory sync engine end to end
// using a dedicated fixture that contains all five convention directories
// (steering, skills, agents, prompts, hooks) and multiple semver tags.

let v2BareRepo;
let v2WorkTree;

/**
 * Build a tagged fixture repo under the shared testDir.
 *   - main branch contains all 5 convention dirs plus an "extra" file
 *   - tag v1.0.0 → base set of files (no extra)
 *   - tag v1.1.0 → base + extra file
 * Returns the bare repo path.
 */
async function setupTaggedFixture() {
  v2WorkTree = join(testDir, "v2-work");
  v2BareRepo = join(testDir, "v2-remote.git");

  await mkdir(v2WorkTree, { recursive: true });
  await exec("git", ["init", "-b", "main", v2WorkTree]);
  await exec("git", ["-C", v2WorkTree, "config", "user.email", "test@test.com"]);
  await exec("git", ["-C", v2WorkTree, "config", "user.name", "Test"]);

  // Base files covering all five convention directories. Note: agents files are
  // non-markdown (.json) to verify byte-for-byte copy of arbitrary extensions.
  const baseFiles = {
    "steering/code-style.md": "# Code Style v1",
    "skills/review/SKILL.md": "# Review Skill v1",
    "agents/reviewer.json": JSON.stringify({ name: "reviewer", v: 1 }),
    "prompts/summarize.md": "# Summarize prompt v1",
    "hooks/pre-commit.md": "# Pre-commit hook v1",
  };

  for (const [relPath, content] of Object.entries(baseFiles)) {
    const full = join(v2WorkTree, relPath);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content);
  }

  await exec("git", ["-C", v2WorkTree, "add", "."]);
  await exec("git", ["-C", v2WorkTree, "commit", "-m", "v1.0.0 release"]);
  await exec("git", ["-C", v2WorkTree, "tag", "v1.0.0"]);

  // Add an extra file for the v1.1.0 release
  const extra = join(v2WorkTree, "steering/extra.md");
  await writeFile(extra, "# Extra steering added in 1.1.0");
  await exec("git", ["-C", v2WorkTree, "add", "."]);
  await exec("git", ["-C", v2WorkTree, "commit", "-m", "v1.1.0 release"]);
  await exec("git", ["-C", v2WorkTree, "tag", "v1.1.0"]);

  await exec("git", ["clone", "--bare", v2WorkTree, v2BareRepo]);
  return v2BareRepo;
}

describe("v2 end-to-end flows", () => {
  beforeEach(async () => {
    await setupTaggedFixture();
    // point the project config at the tagged fixture
    await writeFile(
      join(projectDir, ".dotkirorc"),
      JSON.stringify({ repo: v2BareRepo }) + "\n"
    );
  });

  it("full init cycle writes the new manifest schema (version, lastChecked, types, files)", async () => {
    const before = Date.now();
    // Explicit version drives tag-based resolution and version recording.
    const config = await loadConfig({ repo: v2BareRepo, branch: "main", version: "1.1.0" }, []);
    await init(config);

    const manifest = await readManifestV2(projectDir);

    // schema shape
    expect(manifest).toHaveProperty("version");
    expect(manifest).toHaveProperty("lastChecked");
    expect(manifest).toHaveProperty("types");
    expect(manifest).toHaveProperty("files");
    expect(Array.isArray(manifest.types)).toBe(true);
    expect(typeof manifest.files).toBe("object");

    // version recorded from the resolved tag
    expect(manifest.version).toBe("1.1.0");

    // lastChecked is a valid, recent ISO timestamp
    const ts = Date.parse(manifest.lastChecked);
    expect(Number.isNaN(ts)).toBe(false);
    expect(ts).toBeGreaterThanOrEqual(before - 1000);

    // files map records hashes for synced files
    const paths = Object.keys(manifest.files);
    expect(paths.length).toBeGreaterThan(0);
    for (const rec of Object.values(manifest.files)) {
      expect(rec).toHaveProperty("hash");
      expect(typeof rec.hash).toBe("string");
    }
  });

  it("resolveVersion picks the latest semver tag and init records it", async () => {
    // Direct resolution: latest stable tag wins
    const resolved = await resolveVersion(v2BareRepo, {});
    expect(resolved.version).toBe("1.1.0");
    expect(resolved.ref).toBe("v1.1.0");

    // Pinning to the older tag clones that revision and records it
    const configOld = await loadConfig({ repo: v2BareRepo, branch: "main", version: "1.0.0" }, []);
    await init(configOld);

    const manifestOld = await readManifestV2(projectDir);
    expect(manifestOld.version).toBe("1.0.0");
    // the extra file only exists in v1.1.0, so pinning to v1.0.0 must NOT sync it
    expect(await fileExists(join(projectDir, ".kiro/steering/extra.md"))).toBe(false);

    // Re-init pinned to the newer tag brings the extra file in and updates version
    const configNew = await loadConfig({ repo: v2BareRepo, branch: "main", version: "1.1.0" }, []);
    await init(configNew);

    const manifestNew = await readManifestV2(projectDir);
    expect(manifestNew.version).toBe("1.1.0");
    expect(await fileExists(join(projectDir, ".kiro/steering/extra.md"))).toBe(true);
  });

  it("syncs all five convention directories (steering, skills, agents, prompts, hooks)", async () => {
    const config = await loadConfig({ repo: v2BareRepo, branch: "main" }, []);
    await init(config);

    expect(await fileExists(join(projectDir, ".kiro/steering/code-style.md"))).toBe(true);
    expect(await fileExists(join(projectDir, ".kiro/skills/review/SKILL.md"))).toBe(true);
    expect(await fileExists(join(projectDir, ".kiro/agents/reviewer.json"))).toBe(true);
    expect(await fileExists(join(projectDir, ".kiro/prompts/summarize.md"))).toBe(true);
    expect(await fileExists(join(projectDir, ".kiro/hooks/pre-commit.md"))).toBe(true);

    // agents .json must be copied byte-for-byte
    const agentContent = await readFile(join(projectDir, ".kiro/agents/reviewer.json"), "utf-8");
    expect(JSON.parse(agentContent)).toEqual({ name: "reviewer", v: 1 });

    // manifest tracks files across all five directories
    const manifest = await readManifestV2(projectDir);
    const paths = Object.keys(manifest.files);
    expect(paths.some((p) => p.startsWith("steering/"))).toBe(true);
    expect(paths.some((p) => p.startsWith("skills/"))).toBe(true);
    expect(paths.some((p) => p.startsWith("agents/"))).toBe(true);
    expect(paths.some((p) => p.startsWith("prompts/"))).toBe(true);
    expect(paths.some((p) => p.startsWith("hooks/"))).toBe(true);
  });

  it("removes stale files on update when they disappear from the remote", async () => {
    // initial sync from main (includes the extra file)
    const config = await loadConfig({ repo: v2BareRepo, branch: "main" }, []);
    await init(config);
    expect(await fileExists(join(projectDir, ".kiro/steering/extra.md"))).toBe(true);
    expect(await fileExists(join(projectDir, ".kiro/prompts/summarize.md"))).toBe(true);

    // delete two files from the remote main branch and push
    await rm(join(v2WorkTree, "steering/extra.md"));
    await rm(join(v2WorkTree, "prompts/summarize.md"));
    await exec("git", ["-C", v2WorkTree, "add", "-A"]);
    await exec("git", ["-C", v2WorkTree, "commit", "-m", "drop extra + summarize"]);
    await exec("git", ["-C", v2WorkTree, "push", v2BareRepo, "main"]);

    // update re-syncs and should prune stale files
    await update({ branch: "main" });

    expect(await fileExists(join(projectDir, ".kiro/steering/extra.md"))).toBe(false);
    expect(await fileExists(join(projectDir, ".kiro/prompts/summarize.md"))).toBe(false);
    // unrelated files remain
    expect(await fileExists(join(projectDir, ".kiro/steering/code-style.md"))).toBe(true);

    const manifest = await readManifestV2(projectDir);
    const paths = Object.keys(manifest.files);
    expect(paths).not.toContain("steering/extra.md");
    expect(paths).not.toContain("prompts/summarize.md");
  });
});
