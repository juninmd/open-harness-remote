import { expect, test } from "bun:test";
import { canAutoArchiveSession } from "../src/shared/session-retention";

const pullRequestCreated = "2026-12-05T10:00:00.000Z";

test("includes stopped PR sessions with no resume timestamp", () => {
  expect(canAutoArchiveSession({ state: "stopped", github_pr_number: 12, pull_request_created_at: pullRequestCreated })).toBe(true);
});

test("includes a resume that happened before the PR was created", () => {
  expect(canAutoArchiveSession({
    state: "stopped", github_pr_number: 12, pull_request_created_at: pullRequestCreated,
    last_resumed_at: "2026-12-05T09:00:00.000Z",
  })).toBe(true);
});

test("retains sessions resumed after the PR and all sessions that are not stopped", () => {
  expect(canAutoArchiveSession({
    state: "stopped", github_pr_number: 12, pull_request_created_at: pullRequestCreated,
    last_resumed_at: "2026-12-05T11:00:00.000Z",
  })).toBe(false);
  expect(canAutoArchiveSession({ state: "running", github_pr_number: 12, pull_request_created_at: pullRequestCreated })).toBe(false);
});

test("fails closed when PR metadata is missing or invalid", () => {
  expect(canAutoArchiveSession({ state: "stopped", pull_request_created_at: pullRequestCreated })).toBe(false);
  expect(canAutoArchiveSession({ state: "stopped", github_pr_number: 12, pull_request_created_at: "invalid" })).toBe(false);
  expect(canAutoArchiveSession({
    state: "stopped", github_pr_number: 12, pull_request_created_at: pullRequestCreated,
    last_resumed_at: "invalid",
  })).toBe(false);
});
