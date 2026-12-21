import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { parseAgents } from "../src/server/agents";
import { parseMcpCatalog, parsePluginCatalog, parseSkillCatalog } from "../src/server/catalogs";
import { PromptTemplateError, validatePromptInput } from "../src/server/prompt-templates";
import { parseSubscriptionInput } from "../src/server/push";
import { parseGithubSkillRepository, splitSkillSources } from "../src/server/skill-sources";
import { ProviderSettingsInputError, validateProviderUpdate } from "../src/server/providers";
import { escapeTelegramHtml, formatTelegramPayload } from "../src/server/telegram";
import { tokenize } from "../src/shared/skill-match";
import { renderMarkdown } from "../src/web/markdown";

describe("fuzz: critical parsers never throw on arbitrary input", () => {
  test("parseAgents returns only safe selectable agent names", () => {
    fc.assert(fc.property(fc.string({ maxLength: 600 }), body => {
      const result = parseAgents(body);
      if (result === undefined) return;
      expect(result.length).toBeLessThanOrEqual(200);
      for (const agent of result) {
        expect(agent.name).toMatch(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/);
        expect(["compaction", "title", "summary"]).not.toContain(agent.name);
        expect(agent.description.length).toBeLessThanOrEqual(240);
        expect(["primary", "subagent", "all"]).toContain(agent.mode);
      }
    }), { numRuns: 250 });
  });

  test("parseGithubSkillRepository only returns plain GitHub repository targets", () => {
    fc.assert(fc.property(fc.string({ maxLength: 250 }), entry => {
      const parsed = parseGithubSkillRepository(entry);
      if (!parsed) return;
      expect(parsed.url).toMatch(/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.git$/);
      expect(parsed.dir).toMatch(/^[A-Za-z0-9_.-]+__[A-Za-z0-9_.-]+$/);
      expect(parsed.dir).not.toContain("/");
      expect(parsed.dir.split("__").every(part => part && !/^\.+$/.test(part))).toBe(true);
    }), { numRuns: 300 });
  });

  test("splitSkillSources caps repositories and drops every GitHub URL from OpenCode entries", () => {
    fc.assert(fc.property(fc.array(fc.oneof(fc.string({ maxLength: 150 }), fc.integer(), fc.boolean(), fc.constant(null)), { maxLength: 30 }), items => {
      const result = splitSkillSources(items);
      expect(result.repositories.length).toBeLessThanOrEqual(10);
      expect(new Set(result.repositories.map(repo => repo.dir.toLowerCase())).size).toBe(result.repositories.length);
      for (const entry of result.entries) {
        if (typeof entry === "string") expect(parseGithubSkillRepository(entry)).toBeUndefined();
      }
    }), { numRuns: 150 });
  });

  test("marketplace parsers ignore malformed rows instead of throwing", () => {
    fc.assert(fc.property(fc.jsonValue({ maxDepth: 5 }), payload => {
      const safety = (read: () => unknown) => {
        try { return read(); } catch (error) {
          expect(error).toBeInstanceOf(Error);
          expect((error as Error).name).not.toBe("TypeError");
          return undefined;
        }
      };
      safety(() => parseMcpCatalog(payload));
      safety(() => parsePluginCatalog(payload));
      safety(() => parseSkillCatalog(payload));
    }), { numRuns: 200 });
  });

  test("parseSubscriptionInput accepts only structurally valid subscriptions", () => {
    fc.assert(fc.property(fc.jsonValue({ maxDepth: 4 }), payload => {
      const parsed = parseSubscriptionInput(payload);
      if (!parsed) return;
      expect(parsed.endpoint).toMatch(/^https:\/\//);
      expect(parsed.p256dh.length).toBeGreaterThan(0);
      expect(parsed.auth.length).toBeGreaterThan(0);
    }), { numRuns: 250 });
  });

  test("validateProviderUpdate and prompt validation only throw typed validation errors", () => {
    fc.assert(fc.property(fc.jsonValue({ maxDepth: 3 }), payload => {
      try {
        validateProviderUpdate(payload);
      } catch (error) {
        expect(error).toBeInstanceOf(ProviderSettingsInputError);
      }
      try {
        validatePromptInput(payload);
      } catch (error) {
        expect(error).toBeInstanceOf(PromptTemplateError);
      }
    }), { numRuns: 200 });
  });

  test("markdown output never contains raw script/iframe or javascript links for arbitrary input", () => {
    fc.assert(fc.property(fc.string({ maxLength: 250 }), source => {
      const html = renderMarkdown(source);
      expect(html).not.toContain("<script");
      expect(html).not.toContain("<iframe");
      expect(html.toLowerCase()).not.toContain('href="javascript:');
      expect(html).not.toContain("\u0000");
    }), { numRuns: 200 });
  });

  test("tokenize yields unique lowercase tokens over the allowed alphabet", () => {
    fc.assert(fc.property(fc.string({ maxLength: 200 }), text => {
      const tokens = tokenize(text);
      expect(new Set(tokens).size).toBe(tokens.length);
      for (const token of tokens) {
        expect(token.length).toBeGreaterThan(2);
        expect(token).toMatch(/^[a-z0-9_+#.-]+$/);
      }
    }), { numRuns: 200 });
  });

  test("telegram formatting escapes arbitrary payload content", () => {
    fc.assert(fc.property(fc.string({ maxLength: 120 }), fc.string({ maxLength: 120 }), (title, body) => {
      const output = formatTelegramPayload({ title, body, url: "https://harness.example/session?id=x" }, "https://harness.example");
      expect(escapeTelegramHtml(title)).toBe(output.split("\n")[0]!.replace(/^<b>|<\/b>$/g, ""));
      expect(output).not.toContain("<script");
      expect(output).not.toContain("</b><");
    }), { numRuns: 150 });
  });
});
