import { createHash } from "node:crypto";
import type { InstanceModelRoutingSettings, InstanceModelRoutingTierSettings } from "@paperclipai/shared";
import { DEFAULT_MODEL_ROUTING_SETTINGS } from "@paperclipai/shared";

export const MODEL_ROUTING_APPROVAL_QUESTION_ID = "model_route_decision";
export const MODEL_ROUTING_APPROVE_OPTION_ID = "approve_once";
export const MODEL_ROUTING_YOLO_OPTION_ID = "yolo";
export const MODEL_ROUTING_REJECT_OPTION_ID = "reject";

export type ModelRoutingTier = "light" | "important" | "difficult";

export type ModelRoutingCandidate = {
  id: string;
  name: string;
  status: string;
  adapterType: string;
  adapterConfig: Record<string, unknown>;
};

export type ModelRouteProposal = {
  tier: ModelRoutingTier;
  targetAgentId: string;
  targetAgentName: string;
  adapterType: "opencode_local" | "codex_local";
  model: string;
  reasoningEffort: "high" | "xhigh" | null;
  fastMode: false;
  rationale: string[];
  routeWarnings: string[];
  fallbackFromModel: string | null;
  fingerprint: string;
};

const DIFFICULT_PATTERNS: Array<[RegExp, string]> = [
  [/\b(?:architect|architecture|system design|technical design)\b/i, "Architecture or system-design work was detected."],
  [/\b(?:security review|security audit|threat model|vulnerabilit|authentication|authorization|permission)\b/i, "Security-sensitive work was detected."],
  [/\b(?:deep debug|root cause|race condition|deadlock|memory leak|production incident)\b/i, "Deep debugging or production-failure analysis was detected."],
  [/\b(?:complex migration|schema migration|database migration|data migration|major migration)\b/i, "A complex migration was detected."],
];

const LIGHT_PATTERNS: Array<[RegExp, string]> = [
  [/\b(?:typo|spelling|formatting|copy edit|wording)\b/i, "The task appears to be a small text-only correction."],
  [/\b(?:readme|documentation|docs)\b/i, "The task appears documentation-focused."],
  [/\b(?:summari[sz]e|status update|inventory|list files|explain)\b/i, "The task appears read-heavy and bounded."],
];

const SUBSTANTIVE_PATTERNS = /\b(?:implement|feature|refactor|bug|test|api|database|deploy|docker|kubernetes|integration|workflow)\b/i;

function configuredModel(config: Record<string, unknown>): string {
  return typeof config.model === "string" ? config.model.trim().toLowerCase() : "";
}

function isAvailable(candidate: ModelRoutingCandidate) {
  return candidate.status !== "paused" && candidate.status !== "terminated" && candidate.status !== "pending_approval";
}

function normalizeModel(value: string) {
  return value.trim().toLowerCase();
}

function isOpenRouterModel(model: string) {
  return normalizeModel(model).startsWith("openrouter/");
}

function isOpenRouterFreeModel(model: string) {
  return isOpenRouterModel(model) && normalizeModel(model).endsWith(":free");
}

function modelRoutingTierSettings(
  settings: InstanceModelRoutingSettings,
  tier: ModelRoutingTier,
): InstanceModelRoutingTierSettings {
  return settings[tier];
}

function configuredModelsForTier(settings: InstanceModelRoutingSettings, tier: ModelRoutingTier) {
  const tierSettings = modelRoutingTierSettings(settings, tier);
  return [tierSettings.model, ...tierSettings.fallbackModels]
    .map((model) => model.trim())
    .filter((model, index, models) => model.length > 0 && models.indexOf(model) === index);
}

export function validateModelRoutingSettings(settings: InstanceModelRoutingSettings): string[] {
  const errors: string[] = [];
  for (const tier of ["light", "important", "difficult"] as const) {
    const tierSettings = modelRoutingTierSettings(settings, tier);
    if (tierSettings.fastMode) {
      errors.push(`${tier} route must keep Fast mode disabled.`);
    }
    for (const model of configuredModelsForTier(settings, tier)) {
      if (!settings.allowPaidOpenRouterModels && isOpenRouterModel(model) && !isOpenRouterFreeModel(model)) {
        errors.push(`${tier} OpenRouter model ${model} is not a :free model.`);
      }
    }
  }
  return errors;
}

export function classifyModelRoutingTask(input: {
  title: string;
  description?: string | null;
  priority?: string | null;
  workMode?: string | null;
}): { tier: ModelRoutingTier; rationale: string[] } {
  const text = `${input.title}\n${input.description ?? ""}`.trim();
  const difficultReasons = DIFFICULT_PATTERNS.filter(([pattern]) => pattern.test(text)).map(([, reason]) => reason);
  if (difficultReasons.length > 0) return { tier: "difficult", rationale: difficultReasons };

  const lightReasons = LIGHT_PATTERNS.filter(([pattern]) => pattern.test(text)).map(([, reason]) => reason);
  if (
    lightReasons.length > 0
    && !SUBSTANTIVE_PATTERNS.test(text)
    && text.length <= 1600
    && input.priority !== "critical"
    && input.workMode !== "planning"
  ) {
    return { tier: "light", rationale: lightReasons };
  }

  return {
    tier: "important",
    rationale: ["The task requires substantive work or is not clearly safe to place in the light-work lane."],
  };
}

