// @ts-check
import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import eslintConfigPrettier from "eslint-config-prettier/flat";
import tseslint from "typescript-eslint";

export default defineConfig(
  // "**/" patterns also work when a workspace config imports this file.
  globalIgnores(["**/dist/", "**/out/", "**/coverage/"]),
  js.configs.recommended,
  tseslint.configs.recommended,
  // The modules that every provider adapter shares: the agent core (#31), which
  // holds the tools of a run, the rule of which capability offers which of
  // them, and the system prompt; the request hardening (#30), which holds
  // the options of each request to a provider and the session that sends it;
  // and the steps of a run that both executors take the same way (#31).
  // Both must stay off every provider's wire types: an adapter maps what it
  // takes from them to its provider's own shape where it builds the request.
  // The rule is here rather than in a comment, because part 2 adds the second
  // adapter.
  {
    files: [
      "**/src/main/agents/agent-tools.ts",
      "**/src/main/agents/ask-person.ts",
      "**/src/main/agents/provider-request.ts",
      "**/src/main/agents/run-steps.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              // A scoped name needs its own pattern: `openai*` matches neither
              // `@openai/agents` nor `@openai/codex-sdk`, and the adapter of
              // part 2 is exactly where one of those would be reached for.
              group: [
                "@anthropic-ai/*",
                "@anthropic-ai/**",
                "openai*",
                "openai/**",
                "@openai/*",
                "@openai/**",
                // An adapter's client module is the nearest place a provider's
                // wire types sit, and it imports that provider's SDK; reaching
                // it from here would take those types in through the side door
                // and make a cycle besides.
                "./*-client.ts",
                "../**/*-client.ts",
              ],
              message:
                "This module is shared by every provider adapter and must stay off every provider's wire types. Declare what the adapters share in the provider-neutral shape of this module (AgentTool in agent-tools.ts, ProviderFetch in provider-request.ts), and map it to the provider's own shape in that adapter, where it builds the request.",
            },
          ],
        },
      ],
    },
  },
  // Must stay last: turns off rules that conflict with Prettier.
  eslintConfigPrettier,
);
