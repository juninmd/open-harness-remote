import { describe, expect, test } from "bun:test";
import { IssueClient, IssueProviderError, issueLinkForRepository } from "../src/server/issues";

interface Call {
  url: string;
  method: string;
  body: unknown;
}

function mockClient(respond: (call: Call) => { status?: number; json?: unknown } = () => ({})) {
  const calls: Call[] = [];
  const request = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const { status = 200, json = {} } = respond(call);
    return new Response(JSON.stringify(json), { status });
  }) as typeof fetch;
  return { client: new IssueClient(request), calls };
}

const repo = "https://github.com/o/r.git";

describe("IssueClient GitHub", () => {
  const credentials = { githubToken: "tok" };

  test("lists issues recently updated, ignoring pull requests and malformed rows", async () => {
    const { client, calls } = mockClient(() => ({
      json: [
        { number: 1, title: "Fix", body: "b", state: "open", labels: [{ name: "bug" }], html_url: "https://github.com/o/r/issues/1", created_at: "c", updated_at: "u" },
        { number: 2, title: "PR", state: "open", labels: [], pull_request: {} },
        { number: 0, title: "Bad", state: "open" },
      ],
    }));
    const issues = await client.listIssues(credentials, repo, { state: "all", limit: 500, recentlyUpdated: true });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ number: 1, title: "Fix", labels: ["bug"], url: "https://github.com/o/r/issues/1" });
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/repos/o/r/issues");
    expect(url.searchParams.get("per_page")).toBe("100");
    expect(url.searchParams.get("sort")).toBe("updated");
    expect(url.searchParams.get("direction")).toBe("desc");
    expect(url.searchParams.get("state")).toBe("all");
  });

  test("adds labels in one call and removes each old one, ignoring labels already gone", async () => {
    const { client, calls } = mockClient((call) => ({
      status: call.method === "DELETE" && call.url.includes("gone") ? 404 : 200,
    }));
    await client.updateIssueLabels(credentials, repo, 12, {
      add: ["status:review"],
      remove: ["status:todo", "gone one"],
    });
    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["POST", "https://api.github.com/repos/o/r/issues/12/labels"],
      ["DELETE", "https://api.github.com/repos/o/r/issues/12/labels/status%3Atodo"],
      ["DELETE", "https://api.github.com/repos/o/r/issues/12/labels/gone%20one"],
    ]);
    expect(calls[0]!.body).toEqual({ labels: ["status:review"] });
  });

  test("skips empty updates and rejects missing tokens or denied permissions", async () => {
    const { client, calls } = mockClient();
    await client.updateIssueLabels(credentials, repo, 1, { add: [], remove: [] });
    expect(calls).toEqual([]);
    await expect(client.listIssues({}, repo)).rejects.toThrow("token GitHub");
    const denied = mockClient(() => ({ status: 403 })).client;
    await expect(denied.updateIssueLabels(credentials, repo, 1, { add: ["x"], remove: [] }))
      .rejects.toBeInstanceOf(IssueProviderError);
  });

  test("creates labels with their colour and treats already-exists as success", async () => {
    const { client, calls } = mockClient((call) => ({
      status: (call.body as { name: string }).name === "b" ? 422 : 201,
    }));
    await client.ensureLabels(credentials, repo, [
      { name: "a", color: "3b82f6", description: "d" },
      { name: "b", color: "ef4444" },
    ]);
    expect(calls[0]).toMatchObject({
      url: "https://api.github.com/repos/o/r/labels",
      body: { name: "a", color: "3b82f6", description: "d" },
    });
    expect(calls).toHaveLength(2);
  });
});

describe("IssueClient GitLab", () => {
  const base = "https://gitlab.example.com";
  const projectRepo = `${base}/group/sub/project.git`;
  const credentials = { gitlabToken: "tok", gitlabBaseUrl: base };

  test("lists opened issues and maps their state", async () => {
    const { client, calls } = mockClient(() => ({
      json: [
        { iid: 7, title: "t", description: null, state: "opened", labels: ["bug"], web_url: `${base}/group/sub/project/-/issues/7`, created_at: "", updated_at: "" },
      ],
    }));
    const found = await client.listIssues(credentials, projectRepo, { state: "open", limit: 50, recentlyUpdated: true });
    expect(found[0]).toMatchObject({ number: 7, state: "open", url: `${base}/group/sub/project/-/issues/7` });
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/api/v4/projects/group%2Fsub%2Fproject/issues");
    expect(url.searchParams.get("state")).toBe("opened");
    expect(url.searchParams.get("order_by")).toBe("updated_at");
    expect(url.searchParams.get("sort")).toBe("desc");
  });

  test("relabels with one PUT and creates labels with # colour, ignoring 409", async () => {
    const { client, calls } = mockClient((call) => ({
      status: call.url.endsWith("/labels") && (call.body as { name: string }).name === "b" ? 409 : 200,
    }));
    await client.updateIssueLabels(credentials, projectRepo, 7, {
      add: ["status::review"],
      remove: ["status::todo"],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "PUT",
      url: `${base}/api/v4/projects/group%2Fsub%2Fproject/issues/7`,
      body: { add_labels: "status::review", remove_labels: "status::todo" },
    });
    await client.ensureLabels(credentials, projectRepo, [
      { name: "a", color: "3b82f6" },
      { name: "b", color: "ef4444" },
    ]);
    expect(calls[1]!.body).toMatchObject({ name: "a", color: "#3b82f6" });
    expect(calls).toHaveLength(3);
  });

  test("rejects a URL that is not a GitHub or GitLab repository", async () => {
    const { client } = mockClient();
    await expect(client.listIssues(credentials, "https://example.com/o/r.git")).rejects.toThrow("não é GitHub ou GitLab");
  });
});

describe("issueLinkForRepository", () => {
  test("accepts GitHub and GitLab issue URLs from the same repository only", () => {
    expect(issueLinkForRepository(repo, "https://github.com/o/r/issues/12", {})).toBe(true);
    expect(issueLinkForRepository(repo, "https://github.com/o/other/issues/12", {})).toBe(false);
    expect(issueLinkForRepository(repo, "https://github.com/o/r/pull/12", {})).toBe(false);
    expect(issueLinkForRepository(repo, "http://github.com/o/r/issues/12", {})).toBe(false);
    const base = "https://gitlab.example.com/gitlab";
    const project = `${base}/group/project.git`;
    expect(issueLinkForRepository(project, `${base}/group/project/-/issues/3`, { gitlabBaseUrl: base })).toBe(true);
    expect(issueLinkForRepository(project, `${base}/group/other/-/issues/3`, { gitlabBaseUrl: base })).toBe(false);
  });
});