export function resolveModelRouteProposal(input: {
  issueId: string;
  title: string;
  description?: string | null;
  priority?: string | null;
  workMode?: string | null;
  currentAgentId: string;
  candidates: ModelRoutingCandidate[];
  settings?: InstanceModelRoutingSettings;
}): ModelRouteProposal | null {
  const classification = classifyModelRoutingTask(input);
  const eligible = input.candidates.filter(isAvailable);
  const settings = input.settings ?? DEFAULT_MODEL_ROUTING_SETTINGS;
  const settingsErrors = validateModelRoutingSettings(settings);
  if (settingsErrors.length > 0) return null;
  const wantedTierSettings = modelRoutingTierSettings(settings, classification.tier);
  const wantedAdapter = wantedTierSettings.adapterType;
  const modelOptions = configuredModelsForTier(settings, classification.tier);
  let wantedModel = modelOptions[0] ?? wantedTierSettings.model;
  let target: ModelRoutingCandidate | null = null;
  let fallbackFromModel: string | null = null;
  for (const model of modelOptions) {
    const matching = eligible.filter((candidate) =>
      candidate.adapterType === wantedAdapter && configuredModel(candidate.adapterConfig) === normalizeModel(model),
    );
    const candidate = matching.find((entry) => entry.id === input.currentAgentId) ?? matching[0] ?? null;
    if (candidate) {
      target = candidate;
      wantedModel = model;
      fallbackFromModel = model === modelOptions[0] ? null : modelOptions[0] ?? null;
      break;
    }
  }
  if (!target) return null;

  const reasoningEffort = wantedTierSettings.reasoningEffort;
  const routeWarnings = [
    ...settingsErrors,
    ...(fallbackFromModel ? [`Primary model ${fallbackFromModel} was unavailable; using fallback ${wantedModel}.`] : []),
  ];
  const fingerprintPayload = {
    issueId: input.issueId,
    title: input.title.trim(),
    description: input.description?.trim() ?? "",
    priority: input.priority ?? "",
    workMode: input.workMode ?? "",
    tier: classification.tier,
    targetAgentId: target.id,
    adapterType: wantedAdapter,
    model: wantedModel,
    reasoningEffort,
    fastMode: false,
    fallbackFromModel,
  };

  return {
    tier: classification.tier,
    targetAgentId: target.id,
    targetAgentName: target.name,
    adapterType: wantedAdapter,
    model: wantedModel,
    reasoningEffort,
    fastMode: false,
    rationale: classification.rationale,
    routeWarnings,
    fallbackFromModel,
    fingerprint: createHash("sha256").update(JSON.stringify(fingerprintPayload)).digest("hex"),
  };
}

export function buildModelRoutingApprovalInteraction(proposal: ModelRouteProposal, issueId: string) {
  const reasoning = proposal.reasoningEffort ?? "provider default";
  return {
    kind: "ask_user_questions" as const,
    title: "Approve model route",
    summary: [
      `Paperclip classified this task as **${proposal.tier}**.`,
      `Proposed route: **${proposal.targetAgentName}** using \`${proposal.model}\` with \`${reasoning}\` reasoning.`,
      "Fast mode is disabled.",
      ...(proposal.routeWarnings.length > 0 ? ["Guardrails: " + proposal.routeWarnings.join(" ")] : []),
      "Why: " + proposal.rationale.join(" "),
      "YOLO applies only to model routing for this issue. It does not bypass sandbox, host-access, secret, budget, or spending approvals.",
    ].join("\n\n"),
    continuationPolicy: "wake_assignee" as const,
    idempotencyKey: `model-route:${issueId}:${proposal.fingerprint}`,
    payload: {
      version: 1 as const,
      title: "Choose how Paperclip should route this task",
      submitLabel: "Apply decision",
      questions: [{
        id: MODEL_ROUTING_APPROVAL_QUESTION_ID,
        prompt: `Use ${proposal.model} with ${reasoning} reasoning for this ${proposal.tier} task?`,
        helpText: proposal.rationale.join(" "),
        selectionMode: "single" as const,
        required: true,
        options: [
          { id: MODEL_ROUTING_APPROVE_OPTION_ID, label: "Approve once", description: "Approve this exact route; ask again if the task or route changes." },
          { id: MODEL_ROUTING_YOLO_OPTION_ID, label: "YOLO this issue", description: "Automatically approve later model-route changes for this issue only." },
          { id: MODEL_ROUTING_REJECT_OPTION_ID, label: "Reject", description: "Do not run an AI model for this task." },
        ],
      }],
    },
  };
}

export function readModelRoutingAnswer(result: unknown): "approve_once" | "yolo" | "reject" | null {
  if (!result || typeof result !== "object") return null;
  const answers = (result as { answers?: unknown }).answers;
  if (!Array.isArray(answers)) return null;
  const answer = answers.find((entry) =>
    entry && typeof entry === "object" && (entry as { questionId?: unknown }).questionId === MODEL_ROUTING_APPROVAL_QUESTION_ID,
  ) as { optionIds?: unknown } | undefined;
  const selected = Array.isArray(answer?.optionIds) ? answer.optionIds[0] : null;
  return selected === MODEL_ROUTING_APPROVE_OPTION_ID || selected === MODEL_ROUTING_YOLO_OPTION_ID || selected === MODEL_ROUTING_REJECT_OPTION_ID
    ? selected
    : null;
}
