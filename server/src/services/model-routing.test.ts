import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL_ROUTING_SETTINGS } from "@paperclipai/shared";
import {
  buildModelRoutingApprovalInteraction,
  classifyModelRoutingTask,
  readModelRoutingAnswer,
  resolveModelRouteProposal,
  validateModelRoutingSettings,
} from "./model-routing.js";

const candidates = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Free Worker",
    status: "idle",
    adapterType: "opencode_local",
    adapterConfig: { model: "openrouter/openai/gpt-oss-120b:free" },
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    name: "Codex Engineer",
    status: "idle",
    adapterType: "codex_local",
    adapterConfig: { model: "gpt-5.5", fastMode: true },
  },
  {
    id: "44444444-4444-4444-8444-444444444444",
    name: "Free Fallback Worker",
    status: "idle",
    adapterType: "opencode_local",
    adapterConfig: { model: "openrouter/openai/gpt-oss-20b:free" },
  },
];

describe("model routing", () => {
  it("routes bounded documentation work to the free lane", () => {
    const proposal = resolveModelRouteProposal({
      issueId: "33333333-3333-4333-8333-333333333333",
      title: "Correct a README typo",
      description: "Fix the spelling in one heading.",
      priority: "low",
      workMode: "standard",
      currentAgentId: candidates[1]!.id,
      candidates,
    });

    expect(proposal).toMatchObject({
      tier: "light",
      targetAgentId: candidates[0]!.id,
      adapterType: "opencode_local",
      model: "openrouter/openai/gpt-oss-120b:free",
      reasoningEffort: null,
      fastMode: false,
    });
  });

  it("uses the configured free fallback model when the primary light agent is unavailable", () => {
    const proposal = resolveModelRouteProposal({
      issueId: "33333333-3333-4333-8333-333333333333",
      title: "Correct a README typo",
      description: "Fix the spelling in one heading.",
      priority: "low",
      workMode: "standard",
      currentAgentId: candidates[1]!.id,
      candidates: [candidates[1]!, candidates[2]!],
    });

    expect(proposal).toMatchObject({
      tier: "light",
      targetAgentId: candidates[2]!.id,
      adapterType: "opencode_local",
      model: "openrouter/openai/gpt-oss-20b:free",
      fallbackFromModel: "openrouter/openai/gpt-oss-120b:free",
      routeWarnings: [
        "Primary model openrouter/openai/gpt-oss-120b:free was unavailable; using fallback openrouter/openai/gpt-oss-20b:free.",
      ],
    });
  });

  it("honors custom instance model routing settings", () => {
    const proposal = resolveModelRouteProposal({
      issueId: "33333333-3333-4333-8333-333333333333",
      title: "Implement account settings",
      currentAgentId: candidates[1]!.id,
      candidates: [
        {
          ...candidates[1]!,
          adapterConfig: { model: "gpt-5.5-prototype" },
        },
      ],
      settings: {
        ...DEFAULT_MODEL_ROUTING_SETTINGS,
        important: {
          ...DEFAULT_MODEL_ROUTING_SETTINGS.important,
          model: "gpt-5.5-prototype",
          reasoningEffort: "high",
        },
      },
    });

    expect(proposal).toMatchObject({
      tier: "important",
      model: "gpt-5.5-prototype",
      reasoningEffort: "high",
    });
  });

  it("rejects paid OpenRouter models unless explicitly allowed", () => {
    const settings = {
      ...DEFAULT_MODEL_ROUTING_SETTINGS,
      light: {
        ...DEFAULT_MODEL_ROUTING_SETTINGS.light,
        model: "openrouter/openai/gpt-4.1",
        fallbackModels: [],
      },
    };

    expect(validateModelRoutingSettings(settings)).toEqual([
      "light OpenRouter model openrouter/openai/gpt-4.1 is not a :free model.",
    ]);
    expect(resolveModelRouteProposal({
      issueId: "33333333-3333-4333-8333-333333333333",
      title: "Correct a README typo",
      currentAgentId: candidates[0]!.id,
      candidates,
      settings,
    })).toBeNull();
  });

  it.each([
    ["Design the service architecture", "difficult"],
    ["Perform a security review of authentication", "difficult"],
    ["Find the root cause of a production deadlock", "difficult"],
    ["Plan a complex database migration", "difficult"],
    ["Implement account settings", "important"],
  ])("classifies %s as %s", (title, tier) => {
    expect(classifyModelRoutingTask({ title }).tier).toBe(tier);
  });

  it("uses GPT-5.5 xhigh for difficult work and always disables Fast mode", () => {
    const proposal = resolveModelRouteProposal({
      issueId: "33333333-3333-4333-8333-333333333333",
      title: "Security review of the authorization architecture",
      priority: "high",
      workMode: "planning",
      currentAgentId: candidates[1]!.id,
      candidates,
    });

    expect(proposal).toMatchObject({
      tier: "difficult",
      targetAgentId: candidates[1]!.id,
      model: "gpt-5.5",
      reasoningEffort: "xhigh",
      fastMode: false,
    });
  });

  it("fails closed when the exact required agent/model is unavailable", () => {
    const proposal = resolveModelRouteProposal({
      issueId: "33333333-3333-4333-8333-333333333333",
      title: "Implement account settings",
      currentAgentId: candidates[0]!.id,
      candidates: [candidates[0]!],
    });
    expect(proposal).toBeNull();
  });

  it("builds an auditable approval card and parses each board choice", () => {
    const proposal = resolveModelRouteProposal({
      issueId: "33333333-3333-4333-8333-333333333333",
      title: "Implement account settings",
      currentAgentId: candidates[1]!.id,
      candidates,
    })!;
    const interaction = buildModelRoutingApprovalInteraction(
      proposal,
      "33333333-3333-4333-8333-333333333333",
    );

    expect(interaction.summary).toContain("Fast mode is disabled");
    expect(interaction.summary).toContain("does not bypass sandbox");
    expect(interaction.idempotencyKey).toContain(proposal.fingerprint);
    expect(readModelRoutingAnswer({
      answers: [{ questionId: "model_route_decision", optionIds: ["approve_once"] }],
    })).toBe("approve_once");
    expect(readModelRoutingAnswer({
      answers: [{ questionId: "model_route_decision", optionIds: ["yolo"] }],
    })).toBe("yolo");
    expect(readModelRoutingAnswer({
      answers: [{ questionId: "model_route_decision", optionIds: ["reject"] }],
    })).toBe("reject");
  });

  it("changes the fingerprint when task content changes", () => {
    const base = {
      issueId: "33333333-3333-4333-8333-333333333333",
      title: "Implement account settings",
      currentAgentId: candidates[1]!.id,
      candidates,
    };
    const first = resolveModelRouteProposal(base)!;
    const second = resolveModelRouteProposal({ ...base, description: "Include a security review." })!;
    expect(second.fingerprint).not.toBe(first.fingerprint);
  });
});
