import { describe, expect, test } from "bun:test";
import {
  EMPTY_CUSTOM_PROVIDER,
  toCustomProviderDraft,
  toCustomProviderInput,
} from "../src/web/pages/settings/custom-provider-draft";

describe("custom provider form draft", () => {
  test("turns the header form into the API shape without an empty secret", () => {
    const input = toCustomProviderInput({
      ...EMPTY_CUSTOM_PROVIDER,
      id: "corp",
      name: " Corp ",
      baseUrl: "https://llm.corp/v1 ",
      authType: "header",
      headerName: "x-litellm-api-key",
      headers: "x-tenant: acme\nx-trace: a:b\n\n",
      models: "corp-coder, corp-chat\n",
    });
    expect(input).toEqual({
      name: "Corp",
      baseUrl: "https://llm.corp/v1",
      enabled: true,
      auth: { type: "header", headerName: "x-litellm-api-key" },
      headers: { "x-tenant": "acme", "x-trace": "a:b" },
      models: ["corp-coder", "corp-chat"],
    });
    expect("secret" in input).toBe(false);
  });

  test("round-trips an OAuth2 provider for editing", () => {
    const draft = toCustomProviderDraft({
      id: "oidc",
      name: "OIDC",
      baseUrl: "https://gw/v1",
      enabled: false,
      auth: { type: "oauth2", tokenUrl: "https://idp/token", clientId: "harness", scope: "llm" },
      headers: {},
      models: [],
      secretSet: true,
    });
    expect(draft.secret).toBe("");
    expect(toCustomProviderInput(draft).auth).toEqual({
      type: "oauth2",
      tokenUrl: "https://idp/token",
      clientId: "harness",
      scope: "llm",
    });
  });

  test("sends a typed secret and parses header prefixes", () => {
    const input = toCustomProviderInput({
      ...EMPTY_CUSTOM_PROVIDER,
      name: "Gateway",
      baseUrl: "https://gw/v1",
      authType: "header",
      headerName: "Authorization",
      prefix: "Basic ",
      secret: "abc",
    });
    expect(input.auth).toEqual({ type: "header", headerName: "Authorization", prefix: "Basic " });
    expect(input.secret).toBe("abc");
  });
});
