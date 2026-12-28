import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { createModelSelection } from "@t3tools/shared/model";
import { describe, expect, it } from "vite-plus/test";

import { parseStatusLineAnsi, resolveStatusLineEffort } from "./ClaudeStatusLine.logic";

const instanceId = ProviderInstanceId.make("claudeAgent");
const models: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "claude-opus-5-5",
    name: "Opus 5.5",
    isCustom: false,
    capabilities: {
      optionDescriptors: [
        {
          id: "effort",
          label: "Effort",
          type: "select",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium", isDefault: true },
            { id: "high", label: "High" },
          ],
        },
      ],
    },
  },
];

describe("resolveStatusLineEffort", () => {
  it("reports the thread's chosen effort over the model default", () => {
    const selection = createModelSelection(instanceId, "claude-opus-5-5", [
      { id: "effort", value: "high" },
    ]);
    expect(resolveStatusLineEffort(selection, models, null)).toBe("high");
  });

  it("falls back to the model default when the thread chose none", () => {
    const selection = createModelSelection(instanceId, "claude-opus-5-5");
    expect(resolveStatusLineEffort(selection, models, null)).toBe("medium");
  });
});

describe("parseStatusLineAnsi", () => {
  it("maps SGR colours and weights onto spans and drops other escapes", () => {
    /** Statusline scripts colour segments with SGR and may emit OSC 8 hyperlinks. */
    expect(
      parseStatusLineAnsi(
        "\u001b[1;32mmain\u001b[0m | \u001b[38;5;196mctx 87%\u001b[39m \u001b]8;;https://x\u0007link\u001b]8;;\u0007",
      ),
    ).toEqual([
      { text: "main", style: { bold: true, color: "#0dbc79" } },
      { text: " | ", style: {} },
      { text: "ctx 87%", style: { color: "rgb(255, 0, 0)" } },
      { text: " ", style: {} },
      { text: "link", style: {} },
    ]);
  });
});
