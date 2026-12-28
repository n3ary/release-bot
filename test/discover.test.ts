// Orchestration tests for discoverAndOpenPR.
//
// The helpers it calls (isReleasePRStale, closePullRequest,
// deleteBranchRef, bump maths) have their own unit tests. What is
// untested anywhere else is the decision the bot makes with them:
// an open release PR that is still based on main must be left alone,
// and one that main has moved past must be superseded - commented,
// closed, branch deleted - before a fresh PR is opened.
//
// That decision is the risky part of the bot: it closes a pull
// request. These tests pin both branches so a regression cannot
// silently start closing (or stop closing) PRs.

import { describe, expect, it, vi } from "vitest";
import type { Octokit } from "octokit";
import { discoverAndOpenPR } from "../src/commit.ts";

const OWNER = "n3ary";
const REPO = "app";
const MERGE_SHA = "merge-sha";
const MAIN_TIP = "main-tip";

// btoa, not Buffer: the repo targets Workers types, so the Node
// globals are not in scope for tsc.
const pkg = (version: string) =>
  btoa(JSON.stringify({ name: "app", version, private: true }, null, 2) + "\n");

interface MockOptions {
  /** Parent of the open release PR's head commit. */
  existingPrBase: string;
  /** Whether the repo has an open release PR at all. */
  hasOpenReleasePR?: boolean;
}

function makeOctokit(opts: MockOptions) {
  const calls = {
    comment: vi.fn(async () => ({ data: {} })),
    close: vi.fn(async () => ({ data: {} })),
    deleteRef: vi.fn(async () => ({ data: {} })),
    createRef: vi.fn(async () => ({ data: {} })),
    updateRef: vi.fn(async () => ({ data: {} })),
    createPull: vi.fn(async () => ({
      data: {
        number: 99,
        html_url: "https://example/99",
        node_id: "PR_99",
        head: { ref: "release/calver-26.12.28-2", sha: "new-head-sha" },
      },
    })),
    graphql: vi.fn(async () => ({})),
  };

  const octokit = {
    rest: {
      pulls: {
        list: vi.fn(async () => ({
          data:
            opts.hasOpenReleasePR === false
              ? []
              : [
                  {
                    number: 7,
                    html_url: "https://example/7",
                    node_id: "PR_7",
                    head: {
                      ref: "release/calver-26.12.28-1",
                      sha: "existing-head-sha",
                    },
                  },
                ],
        })),
        create: calls.createPull,
        update: calls.close,
      },
      issues: { createComment: calls.comment },
      git: {
        getCommit: vi.fn(async ({ commit_sha }: { commit_sha: string }) => {
          if (commit_sha === "existing-head-sha") {
            return { data: { parents: [{ sha: opts.existingPrBase }] } };
          }
          // The merge commit that triggered this run.
          return {
            data: { parents: [{ sha: "parent-sha" }], tree: { sha: "tree-sha" } },
          };
        }),
        getRef: vi.fn(async () => ({ data: { object: { sha: MAIN_TIP } } })),
        getTree: vi.fn(async () => ({
          data: { tree: [{ type: "blob", path: "package.json" }] },
        })),
        createBlob: vi.fn(async () => ({ data: { sha: "blob-sha" } })),
        createTree: vi.fn(async () => ({ data: { sha: "new-tree-sha" } })),
        createCommit: vi.fn(async () => ({ data: { sha: "new-commit-sha" } })),
        createRef: calls.createRef,
        updateRef: calls.updateRef,
        deleteRef: calls.deleteRef,
      },
      repos: {
        compareCommits: vi.fn(async () => ({
          data: { files: [{ filename: "src/index.ts" }] },
        })),
        getContent: vi.fn(async ({ ref }: { ref: string }) => ({
          data: {
            type: "file",
            encoding: "base64",
            content: pkg(ref === MERGE_SHA ? "26.12.28-1" : "26.12.28-1"),
          },
        })),
      },
    },
    graphql: calls.graphql,
  } as unknown as Octokit;

  return { octokit, calls };
}

const env = { TIMEZONE: "Europe/Bucharest" } as Parameters<
  typeof discoverAndOpenPR
>[5];

describe("discoverAndOpenPR: open release PR", () => {
  it("no-ops when the open release PR is still based on the tip of main", async () => {
    const { octokit, calls } = makeOctokit({ existingPrBase: MAIN_TIP });
    const log = vi.fn();

    const result = await discoverAndOpenPR(
      octokit,
      OWNER,
      REPO,
      "main",
      MERGE_SHA,
      env,
      log,
    );

    // Nothing is closed, deleted or opened.
    expect(calls.comment).not.toHaveBeenCalled();
    expect(calls.close).not.toHaveBeenCalled();
    expect(calls.deleteRef).not.toHaveBeenCalled();
    expect(calls.createPull).not.toHaveBeenCalled();
    expect(result.pr?.number).toBe(7);
  });

  it("supersedes the PR when main has moved past it", async () => {
    const { octokit, calls } = makeOctokit({ existingPrBase: "old-merge" });
    const log = vi.fn();

    await discoverAndOpenPR(octokit, OWNER, REPO, "main", MERGE_SHA, env, log);

    // Closed with an explanation, branch deleted...
    expect(calls.comment).toHaveBeenCalledTimes(1);
    expect(calls.close).toHaveBeenCalledTimes(1);
    expect(calls.deleteRef).toHaveBeenCalledTimes(1);
    // ...and a fresh release PR opened on top of the current main.
    expect(calls.createPull).toHaveBeenCalledTimes(1);
    expect(calls.graphql).toHaveBeenCalledTimes(1);
  });

  it("opens a PR when there is no open release PR", async () => {
    const { octokit, calls } = makeOctokit({
      existingPrBase: MAIN_TIP,
      hasOpenReleasePR: false,
    });
    const log = vi.fn();

    await discoverAndOpenPR(octokit, OWNER, REPO, "main", MERGE_SHA, env, log);

    expect(calls.comment).not.toHaveBeenCalled();
    expect(calls.close).not.toHaveBeenCalled();
    expect(calls.createPull).toHaveBeenCalledTimes(1);
  });
});
