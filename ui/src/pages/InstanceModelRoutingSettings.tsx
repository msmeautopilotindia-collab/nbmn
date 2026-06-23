import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_MODEL_ROUTING_SETTINGS,
  type InstanceModelRoutingSettings,
  type InstanceModelRoutingTierSettings,
} from "@paperclipai/shared";
import { Route } from "lucide-react";
import { instanceSettingsApi } from "@/api/instanceSettings";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { Button } from "@/components/ui/button";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { queryKeys } from "@/lib/queryKeys";

type TierKey = "light" | "important" | "difficult";

const TIER_LABELS: Record<TierKey, string> = {
  light: "Light work",
  important: "Important coding",
  difficult: "Difficult work",
};

const TIER_HINTS: Record<TierKey, string> = {
  light: "Docs, typo fixes, summaries, and bounded read-heavy tasks.",
  important: "Normal implementation work that should use your Codex subscription.",
  difficult: "Architecture decisions, deep debugging, security reviews, and complex migrations.",
};

function normalizeSettings(value: InstanceModelRoutingSettings | undefined): InstanceModelRoutingSettings {
  return {
    ...DEFAULT_MODEL_ROUTING_SETTINGS,
    ...(value ?? {}),
    light: { ...DEFAULT_MODEL_ROUTING_SETTINGS.light, ...(value?.light ?? {}) },
    important: { ...DEFAULT_MODEL_ROUTING_SETTINGS.important, ...(value?.important ?? {}) },
    difficult: { ...DEFAULT_MODEL_ROUTING_SETTINGS.difficult, ...(value?.difficult ?? {}) },
  };
}

function fallbackText(settings: InstanceModelRoutingTierSettings) {
  return settings.fallbackModels.join("\n");
}

function parseFallbackModels(value: string) {
  return value
    .split(/\r?\n|,/)
    .map((entry) => entry.trim())
    .filter((entry, index, entries) => entry.length > 0 && entries.indexOf(entry) === index);
}

function paidOpenRouterWarnings(settings: InstanceModelRoutingSettings) {
  if (settings.allowPaidOpenRouterModels) return [];
  const warnings: string[] = [];
  for (const tier of ["light", "important", "difficult"] as TierKey[]) {
    const models = [settings[tier].model, ...settings[tier].fallbackModels];
    for (const model of models) {
      const normalized = model.trim().toLowerCase();
      if (normalized.startsWith("openrouter/") && !normalized.endsWith(":free")) {
        warnings.push(`${TIER_LABELS[tier]} uses non-free OpenRouter model ${model}.`);
      }
    }
  }
  return warnings;
}

