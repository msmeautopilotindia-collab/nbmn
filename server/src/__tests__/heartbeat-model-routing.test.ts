import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  activityLog,
  agents,
  agentRuntimeState,
  agentWakeupRequests,
  companySecretBindings,
  companySecrets,
  companySkills,
  companies,
  createDb,
  documentAnnotationAnchorSnapshots,
  documentAnnotationComments,
  documentAnnotationThreads,
  documentRevisions,
  documents,
  executionWorkspaces,
  heartbeatRunEvents,
  heartbeatRuns,
  instanceSettings,
  issueComments,
  issueDocuments,
  issuePlanDecompositions,
  issueRelations,
  issueThreadInteractions,
  issueTreeHoldMembers,
  issueTreeHolds,
  issueWorkProducts,
  issues,
  projectWorkspaces,
  projects,
  workspaceOperations,
} from "@paperclipai/db";
import { DEFAULT_MODEL_ROUTING_SETTINGS } from "@paperclipai/shared";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";

const mockAdapterExecute = vi.hoisted(() =>
  vi.fn(async () => ({
    exitCode: 0,
    signal: null,
    timedOut: false,
    errorMessage: null,
    summary: "Model-routed run executed.",
    provider: "test",
    model: "test-model",
  })),
);

vi.mock("../adapters/index.ts", async () => {
  const actual = await vi.importActual<typeof import("../adapters/index.ts")>("../adapters/index.ts");
  return {
    ...actual,
    getServerAdapter: vi.fn(() => ({
      supportsLocalAgentJwt: false,
      execute: mockAdapterExecute,
    })),
  };
});

import { heartbeatService } from "../services/heartbeat.ts";
import { instanceSettingsService } from "../services/instance-settings.js";
import { issueThreadInteractionService } from "../services/issue-thread-interactions.js";

const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport().catch((error) => ({
  supported: false as const,
  reason: error instanceof Error ? error.message : String(error),
}));
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

if (!embeddedPostgresSupport.supported) {
  console.warn(
    `Skipping embedded Postgres model-routing heartbeat tests on this host: ${
      embeddedPostgresSupport.reason ?? "unsupported environment"
    }`,
  );
}

