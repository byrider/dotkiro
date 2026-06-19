// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for the check command module (src/check.js).
 *
 * Covers:
 *  - checkSource(repo, installedVersion, options): the core, isolated comparison
 *    logic. We mock ../src/version.js so fetchRemoteTags / findLatestStable /
 *    compareVersions return canned values.
 *  - check(options): the command orchestration — config loading, manifest
 *    reading, multi-source iteration, notification output, JSON output, and
 *    error/exit behavior. We mock ../src/config.js and ../src/manifest.js.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Mock the version module — checkSource delegates all remote/comparison work
// to these three functions.
vi.mock("../src/version.js", () => ({
  fetchRemoteTags: vi.fn(),
  findLatestStable: vi.fn(),
  compareVersions: vi.fn(),
}));

// Mock config + manifest so check() can be driven without touching the FS.
vi.mock("../src/config.js", () => ({
  loadConfig: vi.fn(),
}));

vi.mock("../src/manifest.js", () => ({
  readManifest: vi.fn(),
}));

import { fetchRemoteTags, findLatestStable, compareVersions } from "../src/version.js";
import { loadConfig } from "../src/config.js";
import { readManifest } from "../src/manifest.js";
import { checkSource, check } from "../src/check.js";

beforeEach(() => {
  fetchRemoteTags.mockReset();
  findLatestStable.mockReset();
  compareVersions.mockReset();
  loadConfig.mockReset();
  readManifest.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// checkSource
// ---------------------------------------------------------------------------

describe("checkSource", () => {
  it("reports an update when latest is newer than installed", async () => {
    fetchRemoteTags.mockResolvedValue(["1.0.0", "1.1.0", "2.0.0"]);
    findLatestStable.mockReturnValue("2.0.0");
    compareVersions.mockReturnValue("update-available");

    const result = await checkSource("repo-url", "1.0.0", {});

    expect(result).toEqual({
      updateAvailable: true,
      installed: "1.0.0",
      latest: "2.0.0",
    });
    expect(fetchRemoteTags).toHaveBeenCalledWith("repo-url", { timeout: 5000 });
    expect(findLatestStable).toHaveBeenCalledWith(["1.0.0", "1.1.0", "2.0.0"]);
    expect(compareVersions).toHaveBeenCalledWith("1.0.0", "2.0.0");
  });

  it("reports no update when latest equals installed", async () => {
    fetchRemoteTags.mockResolvedValue(["1.0.0", "2.0.0"]);
    findLatestStable.mockReturnValue("2.0.0");
    compareVersions.mockReturnValue("up-to-date");

    const result = await checkSource("repo-url", "2.0.0", {});

    expect(result).toEqual({
      updateAvailable: false,
      installed: "2.0.0",
      latest: "2.0.0",
    });
  });

  it("reports no update when installed is ahead of latest", async () => {
    fetchRemoteTags.mockResolvedValue(["1.0.0", "2.0.0"]);
    findLatestStable.mockReturnValue("2.0.0");
    compareVersions.mockReturnValue("ahead");

    const result = await checkSource("repo-url", "3.0.0", {});

    expect(result).toEqual({
      updateAvailable: false,
      installed: "3.0.0",
      latest: "2.0.0",
    });
  });

  it("treats absence of stable tags as up-to-date (latest falls back to installed)", async () => {
    fetchRemoteTags.mockResolvedValue(["1.0.0-beta.1"]);
    findLatestStable.mockReturnValue(null);

    const result = await checkSource("repo-url", "1.0.0", {});

    expect(result).toEqual({
      updateAvailable: false,
      installed: "1.0.0",
      latest: "1.0.0",
    });
    // No comparison should happen when there is no stable tag.
    expect(compareVersions).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// check (command orchestration)
// ---------------------------------------------------------------------------

describe("check", () => {
  let logSpy;
  let errorSpy;
  let exitSpy;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    exitSpy = vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error("exit:" + code);
    });
  });

  it("prints a notification when an update is available", async () => {
    loadConfig.mockResolvedValue({ repo: "repo-url", target: "/tmp/somewhere" });
    readManifest.mockResolvedValue({ version: "1.0.0" });
    fetchRemoteTags.mockResolvedValue(["2.0.0"]);
    findLatestStable.mockReturnValue("2.0.0");
    compareVersions.mockReturnValue("update-available");

    await check({});

    expect(logSpy).toHaveBeenCalledWith(
      "\u26A0\uFE0F  Kiro config update available: 1.0.0 \u2192 2.0.0. Run 'dotkiro update'."
    );
  });

  it("prints nothing when up-to-date", async () => {
    loadConfig.mockResolvedValue({ repo: "repo-url", target: "/tmp/somewhere" });
    readManifest.mockResolvedValue({ version: "2.0.0" });
    fetchRemoteTags.mockResolvedValue(["2.0.0"]);
    findLatestStable.mockReturnValue("2.0.0");
    compareVersions.mockReturnValue("up-to-date");

    await check({});

    expect(logSpy).not.toHaveBeenCalled();
  });

  it("outputs JSON when options.json is set", async () => {
    loadConfig.mockResolvedValue({ repo: "repo-url", target: "/tmp/somewhere" });
    readManifest.mockResolvedValue({ version: "1.0.0" });
    fetchRemoteTags.mockResolvedValue(["2.0.0"]);
    findLatestStable.mockReturnValue("2.0.0");
    compareVersions.mockReturnValue("update-available");

    await check({ json: true });

    expect(logSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(logSpy.mock.calls[0][0]);
    expect(parsed).toEqual({
      updateAvailable: true,
      installed: "1.0.0",
      latest: "2.0.0",
    });
  });

  it("checks every configured source in multi-source mode", async () => {
    loadConfig.mockResolvedValue({
      target: "/tmp/somewhere",
      sources: [{ repo: "repo-a" }, { repo: "repo-b" }],
    });
    readManifest.mockResolvedValue({ version: "1.0.0" });
    // Both sources resolve their latest tag via the same mocks.
    fetchRemoteTags.mockResolvedValue(["2.0.0"]);
    findLatestStable.mockReturnValue("2.0.0");
    compareVersions.mockReturnValue("update-available");

    await check({});

    expect(fetchRemoteTags).toHaveBeenCalledTimes(2);
    expect(fetchRemoteTags).toHaveBeenCalledWith("repo-a", { timeout: 5000 });
    expect(fetchRemoteTags).toHaveBeenCalledWith("repo-b", { timeout: 5000 });
    // One notification per source with an available update.
    expect(logSpy).toHaveBeenCalledTimes(2);
  });

  it("outputs a JSON array in multi-source JSON mode", async () => {
    loadConfig.mockResolvedValue({
      target: "/tmp/somewhere",
      sources: [{ repo: "repo-a" }, { repo: "repo-b" }],
    });
    readManifest.mockResolvedValue({ version: "1.0.0" });
    fetchRemoteTags.mockResolvedValue(["2.0.0"]);
    findLatestStable.mockReturnValue("2.0.0");
    compareVersions.mockReturnValue("update-available");

    await check({ json: true });

    expect(logSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(logSpy.mock.calls[0][0]);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({
      updateAvailable: true,
      installed: "1.0.0",
      latest: "2.0.0",
    });
  });

  it("honors the --repo override ahead of configured sources", async () => {
    loadConfig.mockResolvedValue({
      target: "/tmp/somewhere",
      sources: [{ repo: "repo-a" }, { repo: "repo-b" }],
    });
    readManifest.mockResolvedValue({ version: "1.0.0" });
    fetchRemoteTags.mockResolvedValue(["2.0.0"]);
    findLatestStable.mockReturnValue("2.0.0");
    compareVersions.mockReturnValue("update-available");

    await check({ repo: "override-repo" });

    expect(fetchRemoteTags).toHaveBeenCalledTimes(1);
    expect(fetchRemoteTags).toHaveBeenCalledWith("override-repo", { timeout: 5000 });
  });

  it("exits with code 1 when no manifest version is present", async () => {
    loadConfig.mockResolvedValue({ repo: "repo-url", target: "/tmp/somewhere" });
    readManifest.mockResolvedValue({ version: null });

    await expect(check({})).rejects.toThrow("exit:1");
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("No dotkiro manifest found")
    );
  });

  it("exits with code 1 when no repository source is configured", async () => {
    loadConfig.mockResolvedValue({ target: "/tmp/somewhere" });
    readManifest.mockResolvedValue({ version: "1.0.0" });

    await expect(check({})).rejects.toThrow("exit:1");
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("No repository source configured")
    );
  });

  it("exits with code 1 when a source fails to be checked", async () => {
    loadConfig.mockResolvedValue({ repo: "repo-url", target: "/tmp/somewhere" });
    readManifest.mockResolvedValue({ version: "1.0.0" });
    fetchRemoteTags.mockRejectedValue(new Error("network error"));

    await expect(check({})).rejects.toThrow("exit:1");
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("Error checking repo-url")
    );
  });
});
