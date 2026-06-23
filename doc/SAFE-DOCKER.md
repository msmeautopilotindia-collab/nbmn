# Safer Local Docker Profile

This profile keeps Paperclip and locally launched agent processes inside Docker
Desktop's Linux environment. It is intended for a personal Windows workstation
where Kubernetes or a separately managed VM is not practical.

## Start

The helper creates the ignored `docker/.env` file when it is missing, generates
stable random `POSTGRES_PASSWORD` and `BETTER_AUTH_SECRET` values, and prompts
each installer for their own `OPENROUTER_API_KEY`. The key is written only to a
separate `OPENROUTER_API_KEY=` line in `docker/.env`.

```powershell
powershell -ExecutionPolicy Bypass -File docker/safe-paperclip.ps1 setup
powershell -ExecutionPolicy Bypass -File docker/safe-paperclip.ps1 start
```

The first start builds `paperclip-safe:local` with plain progress. Later starts
reuse that image. Run the `build` action explicitly after changing application
source.

After the server starts, the helper checks Codex login status inside the safe
container and can launch `codex login --device-auth` for the installer's own
ChatGPT/Codex subscription. Run it again later with:

```powershell
powershell -ExecutionPolicy Bypass -File docker/safe-paperclip.ps1 login-codex
```

Open `http://localhost:3100`.

Useful commands:

```powershell
powershell -ExecutionPolicy Bypass -File docker/safe-paperclip.ps1 status
powershell -ExecutionPolicy Bypass -File docker/safe-paperclip.ps1 logs
powershell -ExecutionPolicy Bypass -File docker/safe-paperclip.ps1 build
powershell -ExecutionPolicy Bypass -File docker/safe-paperclip.ps1 login-codex
powershell -ExecutionPolicy Bypass -File docker/safe-paperclip.ps1 stop
```

## Current status

This profile is implemented by:

- `docker/safe-paperclip.ps1`
- `docker/docker-compose.safe.yml`
- `docker/.env.example`

The helper validates and reuses `docker/.env`, builds `paperclip-safe:local`
when needed, starts the safe Compose stack, and checks Codex login inside the
container. Compose config has been validated for the normal, quickstart, and
safe profiles with throwaway local secrets.

Local verification also covers the model-routing and host-access code paths.
The heartbeat integration test uses embedded PostgreSQL. On some Windows hosts
that helper can hit `EPERM` while deleting temporary probe directories; when
that happens, the integration test skips cleanly instead of failing the suite.
Typecheck still validates the test code, and the test should run where embedded
PostgreSQL test support is available.

## Boundary

The profile:

- exposes the UI on loopback only;
- does not publish PostgreSQL;
- mounts no Windows folders, home directories, SSH state, or Docker socket;
- runs Paperclip and agent subprocesses as the unprivileged `node` user;
- drops Linux capabilities and blocks privilege escalation;
- uses a read-only container filesystem with named volumes for persistent state;
- disables Paperclip usage telemetry inside the container.

## Model-routing approval

The safer profile enables `PAPERCLIP_MODEL_ROUTING_APPROVAL_REQUIRED=1`.
Before an issue-scoped run invokes an AI model, Paperclip classifies the task
and creates a board question explaining the proposed route:

- light: an `opencode_local` agent configured with
  `openrouter/openai/gpt-oss-120b:free`, falling back to
  `openrouter/openai/gpt-oss-20b:free` when no active 120B agent is available;
- important: a `codex_local` agent configured with `gpt-5.5`, `high`
  reasoning, and Fast mode disabled;
- difficult architecture, security, deep-debugging, or migration work: the
  same Codex model with `xhigh` reasoning and Fast mode disabled.

The board can approve once, reject, or choose YOLO for the issue. YOLO only
auto-approves later model-route changes for that issue. It never bypasses
sandbox, host-access, secret, budget, or spending approvals.

Routing fails closed when the company does not have an active agent matching
the required adapter and model, when the OpenRouter key is missing, or when a
paid OpenRouter model is configured while paid OpenRouter models are disabled.
Configure at least one OpenRouter GPT-OSS agent and one Codex GPT-5.5 agent
before enabling autonomous task execution. Operators can edit the routing table
in **Company Settings -> Instance settings -> Model routing**.

Agent repositories and outputs must live under `/paperclip` so they persist in
the `safe-paperclip-data` volume. Results remain visible through Paperclip's
issues, comments, documents, work products, attachments, and run logs.

This protects the Windows host better than running agents directly. It is not a
per-agent sandbox: agent code shares the Paperclip server container and can see
data available to that container. Do not place unrelated personal secrets in
the container. Use the Kubernetes sandbox provider when hostile workloads need
separation from the control plane itself.

## Host-access requests

Agents must use the `paperclipRequestHostAccess` MCP tool before asking for a
new host folder, credential, network destination, port, device, or privileged
capability. The resulting board card includes scope, duration, risk, and a safer
alternative. Approval records the decision and wakes the assignee; it does not
mount paths or expose the Docker socket automatically. The operator applies an
approved, narrowly scoped configuration change separately.