describeEmbeddedPostgres("heartbeat model routing gate", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  const previousApprovalRequired = process.env.PAPERCLIP_MODEL_ROUTING_APPROVAL_REQUIRED;
  const previousOpenRouterKey = process.env.OPENROUTER_API_KEY;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-heartbeat-model-routing-");
    db = createDb(tempDb.connectionString);
  }, 20_000);

  afterEach(async () => {
    process.env.PAPERCLIP_MODEL_ROUTING_APPROVAL_REQUIRED = previousApprovalRequired;
    process.env.OPENROUTER_API_KEY = previousOpenRouterKey;
    mockAdapterExecute.mockClear();
    await db.delete(issueComments);
    await db.delete(issueDocuments);
    await db.delete(documentAnnotationComments);
    await db.delete(documentAnnotationAnchorSnapshots);
    await db.delete(documentAnnotationThreads);
    await db.delete(documentRevisions);
    await db.delete(documents);
    await db.delete(issueRelations);
    await db.delete(issuePlanDecompositions);
    await db.delete(issueTreeHoldMembers);
    await db.delete(issueTreeHolds);
    await db.delete(issueWorkProducts);
    await db.delete(workspaceOperations);
    await db.delete(executionWorkspaces);
    await db.delete(projectWorkspaces);
    await db.delete(projects);
    await db.delete(issueThreadInteractions);
    await db.delete(activityLog);
    await db.delete(heartbeatRunEvents);
    await db.delete(heartbeatRuns);
    await db.delete(agentWakeupRequests);
    await db.delete(issues);
    await db.delete(agentRuntimeState);
    await db.delete(companySkills);
    await db.delete(companySecretBindings);
    await db.delete(companySecrets);
    await db.delete(agents);
    await db.delete(instanceSettings);
    await db.delete(companies);
  });

  afterAll(async () => {
    await tempDb?.cleanup().catch((error) => {
      console.warn(
        `Failed to clean embedded Postgres model-routing test database: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    });
  });

  async function waitForRunToSettle(heartbeat: ReturnType<typeof heartbeatService>, runId: string) {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const run = await heartbeat.getRun(runId);
      if (!run || (run.status !== "queued" && run.status !== "running")) return run;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return heartbeat.getRun(runId);
  }

  async function waitForLatestAgentRunToSettle(heartbeat: ReturnType<typeof heartbeatService>, agentId: string) {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const [run] = await db
        .select()
        .from(heartbeatRuns)
        .where(eq(heartbeatRuns.agentId, agentId))
        .orderBy(heartbeatRuns.createdAt)
        .limit(1);
      if (run) return waitForRunToSettle(heartbeat, run.id);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
  }

  async function seedFixture() {
    const companyId = randomUUID();
    const codexAgentId = randomUUID();
    const freeAgentId = randomUUID();
    const issueId = randomUUID();
    const issuePrefix = `T${companyId.replace(/-/g, "").slice(0, 6).toUpperCase()}`;

    await db.insert(companies).values({
      id: companyId,
      name: "Paperclip",
      issuePrefix,
      requireBoardApprovalForNewAgents: false,
    });

    await instanceSettingsService(db).updateGeneral({
      modelRouting: {
        ...DEFAULT_MODEL_ROUTING_SETTINGS,
        approvalRequired: true,
      },
    });

    await db.insert(agents).values([
      {
        id: codexAgentId,
        companyId,
        name: "Codex Engineer",
        role: "engineer",
        status: "idle",
        adapterType: "codex_local",
        adapterConfig: { model: "gpt-5.5" },
        runtimeConfig: {},
        permissions: {},
      },
      {
        id: freeAgentId,
        companyId,
        name: "Free Worker",
        role: "docs",
        status: "idle",
        adapterType: "opencode_local",
        adapterConfig: { model: "openrouter/openai/gpt-oss-120b:free" },
        runtimeConfig: {},
        permissions: {},
      },
    ]);

    await db.insert(issues).values({
      id: issueId,
      companyId,
      title: "Correct a README typo",
      description: "Fix one spelling mistake in the introduction.",
      status: "todo",
      priority: "low",
      assigneeAgentId: codexAgentId,
      issueNumber: 1,
      identifier: `${issuePrefix}-1`,
    });

    return { companyId, codexAgentId, freeAgentId, issueId };
  }

  it("stops before adapter execution and asks the board to approve a model route", async () => {
    process.env.OPENROUTER_API_KEY = "test-openrouter-key";
    const fixture = await seedFixture();
    const heartbeat = heartbeatService(db);

    const run = await heartbeat.wakeup(fixture.codexAgentId, {
      source: "assignment",
      triggerDetail: "system",
      reason: "issue_assigned",
      payload: { issueId: fixture.issueId },
      contextSnapshot: { issueId: fixture.issueId },
    });
    expect(run).toBeTruthy();
    const settled = await waitForRunToSettle(heartbeat, run!.id);

    expect(settled?.status).toBe("succeeded");
    expect(settled?.resultJson).toMatchObject({
      modelRoutingGate: {
        state: "awaiting_approval",
        modelInvoked: false,
      },
    });
    expect(mockAdapterExecute).not.toHaveBeenCalled();

    const [interaction] = await db
      .select()
      .from(issueThreadInteractions)
      .where(eq(issueThreadInteractions.issueId, fixture.issueId));
    expect(interaction).toMatchObject({
      kind: "ask_user_questions",
      status: "pending",
      continuationPolicy: "wake_assignee",
      sourceRunId: run!.id,
    });
  });

  it("applies an approved route and hands execution to the selected agent", async () => {
    process.env.OPENROUTER_API_KEY = "test-openrouter-key";
    const fixture = await seedFixture();
    const heartbeat = heartbeatService(db);

    const firstRun = await heartbeat.wakeup(fixture.codexAgentId, {
      source: "assignment",
      triggerDetail: "system",
      reason: "issue_assigned",
      payload: { issueId: fixture.issueId },
      contextSnapshot: { issueId: fixture.issueId },
    });
    await waitForRunToSettle(heartbeat, firstRun!.id);

    const [interaction] = await db
      .select()
      .from(issueThreadInteractions)
      .where(eq(issueThreadInteractions.issueId, fixture.issueId));
    expect(interaction).toBeTruthy();

    await issueThreadInteractionService(db).answerQuestions(
      { id: fixture.issueId, companyId: fixture.companyId },
      interaction!.id,
      {
        answers: [{ questionId: "model_route_decision", optionIds: ["approve_once"] }],
      },
      { userId: "local-board" },
    );

    const approvalRun = await heartbeat.wakeup(fixture.codexAgentId, {
      source: "assignment",
      triggerDetail: "system",
      reason: "model_route_answered",
      payload: { issueId: fixture.issueId },
      contextSnapshot: { issueId: fixture.issueId },
    });
    const settledApprovalRun = await waitForRunToSettle(heartbeat, approvalRun!.id);

    expect(settledApprovalRun?.resultJson).toMatchObject({
      modelRoutingGate: {
        state: "rerouted",
        modelInvoked: false,
        targetAgentId: fixture.freeAgentId,
      },
    });

    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline && mockAdapterExecute.mock.calls.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(mockAdapterExecute).toHaveBeenCalledTimes(1);
    await waitForLatestAgentRunToSettle(heartbeat, fixture.freeAgentId);

    const [issue] = await db.select().from(issues).where(eq(issues.id, fixture.issueId));
    expect(issue?.assigneeAgentId).toBe(fixture.freeAgentId);
    expect(issue?.executionPolicy).toMatchObject({
      modelRouting: {
        approvalMode: "approve_once",
        targetAgentId: fixture.freeAgentId,
        adapterType: "opencode_local",
        model: "openrouter/openai/gpt-oss-120b:free",
      },
    });
  });
});
