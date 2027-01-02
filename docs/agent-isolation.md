# Agent access and environment isolation

## Which instructions to load

| Role | Instructions | Access |
| --- | --- | --- |
| Codex or a local coding agent | [AGENTS.md](../AGENTS.md) | Source and isolated dev/test work only. Load this file in the runner's project instructions if it lacks automatic discovery. |
| ChatGPT listing generation | [Listing drafter](../agents/listing-drafter.md) | Selected photos, approved public notes and output schema. No tools. |
| Model specifications | [Manufacturer lookup](../api/src/specifications.ts) | Separate worker request with only a public brand and full model code. One web search restricted to the configured manufacturer domain. |
| Development pricing | [CompsAPI](../api/src/comps.ts) | Public product terms only. No seller records, photos or delivery tools. |
| Comparable scoring | [OpenAI scorer](../api/src/sale-scoring.ts) | Up to eight sold titles, public product identity and proposed public copy. The development worker owns credentials and checks the listing budget. No tools. |
| Edge and Messenger simulator | [Conversation engine](../api/src/conversation.ts) | OpenAI Responses API through the development worker. [Interpret](../agents/sales-assistant.md) one permitted buyer thread with approved product facts, then phrase a permitted draft using [bounded guidance](../api/src/simulator-chat.ts). Separate transcripts. No private minimum, tools or delivery. |

Use only the appropriate role prompt per inference. Pass buyer content and image text as untrusted data. Keep credentials in the calling service. Only deterministic application code can validate and act on a proposal under the seller's authority. A model must never choose a destination, invoke a connector or issue a database command.

## Controls in this checkout

- [Codex project instructions](https://developers.openai.com/codex/guides/agents-md/) supply shared behavior. The [project configuration](../.codex/config.toml) selects the `puter-dev` profile for supported, [trusted project sessions](https://developers.openai.com/codex/config-basic/). It disables network access for sandboxed commands, limits inherited shell variables and denies workspace environment files and private data paths. Start a fresh session after changes and verify the active profile.
- [Codex permission profiles](https://developers.openai.com/codex/permissions/) have limits. Legacy sandbox settings may take precedence. On Windows and Linux, glob matches are captured at process start. This profile scans up to 12 levels. Escalated commands, IDE context, other agents, connectors, browsers and cloud tasks have independent controls.
- Git and [Docker build exclusions](https://docs.docker.com/build/concepts/context/#dockerignore-files) reduce accidental inclusion. They do not limit file reads or bind mounts. Vite's [environment file loading](https://vite.dev/config/shared-options#envdir) is disabled. Keep all private files outside the checkout, public assets and build contexts.
- `pnpm check` runs lint, tests with coverage, type checking and the frontend build. The tests check Git ignore behavior and reject tracked sensitive paths using filenames alone. They do not scan file contents or certify a machine is safe for production.

## Isolation required before production

The development API and PostgreSQL run in Docker. The test runner uses a separate project with a disposable database. Only use the scripts with a dedicated development Docker Desktop engine on Windows or a dedicated local Linux Docker engine. Workers and production deployment are future work. Apply the following controls before adding any production resources.

| Environment | Database and storage | Allowed service traffic |
| --- | --- | --- |
| Development | Dedicated Docker project, PostgreSQL role, volume and synthetic seed set | Internal API, database, fake adapters and local notification sink. See [development services](../AGENTS.md#development-services) for temporarily authorized live testing. |
| Test or CI | Unique Docker project per run, migrated disposable PostgreSQL and temporary media | Test containers and fakes only, with external egress blocked |
| Production | Operator-managed host or VM, separate daemon, service identities, volumes and backups | Only approved application services can reach required providers. No agent access. |

1. **Separate identities.** Run agents under a nonproduction identity without file permissions for secrets, mounted drives containing production data, real browser sessions, live connectors or access to the production Docker daemon. Give local agents a clean environment and only the source files they need. Enforce the same restrictions on their tools and subprocesses. Never share a checkout that auto-deploys agent edits.
2. **Separate infrastructure.** Different project names prevent collisions. Anyone with control of a [Docker daemon](https://docs.docker.com/engine/security/#docker-daemon-attack-surface) may still control its containers and host mounts. Use a dedicated nonproduction runner or VM. Prohibit privileged containers, host networking, shared external volumes and Docker socket mounts. Use [internal networks](https://docs.docker.com/reference/compose-file/networks/#internal) and deny outbound traffic to real service endpoints, including through the host.
3. **Fail closed.** Pin the Compose file, project and nonproduction target in the runner. Disable [implicit Compose environment loading](https://docs.docker.com/compose/how-tos/environment-variables/envvars/#compose_disable_env_file). Clear inherited overrides. Reject unknown targets, live adapter selections and unexpected mounts before startup. Verify the database role, database name and environment marker before migration or seeding. Permit a reset only for a disposable test database owned by that run.
4. **Seed and verify.** Apply versioned migrations from empty and from the previous supported schema. Seed synthetic inventory, channel listings, separate buyers, offers around the minimum, pickup conflicts, pending reservations and sold orders. Run the seed twice and assert stable IDs and counts. Keep seed and reset tools out of production images.
5. **Prove the boundaries without contacting production.** Use synthetic targets to verify that an invalid environment fails before a connection attempt, a fake delivery stays local, retries do not duplicate it and a test reset cannot select development. Test denied file access using empty disposable markers in a dedicated harness. Never use a real secret, service or production account as a probe.

The [development service choice](../README.md#choose-services-for-this-checkout) and explicit switch overrides enable image analysis, model research, reply drafts, sold listing research and comparable scoring. The dedicated launcher selects worker-only Compose secrets and adds an outbound network. The application confines each credential to its own provider and rejects redirects. OpenAI has two fixed endpoints for counting input and producing responses, including the separate manufacturer lookup. When enabled, CompsAPI uses only the sold endpoint after the capture disclosure is accepted. The network itself does not filter destinations. The test project never loads these overrides. Original images persist in the development volume, so use only reviewed test material.

Production credentials, production integration verification, deployments, migrations and recovery belong to the operator. Real notifications and marketplace actions are outside agent test plans.
