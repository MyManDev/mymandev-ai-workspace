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
  // The shared agent core (#31) holds the tools of a run, the rule of which
  // capability offers which of them, and the system prompt, for every provider
  // adapter. It must stay off every provider's wire types: an adapter maps a
  // tool to its provider's own shape where it builds the request. The rule is
  // here rather than in a comment, because part 2 adds the second adapter.
  {
    files: ["**/src/main/agents/agent-tools.ts"],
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
              ],
              message:
                "agent-tools.ts is shared by every provider adapter and must stay off every provider's wire types. Declare the tool as AgentTool here, and map it to the provider's own shape in that adapter, where it builds the request.",
            },
          ],
        },
      ],
    },
  },
  // Must stay last: turns off rules that conflict with Prettier.
  eslintConfigPrettier,
);