export function InstanceModelRoutingSettings() {
  const { setBreadcrumbs } = useBreadcrumbs();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<InstanceModelRoutingSettings>(DEFAULT_MODEL_ROUTING_SETTINGS);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setBreadcrumbs([
      { label: "Settings", href: "/company/settings" },
      { label: "Instance settings", href: "/company/settings/instance/general" },
      { label: "Model routing" },
    ]);
  }, [setBreadcrumbs]);

  const generalQuery = useQuery({
    queryKey: queryKeys.instance.generalSettings,
    queryFn: () => instanceSettingsApi.getGeneral(),
  });

  useEffect(() => {
    if (generalQuery.data?.modelRouting) {
      setDraft(normalizeSettings(generalQuery.data.modelRouting));
    }
  }, [generalQuery.data?.modelRouting]);

  const updateGeneralMutation = useMutation({
    mutationFn: () => instanceSettingsApi.updateGeneral({ modelRouting: draft }),
    onSuccess: async () => {
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: queryKeys.instance.generalSettings });
    },
  });

  const warnings = useMemo(() => paidOpenRouterWarnings(draft), [draft]);

  function updateTier(tier: TierKey, patch: Partial<InstanceModelRoutingTierSettings>) {
    setSaved(false);
    setDraft((current) => ({
      ...current,
      [tier]: {
        ...current[tier],
        ...patch,
        fastMode: false,
      },
    }));
  }

  if (generalQuery.isLoading) {
    return <div className="text-sm text-muted-foreground">Loading model routing settings...</div>;
  }

  if (generalQuery.error) {
    return (
      <div className="text-sm text-destructive">
        {generalQuery.error instanceof Error
          ? generalQuery.error.message
          : "Failed to load model routing settings."}
      </div>
    );
  }

  return (
    <div className="max-w-4xl space-y-6">
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <Route className="h-5 w-5 text-muted-foreground" />
          <h1 className="text-lg font-semibold">Model routing</h1>
        </div>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Choose which model Paperclip proposes for light, important, and difficult issue runs.
          The approval card still asks the board before applying a route when approval is enabled.
        </p>
      </div>

      <section className="rounded-xl border border-border bg-card p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1.5">
            <h2 className="text-sm font-semibold">Require model approval</h2>
            <p className="max-w-2xl text-sm text-muted-foreground">
              Ask the board before any issue-scoped run uses one of these routes. The safer Docker
              profile also enables this with an environment variable.
            </p>
          </div>
          <ToggleSwitch
            checked={draft.approvalRequired}
            onCheckedChange={(approvalRequired) => {
              setSaved(false);
              setDraft((current) => ({ ...current, approvalRequired }));
            }}
            aria-label="Require model routing approval"
          />
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1.5">
            <h2 className="text-sm font-semibold">Allow paid OpenRouter models</h2>
            <p className="max-w-2xl text-sm text-muted-foreground">
              Keep this off if you only want OpenRouter models ending in <code>:free</code>.
              Codex subscription routes are separate from OpenRouter API billing.
            </p>
          </div>
          <ToggleSwitch
            checked={draft.allowPaidOpenRouterModels}
            onCheckedChange={(allowPaidOpenRouterModels) => {
              setSaved(false);
              setDraft((current) => ({ ...current, allowPaidOpenRouterModels }));
            }}
            aria-label="Allow paid OpenRouter models"
          />
        </div>
      </section>

      {(["light", "important", "difficult"] as TierKey[]).map((tier) => (
        <section key={tier} className="rounded-xl border border-border bg-card p-5">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <h2 className="text-sm font-semibold">{TIER_LABELS[tier]}</h2>
              <p className="max-w-2xl text-sm text-muted-foreground">{TIER_HINTS[tier]}</p>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <label className="space-y-1.5">
                <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Adapter</span>
                <select
                  value={draft[tier].adapterType}
                  onChange={(event) => updateTier(tier, { adapterType: event.target.value as "opencode_local" | "codex_local" })}
                  className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm outline-none"
                >
                  <option value="opencode_local">opencode_local</option>
                  <option value="codex_local">codex_local</option>
                </select>
              </label>

              <label className="space-y-1.5">
                <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Primary model</span>
                <input
                  value={draft[tier].model}
                  onChange={(event) => updateTier(tier, { model: event.target.value })}
                  className="w-full rounded-md border border-border bg-background px-2.5 py-2 font-mono text-sm outline-none"
                />
              </label>
            </div>

            <label className="space-y-1.5 block">
              <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Fallback models</span>
              <textarea
                value={fallbackText(draft[tier])}
                onChange={(event) => updateTier(tier, { fallbackModels: parseFallbackModels(event.target.value) })}
                rows={tier === "light" ? 2 : 1}
                placeholder="One model per line"
                className="w-full rounded-md border border-border bg-background px-2.5 py-2 font-mono text-sm outline-none"
              />
            </label>

            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-lg border border-border bg-background px-3 py-2 text-sm">
                <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Reasoning</div>
                <div className="mt-1 font-medium">{draft[tier].reasoningEffort ?? "Provider default"}</div>
              </div>
              <div className="rounded-lg border border-border bg-background px-3 py-2 text-sm">
                <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Fast mode</div>
                <div className="mt-1 font-medium">Disabled</div>
              </div>
            </div>
          </div>
        </section>
      ))}

      {warnings.length > 0 ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {warnings.join(" ")} Enable paid OpenRouter models or choose <code>:free</code> models.
        </div>
      ) : null}

      {updateGeneralMutation.error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {updateGeneralMutation.error instanceof Error
            ? updateGeneralMutation.error.message
            : "Failed to save model routing settings."}
        </div>
      ) : null}

      <div className="flex items-center gap-3">
        <Button
          size="sm"
          disabled={updateGeneralMutation.isPending || warnings.length > 0}
          onClick={() => updateGeneralMutation.mutate()}
        >
          {updateGeneralMutation.isPending ? "Saving..." : "Save model routing"}
        </Button>
        {saved ? <span className="text-xs text-muted-foreground">Saved</span> : null}
      </div>
    </div>
  );
}
