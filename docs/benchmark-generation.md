# Interviewer → Inventor handoff

The creation conversation remains active while the Interviewer collects answers.
Factory validates a final `BenchmarkBrief` version `1.0`, then submits it using the
conversation UUID. PostgreSQL stores the job and changes the conversation to
`generating` in one transaction. Receiving the brief summary in the chat does not
complete the conversation. Only a successful Inventor result does that.

Apply migrations with `npm run prisma:migrate:deploy` and regenerate Prisma before
starting the updated backend. Both new migrations are required:

- `20260921150000_restore_conversation_generation` adds the conversation status and optional task count to the existing job table.
- `20260922010000_persist_interview_state` adds `messages.interview_state` so previously collected requirements survive reconnect.

## Factory / worker endpoints

All paths use the `/api` prefix and require
`Authorization: Bearer <THIRD_PARTY_API_KEY>`. Browser cookies do not authorize these
service endpoints. The same shared token protects the Factory WebSocket connection.

| Method and path | Purpose |
| --- | --- |
| `POST /internal/v1/benchmark-jobs` | Submit `{interview_session_id, schema_version, brief, num_tasks?}`. Returns `{status:"accepted", creator_job_id}`. |
| `GET /internal/v1/benchmark-jobs/session/:sessionId` | Recover `{job:{creator_job_id,status,num_tasks}\|null}` after reconnect. |
| `POST /internal/v1/benchmark-jobs/claim` | Claim the next job; returns `{job:null}` when idle. |
| `POST /internal/v1/benchmark-jobs/:id/heartbeat` | Renew the lease and persist `{lease_token, progress, progress_version}`. |
| `POST /internal/v1/benchmark-jobs/:id/complete` | Save `{lease_token,result}`; evolved examples on success, structured error on failure. |
| `POST /internal/v1/benchmark-jobs/:id/fail` | Save `{lease_token,error}` as a failed result. |
| `GET /internal/v1/benchmark-jobs/:id` | Inspect the durable worker state. |

Submission is idempotent for the same conversation, brief and task count. A changed
brief/count conflicts with the existing job. `num_tasks`, when present, is an integer
from 1 to 100 and travels with the claimed job. Factory owns full brief validation;
the backend additionally rejects unsupported versions and the former text-summary
shape. Jobs use 120-second leases, at most three claims per run, and monotonic
progress versions. Stale workers receive HTTP 409. Duplicate completion with the same
lease and result is safe.

## Browser endpoints

The usual login cookie authorizes `GET /conversations/:id/generation`. Only the
conversation owner can read it. The response is:

```json
{
  "jobId": null,
  "status": "none",
  "progress": {"phase": null, "completedGenerations": 0, "totalGenerations": null},
  "examples": [],
  "error": null
}
```

Other statuses are `queued`, `running`, `succeeded`, and `failed`. Success returns
every generated example. Execution configuration, brief and lease credentials are
excluded; failures expose an error code. `POST /conversations/:id/generation/retry`
requires the owner cookie and normal CSRF origin checks. It accepts failed jobs
only and assigns a new UUID, preventing reuse of cached failed worker results.

Questions carry `questionKey` and optional collected `interviewState` (string values).
The latter is persisted separately in `messages.interview_state`, added by migration
`20260922010000_persist_interview_state`, so reconnect restores requirements already
collected from earlier turns without having to re-extract them. Both fields survive
in the Factory history. The handoff message has `status:"generating"`, `generationJobId`,
and `isFinal:false`. A browser reconnect replaces its existing response subscription
instead of appending another persisting listener or resetting the interview.

## Local integration harness

`scripts/generation-live-backend.ts` starts the real Nest generation module against
durable local PGlite PostgreSQL, bound only to `127.0.0.1`. The harness replaces
Prisma's connection transport with a PGlite adapter; it executes the production job
SQL, controllers and authorization guards. `@electric-sql/pglite` is already declared
in `devDependencies` and pinned by `package-lock.json`, so `npm ci` installs it.
The harness uses the literal
service token `local-test-token` and a generated test login cookie, never production
credentials. Connection information and seeded conversation IDs are written under
`.tmp/generation-live/connection.json`. Real Factory and Inventor processes can use
this endpoint when Docker/PostgreSQL is unavailable locally.

```powershell
$env:TS_NODE_TRANSPILE_ONLY = '1'
node -r ts-node/register -r tsconfig-paths/register -r ./scripts/register.js scripts/generation-live-backend.ts
```
