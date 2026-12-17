# Changelog

## [1.5.1] - 2026-12-17

### Fixed
- **An error's `requestId` is now filled.** Every answer of the vector API and of the agent API carries its request id
  in the `X-Request-Id` response header, and the error body repeats it. The SDK read a `requestId` key from the body
  that no answer has, so `requestId` was `undefined` on every error, and most error classes could not have carried
  one. It is now the answer's `X-Request-Id`, on every error of the vector client, the memory client and the agent
  helper (`spawn`, `result`, `wait`, `cancel`, `send`, `receive`, `messages`, `agentUrl`, `agentUrls` and `payload`).
  Quote it when you contact support. A request that got no answer (no connection, a timeout) has no id, and
  `requestId` stays `undefined`. The agent error classes accept an optional `requestId`. `requestId` on
  `AetherfyVectorsError` is no longer `readonly`, like `code`, and the `ErrorResponse` type no longer lists a
  `requestId` field, which no body ever had.

## [1.5.0] - 2026-11-23

Ships after 1.5.0, with messaging between running agents.

### Added
- **Messages between running runs.** `send(runId, body)` puts a message in another run's mailbox, and `receive()`
  hands over this run's next message (`kind` `'message'`), or the end of a run it started (`kind` `'ended'`, once per
  child, unless `wait` or `result` already saw it). `receive({ timeoutSeconds })` bounds the wait, and `0` only
  checks; `receive({ fromRun })` waits for one run's messages. A task run that waits past a short grace is suspended
  and is not billed until a message wakes it. A message is acknowledged when the run asks for the next one, so a run
  that starts again on a new machine (`restarted()`) is handed again what it had not finished with, and `messages()`
  reads the mailbox's whole history. `parent()` is the run that started this one. The service-run handle gains
  `send`, `receive`, `messages` and `parent`.
- A waiting `receive()` names the machine it runs on (`AETHERFY_INSTANCE_ID`, set by the platform), so a service
  release's wait is released on the machine that holds its handler.
- The mailbox the helpers read is the one `AETHERFY_DEPLOYMENT_ID` names, set by the platform on every machine: the
  current run on a task agent, the release on a service. So a service's own code reads its release's mailbox (naming
  `fromRun`), what the runs its release spawned send to `parent()`.
- New types `Message`, `Ended` and `Sent`, and the refusals `MessageError`, `MessageTooLarge`, `MessageRateLimited`
  (`retryAfter`), `MailboxFull`, `MessageStorageFull`, `RecipientEnded` and `SenderEnded`.

### Fixed
- **A spawn whose answer was lost no longer starts a second run.** Every `spawn()` now carries an id of its own
  (`request_id`), and the control plane answers a repeat of the same id with the run it already made, so the helper
  repeats a spawn whose answer did not arrive (a timeout or a dropped connection after the request was sent) without
  starting the child twice. Until the control plane that stores the id is deployed, the id is ignored.
- **The helper repeats a request only when that cannot do the work twice.** A request that never left (the name did
  not resolve, the connection was refused) is retried once, as before. One that may have arrived is retried once only
  for a call whose repeat gives the same result: a read, a cancel (a second cancel of the same run changes nothing), and
  a spawn that carries its id. `callAgent` already raised "may or may not have run" on such a failure and still does.
- **A request the control plane answers `503` with a `Retry-After` is repeated once, after it, when that cannot do
  the work twice.** `RESOURCE_BUSY` means nothing ran, so any request is repeated. `REQUEST_TIMED_OUT` and
  `SERVICE_UNAVAILABLE` can come partway through a request, so only a call whose repeat gives the same result is.
  A `Retry-After` longer than the request's own timeout is left to the caller, with the 503. A peer lookup with a
  last known address serves it at once instead; with none known, it repeats a `RESOURCE_BUSY` once before
  failing.

This release contains changes marked BREAKING below.

### Changed

- **A `503` with `RESOURCE_BUSY` is retried for every operation, a create or a
  delete included.** The vector API answers it only when its database had no
  connection for a request that had changed nothing yet, so nothing ran. The
  same wait after something ran is a `503` with `REQUEST_TIMED_OUT`, which is
  retried only for an operation whose repeat gives the same result, like any
  other `5xx`. Both wait for the `Retry-After` the answer carries.
- **A run over the account's in-flight limit waits in a line instead of being
  refused.** `spawn` now answers such a run with `status` `'waiting'`, and the
  run waits in the account's line (state `waiting`: no machine, nothing billed)
  until a slot frees. `wait` keeps holding through the time in the line and
  returns when the run ends. A run that goes straight to a machine is `'queued'`
  as before. The README no longer says Aetherfy never queues a run.
- **A run ends `completed`, `failed` or `cancelled`.** A run is `waiting` while
  it waits in the line and `active` while it executes. `Run.state` is still the
  platform's own string, so no union was added, and the README samples branch on
  all three endings instead of only `'completed'`.
- **BREAKING (types): `Spawn.job_id` is `string | null`, and `Spawn` has two new
  required fields, `position` and `raw`.** A run that waits in the line has no
  job yet, so `job_id` is `null`, not the string `'null'`. Code that builds a
  `Spawn` by hand, or assigns `job_id` to a `string`, needs updating.
- `RunAccessDenied` carries the code that arrived in `code`:
  `DEPLOYMENT_ACCESS_DENIED` as before, or `AUTH_AGENT_KEY_OUT_OF_SCOPE` from
  `cancel`. Its constructor takes the code as an optional third argument. A READ
  that the agent's key may not make is still a plain `RunReadError` with that
  code, as before.

### Added

- **`Run.failure_code`: why a failed run failed, as the platform's code.** It is
  beside `error_message` (the sentence) on every run `wait`, `result`, `cancel`
  and `serviceRun` return, and is the value to switch on: for example
  `RUN_EXITED_NONZERO`, `RUN_OUT_OF_MEMORY`, `RUN_TIME_LIMIT_EXCEEDED`, or
  `PLATFORM_FAILURE` when the failure was the platform's, not the code's.
  `null` for a run that did not fail. `wait` and `result` still return a failed
  run rather than throw.
- **`Run.retry`: the platform retrying a run, and when.** While the platform
  retries a run's attempt that met a temporary unavailability, every run `wait`,
  `result`, `cancel` and `serviceRun` return carries a `RunRetry` (new, and
  exported as a type from `aetherfy-vectors/agent`): `code`
  (`PLATFORM_TEMPORARILY_UNAVAILABLE`), `attempt` (the number of the attempt that
  will be made next), `max_attempts`, and `next_attempt_at`, a `Date`. `null`
  when nothing is being retried. A `retry` that does not have that shape reads as
  `null`, and `Run.raw` keeps what was sent.

### Changed (breaking)

- **BREAKING: `TooManyRunsInFlight` is `RunLineFull`.** The in-flight limit no
  longer refuses a run, so `429 AGENT_RUN_CONCURRENCY_LIMIT_EXCEEDED` is gone,
  and so are the class and its code constant: there is no alias, and
  `instanceof TooManyRunsInFlight` becomes `instanceof RunLineFull`.
  `RunLineFull` is thrown on `429 AGENT_RUN_LINE_FULL`, and only when the
  account's line itself is full. It is a `SpawnError`, as before, and carries
  `waitingCount`, `maxWaitingRuns`, `inFlightCount`, `maxInFlightRuns`, `limit`
  (each `null` when the envelope omits it) and `retryAfter`. The control plane
  sends no `Retry-After` with it, so `retryAfter` is undefined unless a header is
  there, and nothing is retried for you.

### Added

- **`cancel(runId)` stops a run**, waiting or executing, and returns a
  `Cancellation` (`run`, `outcome`, `message`, `cancelled_count`). `outcome` is
  `'cancelled'` (cancelled now), `'stopping'` (executing, being stopped; it ends
  `cancelled`) or `'already_finished'` (not an error). `cancelled_count` includes
  the runs started below it. It posts to `/deployments/{runId}/cancel` with the
  agent's key. A release id is `NotARun` (`409 DEPLOYMENT_NOT_A_RUN`); no run is
  `RunNotFound`; another account's run or a run outside what the agent's key may
  cancel (the runs below its own run) is `RunAccessDenied`; anything else is
  `RunCancelError` carrying `code`.
- **`serviceRun(headers)` is the handle for a service's run handler.** Inside
  `POST /aetherfy/run`, `serviceRun(req.headers)` reads `X-Aetherfy-Run` and
  `X-Aetherfy-Run-Key` (case-insensitively, from Node's `req.headers`, a fetch
  `Headers` or a plain object) and returns a `ServiceRun` with `run_id`, `spawn`,
  `result`, `wait` and `cancel`: the same signatures, endpoints and errors as the
  module-level functions, authenticating with the run's own key, so what the
  handler starts belongs to the run. The handle holds the key in a closure and
  shows it nowhere. Headers without the id and key throw `NotAServiceRun`. The
  handle is explicit because an implicit context would be lost wherever work
  leaves the handler's async chain and fall back to the release's key without an
  error. The module-level functions are unchanged and keep reading
  `AETHERFY_API_KEY`.
- `Spawn.position` (the place in the line, 1 being next; `null` unless the run
  is waiting) and `Spawn.raw` (the whole response body).
- New exports from `aetherfy-vectors/agent`: `cancel`, `serviceRun`, `RunLineFull`,
  `RunCancelError`, `NotARun`, `NotAServiceRun`, and the types `Cancellation`,
  `ServiceRun` and `HeaderSource`.

## [1.4.0] - 2026-11-15

### Added

- **Agents find each other at call time.** `agentUrl(name, { fresh })` returns a
  peer's current public URL, `agentUrls({ fresh })` returns `{ name: url }` for
  every addressable peer of the agent's workspace, and
  `callAgent(name, path, { method, json, headers, timeout })` makes the request
  and returns a `PeerResponse` (`status`, `headers`, `text`, `json()`), all from
  `aetherfy-vectors/agent`. Both lookups are remembered in the process for
  `PEER_CACHE_SECONDS` (30); `fresh: true` skips that. `callAgent` looks the
  peer up again once, and only when the address it used is gone (the name does
  not resolve, the connection is refused, or the edge's `404` `AGENT_NOT_FOUND` /
  `AGENT_NOT_REACHABLE`); every other status is returned as it came, and a reset
  or a timeout throws `AgentTransportError` without a repeat, because the peer
  may have acted.
  When the control plane cannot answer a lookup (429, 5xx, no connection), the
  last address known for that peer is returned and the control plane is not asked
  again before its `Retry-After`, kept between `PEER_RETRY_FLOOR_SECONDS` (5) and
  `PEER_RETRY_CAP_SECONDS` (60); with no known address the failure is raised. A
  404 or 409 answer drops the known address, and `fresh` is never answered from
  memory.
  The Aetherfy key is sent to the lookup and never to the peer. A peer the workspace does not have is `PeerNotFound`
  (`404 AGENT_NOT_FOUND`), one nothing listens on is `PeerHasNoUrl`
  (`409 PEER_HAS_NO_URL`), anything else is `PeerLookupError` carrying `code`.
  Reads `AETHERFY_PEERS_URL`, a template like `AETHERFY_SPAWN_URL`.

## [1.3.0] - 2026-10-23

This release contains changes marked BREAKING below. They ship in a minor
version, not 2.0.0, because the package has no users yet; the labels stay
because they are true.

### Changed (breaking)

- **BREAKING: a plan limit is `403 PLAN_LIMIT_EXCEEDED`, and it is the
  `QuotaExceededError`.** The body is `{ code, message, upgrade_url, limit,
  allowed, current }`: `limit` names the limit (`max_collections`), `allowed` is
  the plan's number (`false` for a feature the plan lacks, `null` for no cap),
  `current` the usage now (absent for a yes/no feature) and `upgrade_url` where
  to raise the cap. `QuotaExceededError` carries `limit`, `allowed`, `current`
  and `upgradeUrl`. There is no separate `quotaType`: `limit` is the one name of
  what ran out, and the storage quota (`429 STORAGE_LIMIT_EXCEEDED`) is told
  apart by its `code`, with `limit` undefined.
  `MemoryClient.createNamespace` throws it when the collection it creates hits
  the limit. **The constructor and `limit` changed**: `limit` is the limit's
  name (a string), no longer the plan's number (read `allowed`), and the
  constructor takes the numbers as an object:
  `new QuotaExceededError(message, { current, limit, allowed, upgradeUrl })`.
- **BREAKING: the `400 COLLECTION_LIMIT_EXCEEDED` mapping is removed.** The
  server no longer sends that code; a 400 with it is a `ValidationError` like
  any other 400.
- **BREAKING: a 403 is no longer an `AuthenticationError`.** `AuthenticationError`
  is the 401 ("the key is wrong"). A 403 ("the key is fine, this is not
  allowed") is a new `PermissionDeniedError`, and every 403 code the SDK knows
  has its own subclass, mapped by code first and then by status:
  `AccessLevelInsufficientError` (`AGENT_ACCESS_LEVEL_INSUFFICIENT`: `workspace`,
  `level`, `requiredLevel`), `CollectionProtectedError` (`COLLECTION_PROTECTED`:
  `collectionName`), `AgentKeyOutOfScopeError` (`AUTH_AGENT_KEY_OUT_OF_SCOPE`:
  `agentId`, `requiredScope`) and `AgentWorkspaceForbiddenError`
  (`AGENT_KEY_WORKSPACE_FORBIDDEN`: `workspace`), which now extends
  `PermissionDeniedError`. An unknown 403 code is a plain `PermissionDeniedError`.
  Every error keeps the server's code in `code`, the status in `statusCode`, the
  request id and the whole body in `details`. `QuotaExceededError` stays outside
  this family: the key may do the thing, the account is at its cap. Code that
  caught `AuthenticationError` for a 403 catches `PermissionDeniedError`.
  `AgentWorkspaceForbiddenError`'s constructor takes the request id and the
  details after the message.
- **BREAKING: the SDK no longer checks a filter's clause names.** A key it does
  not translate is sent as written, and the API answers an unknown one with a
  400 that the SDK throws as `InvalidFilterError` or `InvalidRequestFieldError`,
  instead of throwing a plain `Error` before the request. That includes the wire
  spelling `must_not`, which is a valid key. The old local check refused
  `min_should`, which the API accepts; it and `Filter.minShould` now work. The
  API's message names the key's path and the nearest valid key.
- **BREAKING: a 400's `field` and `violations` are read from inside `error`**,
  where the API puts them; they were read one level up and were always
  undefined.

### Added

- `InvalidFilterError` (400 `INVALID_FILTER`: `field`, the key's JSON path;
  `key`; `suggestion`, the nearest valid key or undefined) and
  `InvalidRequestFieldError` (400 `INVALID_REQUEST_FIELD`: an unknown member of
  a request body, or one the endpoint does not support such as `update_filter`
  on an upsert; the same three fields). Both extend `ValidationError`. An
  upsert's 400 goes through the same mapping as every other call, so it arrives
  as one of these too.
- `Filter.minShould`.
- **`Retry-After` is honoured, on a 503 and on a 429.**
  `ServiceUnavailableError.retryAfter` and `RateLimitExceededError.retryAfter`
  carry the seconds the server asked for in the `Retry-After` header (a number
  or an HTTP date; undefined when absent or unreadable; no body field is
  read). A retried request waits exactly that long instead of its own
  backoff, and a 429 that carries one is waited for as well (it used to wait
  the jittered backoff and could come back before the server was ready). An ask
  longer than the retry cap (30 seconds, or the `maxDelay` the caller set) is
  not cut to the cap: nothing is retried and the error is thrown with its
  `retryAfter`, for the caller to decide. The call's own deadline still
  applies. An absent or unreadable header keeps the exponential backoff.

- **The agent helper reports a refusal's `Retry-After`.** `SpawnError`,
  `TooManyRunsInFlight` and `RunReadError` carry `retryAfter`, the seconds the
  control plane's `Retry-After` header asked to wait (undefined when absent or
  unreadable). The helper still never retries a spawn or a read itself (a spawn
  repeated after the control plane recorded it would be a second run); a caller
  that retries waits at least that long, since a repeat before it is refused again.

### Fixed

- `QuotaExceededError` for the storage quota (`429 STORAGE_LIMIT_EXCEEDED`)
  always had `current` and `limit` undefined: the numbers are under
  `error.details` as `current_bytes` and `limit_bytes`. They are now `current`
  and `allowed`.
- Comments and docstrings that said the API forwards a request body without
  checking it. It refuses an unknown member or filter key.

## [1.2.2] - 2026-10-16

### Fixed

- **An error rebuilt from a server's answer lost its code.** `deleteSchema()`
  caught the server's 404 and threw a fresh `SchemaNotFoundError` with `code`
  undefined (the server said `SCHEMA_NOT_DEFINED` or `COLLECTION_NOT_FOUND`), so
  code branching on `err.code` never matched. It, and every other place that
  throws a different error in place of a server error, now carries the server's
  `code`: the "schema has changed" `ValidationError` of an upsert whose 412
  retry failed (`SCHEMA_VERSION_MISMATCH`), the 400 `ValidationError` and the
  5xx "Server error occurred" error of an upsert (which also carries its status
  now), and the region-discovery error.
- A test reads `src/client.ts` and fails when a `catch` block throws an SDK
  error that does not carry the code, unless the case is listed with a reason
  (transport failures and the SDK's own checks have no server answer).

## [1.2.1] - 2026-10-15

This release contains changes marked BREAKING below: every collection now
lives in a workspace. They ship in a patch version, not 2.0.0, because the
package has no users yet (owner ruling, 2026-10-14); the labels stay because
they are true, and they are why code written against 1.2.0 needs the changes
described here.

### Changed (breaking)

- **BREAKING: every collection lives in a workspace; there is no workspaceless
  client, and `workspace` defaults to `'auto'`** (it defaulted to no
  workspace). `'auto'` addresses the agent's workspace by **id**, from
  `AETHERFY_WORKSPACE_ID`, at `/api/v1/workspace-ids/{id}/...`; a workspace
  name goes to `/api/v1/workspaces/{name}/...`. `workspace: null`, `''`, and
  `'auto'` outside an agent (`AETHERFY_WORKSPACE_ID` unset, which includes
  every browser) throw at construction, saying to pass a workspace name or run
  inside an Aetherfy agent; `workspace: undefined` means "not given" and takes
  the default. Before, `'auto'` read `AETHERFY_WORKSPACE` (the name), which is
  no longer read or injected; every request without a workspace now answers
  400 `WORKSPACE_REQUIRED`. Every account starts with a workspace named
  `default`.
- **BREAKING: `workspace` (the name, or undefined when built from the id) and
  the new `workspaceId`** are read-only on `AetherfyVectorsClient` and
  `MemoryClient`.
- **BREAKING: collection names are unique per workspace, not per account.**
  `invoices` in two workspaces are two collections.
- **BREAKING: schema calls use the collection's own routes**
  (`.../collections/{name}/schema[/analyze]`); the old `/api/v1/schema/...`
  mount answers 400 `WORKSPACE_REQUIRED`.
- **BREAKING: an unknown workspace throws `WorkspaceNotFoundError` instead of
  reading as empty.** `collectionExists()` and `deleteFieldIndex()` are false
  only for 404 `COLLECTION_NOT_FOUND`; `getSchema()` returns null, and
  `deleteSchema()` throws `SchemaNotFoundError`, only for
  `COLLECTION_NOT_FOUND` or `SCHEMA_NOT_DEFINED`; `mergeMetadata()` /
  `deleteMetadataKeys()` (client and memory) no longer turn it into
  `PointNotFoundError`; and the memory layer's `namespace()` throws
  `NamespaceNotFoundError` only for a missing collection. Each decided on the
  404 status alone, so a mistyped workspace read as "not there".
- **BREAKING: a 404 is typed from the server's own body.** The 404 mapping
  read a top-level camelCase `collectionName` / `pointId` (or matched Qdrant's
  message text), so the server's `{ error: { code: 'COLLECTION_NOT_FOUND',
  collection_name } }` arrived as the base `AetherfyVectorsError`. It is now a
  `CollectionNotFoundError`; `POINT_NOT_FOUND` a `PointNotFoundError`;
  `SCHEMA_NOT_DEFINED` a `SchemaNotFoundError`. The camelCase and message
  shapes are no longer read.
- **BREAKING: any 422 is a `ValidationError`** (it was the base class), e.g.
  `COLLECTION_SDK_MANAGED`.
- **BREAKING: `AgentWorkspaceForbiddenError.workspace` is null only for a
  workspace addressed by id** (`workspace: 'auto'`); there are no "collections
  in no workspace" any more.
- **BREAKING (`aetherfy-vectors/agent`): `Spawn.workspace` is a `string`**,
  the spawned agent's workspace name; it is never null.
- **The memory layer's threads collection is `__threads__` in each
  workspace**, as in 1.2.0 (`THREADS_COLLECTION`). The per-workspace
  `__threads__<workspace>` name, `THREADS_COLLECTION_PREFIX` and
  `threadsCollectionName()` that were briefly on the unreleased branch are
  gone and never shipped. Aetherfy refuses to move or rename a threads
  collection (`COLLECTION_SDK_MANAGED`); an agent that moves to another
  workspace leaves its conversations in the old one's `__threads__`.

- **BREAKING: when a request is retried follows one rule, the same as the
  Python SDK** (`src/retry-policy.ts`, and the README's table). A refusal
  before anything ran (503 `WORKSPACE_LOOKUP_UNAVAILABLE`,
  `COLLECTION_LOOKUP_UNAVAILABLE`, `PLACEMENT_UNAVAILABLE`; a connection
  never made: DNS, refused, or a connect that never completed, known from
  whether the socket ever connected (see below: axios reports a connect
  timeout as `ECONNABORTED`, like a read timeout); 429 with a Retry-After) is retried for every operation. An
  ambiguous failure (a timeout waiting for the answer, a reset after
  sending, any other 5xx) is retried only for reads and writes keyed by id;
  `createCollection`, `deleteCollection`, `delete`, `deleteSchema` and
  `deleteFieldIndex` throw it after one attempt. A 4xx is never retried.
  Up to 3 retries, waiting about 1, 2, then 4 s (jittered), as in Python;
  `createFieldIndex` stops retrying at its own deadline. Before, only
  `createCollection`, `upsert` and `search` retried, and (see Fixed) never
  on a 503.

- **BREAKING: `retryWithBackoff` needs the operation's class.** Its options
  take `retryClass` (`REPEATABLE` or `ONCE`, exported from the root,
  required) and decide which failures to retry through the same rule as the
  client; `retryCondition` is gone, and so is its default, which retried
  every error, 4xx included. New optional `deadline` / `now`.
- **BREAKING: `isRetryableError` is removed** (from the root and from
  `exceptions`), as Python removed `is_retryable_error`. Whether to retry
  depends on the operation's class and on `requestSent`; a yes/no on the
  error alone contradicts the rule. `retryWithBackoff` and the classes it
  takes (`REPEATABLE`, `ONCE`) are the public surface, with the same
  example in both READMEs.
- **A connect that never completed is now known to be one.** Under real
  Node, axios reports it with its own timeout code (`ECONNABORTED`), the
  same as a timeout waiting for the answer, so it read as ambiguous. The
  SDK's agents (now always used in Node; keep-alive only with connection
  pooling) watch each socket's `connect`, and a transport failure on a
  socket that never connected carries `requestSent: false`, and so does the
  typed `NetworkError` a client call throws (`retryWithBackoff` around it
  reads it too): retried for every operation. Proven against TEST-NET-1, a `.invalid` host and a
  refused local port (`tests/unit/retry-real-network.test.ts`).
- `createFieldIndex`: each attempt, retries included, gets only the time
  left before its deadline (it reused the first attempt's timeout).

- **BREAKING: a missing point on the payload routes is `PointNotFoundError`
  by code.** vectordb re-wraps Qdrant's own 404 (a point that does not
  exist) as `NOT_FOUND`; `setPayload`, `overwritePayload` and
  `deletePayload` throw it as `PointNotFoundError` (carrying the code), and
  so `mergeMetadata` / `deleteMetadataKeys` and the memory layer's do.
  Before, any 404 without a known type on the metadata calls was turned
  into `PointNotFoundError`; a 404 without a code is now the
  `NotFoundError` fallback like anywhere else.

### Added

- **`NotFoundError`** (exported from the package root): the parent of
  `CollectionNotFoundError`, `PointNotFoundError`, `SchemaNotFoundError` and
  `WorkspaceNotFoundError`, and what a 404 whose `code` the SDK does not know
  arrives as (it was the base `AetherfyVectorsError`), carrying the code.
  Every not-found error now has `statusCode` 404 (it was undefined).
- **`WorkspaceNotFoundError`** (exported from the package root): 404
  `WORKSPACE_NOT_FOUND`, with `.workspace` (the name sent) or `.workspaceId`
  (the id sent). Not retryable.
- **`AgentWorkspaceForbiddenError` (exported from the package root), with
  `.workspace`**: the vector API refuses an agent's injected key a workspace
  it was not granted (403 `AGENT_KEY_WORKSPACE_FORBIDDEN`; `workspace` names
  it, or is null when it was addressed by id). The error says how to grant
  access (the agent's page in the dashboard, or
  `afy access <agent> --add <workspace>`). Not retryable.
  `AGENT_ACCESS_UNAVAILABLE` (503) arrives as the existing retryable
  `ServiceUnavailableError`.
- The workspace-required codes, mapped on `code`: 400 `WORKSPACE_REQUIRED`
  (`ValidationError`); 409 `ADDRESSED_AN_ALIAS`, `COLLECTION_NAME_TAKEN`,
  `COLLECTION_NAME_IS_AN_ALIAS` (`ConflictError`); 403
  `AUTH_AGENT_KEY_OUT_OF_SCOPE` (`AuthenticationError`, e.g. `getUsageStats()`
  with an agent's key, an account-only route); and the retryable 503s
  `WORKSPACE_LOOKUP_UNAVAILABLE`, `COLLECTION_LOOKUP_UNAVAILABLE` and
  `PLACEMENT_UNAVAILABLE` (`ServiceUnavailableError`).

### Not in the SDK

- Renaming a collection, and moving one to another workspace: the dashboard
  or the CLI (`afy collections update`). The SDK exposes no collection
  update; code still using a collection's old name gets
  `CollectionNotFoundError`.

### Fixed

- **A 503 was never retried.** The HTTP layer throws a plain error carrying
  the status, and the retry check knew only the typed classes, so the three
  calls that retried (`createCollection`, `upsert`, `search`) gave up after
  one attempt. Retries now follow the rule below.
- `clearSchemaCache(name)` cleared nothing on a workspaced client: it removed
  the bare name, and the caches are keyed by the workspace-scoped one.

### Changed

- `PartialUpsertError`'s message no longer counts the points of a failed chunk
  as failed: it reports them as of unknown outcome. A chunk that timed out or
  lost its connection may have been written, and the server writes a large
  chunk in parts, so a refusal can come after part of it was written. The
  message now says so, and that retrying the upsert is safe because it
  replaces points by id. Only the message changed: the class, `.saved`,
  `.total` and `.failed` are as before.

### Documentation

- **BREAKING (platform): an agent's injected `AETHERFY_API_KEY` is no longer
  the account on the Aetherfy agents API.** The control plane now answers it
  403 `AUTH_AGENT_KEY_OUT_OF_SCOPE` on every route outside the routes listed at
  [docs.aetherfy.com/platform/api-keys](https://docs.aetherfy.com/platform/api-keys#agent-scoped-keys-issued-by-aetherfy),
  and on a listed route whose path names another agent or another agent's run.
  The `agent` helpers call only listed routes and are unaffected; code in an
  agent that used the key for anything else (deploying, listing agents,
  secrets, workspaces) now gets that 403. To give an agent account access on
  purpose, create a key yourself, store it as one of the agent's secrets under
  a name of your own (the `AETHERFY_` prefix is reserved), and send that key
  instead. On the Aetherfy vector API the injected key still acts for the whole
  account.

### Documented
- `result()` and `wait()` called with the agent's own `AETHERFY_API_KEY` on a
  run it may not read get that 403, which arrives as `RunReadError` with `code`
  `AUTH_AGENT_KEY_OUT_OF_SCOPE` — not `RunAccessDenied`, which stays
  `DEPLOYMENT_ACCESS_DENIED` (another account's run). The SDK's own behaviour
  is unchanged.

## [1.2.0] - 2026-10-04

This release contains BREAKING changes (marked below). They ship in a minor
version, not 2.0.0, because the package has no users yet (owner ruling,
2026-09-24); the labels stay because they are true.

### Fixed

- **Agent errors are now `instanceof AetherfyVectorsError` from the root.**
  `AgentError` and every error under it extend `AetherfyVectorsError` in the
  types, but the root and `aetherfy-vectors/agent` were built as two separate
  bundles, each with its own copy of the base class, so
  `err instanceof AetherfyVectorsError` was `false` for every agent error and a
  catch-all on the base class silently skipped them. Both entry points now
  share one copy.
- **The package can no longer yield duplicate classes when loaded as both
  CommonJS and ESM.** An application whose own code `import`s this package
  while a dependency `require`s it used to get two copies of every class (the
  "dual package hazard"), and `instanceof` failed across them. The ESM entry
  points are now thin wrappers over the CommonJS build, so `import` and
  `require` return the same objects. Nothing you import changes: same entry
  points, same names, same default export.
- **TypeScript on `node16` / `nodenext` resolves the default import.** In an
  ES module, `import AetherfyVectorsClient from 'aetherfy-vectors'` was typed
  as the whole module rather than the client class ("Cannot use namespace as a
  type", "This expression is not constructable"), although it ran correctly.
  The package now ships ES-module declarations for both entry points and names
  them in `exports`, so the types match what the import returns.
- **TypeScript with `moduleResolution: node10` (or `node`) finds
  `aetherfy-vectors/agent`.** That resolution predates `exports`, so the subpath
  had no declarations there at all ("Cannot find module
  'aetherfy-vectors/agent' or its corresponding type declarations"). It is now
  mapped with `typesVersions`; the root keeps resolving through `types`.

### Removed

- **`Thread` has no payload-schema methods.** `getSchema`, `setSchema`,
  `deleteSchema`, `analyzeSchema`, `refreshSchema` and `clearSchemaCache` moved
  from the shared `Scope` base to `Namespace`. A schema belongs to a
  collection, and a thread no longer has one to itself, so
  `thread.setSchema(...)` would have imposed a schema on every other thread in
  the workspace. Removed rather than left lying;
  `MemoryClient.clearSchemaCache()` is unchanged.
- **`ConflictError.conflictingResource` is gone**, with the constructor
  parameter that set it: the constructor is now
  `(message?, statusCode?, details?)`, and `toJSON()` no longer carries the
  key. The 409 factory filled it from a top-level `conflictingResource` key
  the API never sends, in any casing, so it was `undefined` on every
  `ConflictError` ever raised. The error's `code` and `message` still say what
  conflicted. Removed outright — there are no users to deprecate for.
- **`ApiResponse` and `PaginationInfo` are no longer exported** (the interfaces
  are gone). Both were exported from the package root and PRODUCED BY NOTHING:
  no method returns either, no type refers to either, and `PaginationInfo`'s
  `hasMore` promised a field nothing ever set. `scroll()` pages with
  `ScrollResult.nextPageOffset`. Removed outright — there are no users to
  deprecate for.

### Changed

- **BREAKING (wire): `DistanceMetric.EUCLIDEAN` is `'Euclid'`, not
  `'Euclidean'`.** `'Euclid'` is the API's own name: a collection created with
  it reads back `'Euclid'`, where `'Euclidean'` never round-tripped (it was
  stored and returned as `'Euclid'`, so comparing a collection's distance to
  the constant silently failed). The API now refuses `"Euclidean"` with 400
  `VALIDATION_ERROR` (field `vectors`), so a 1.x SDK cannot create a Euclidean
  collection against it. The constant's name is unchanged, and
  `createCollection` still accepts the strings `'euclidean'` and `'euclid'` in
  any case, sending `'Euclid'`.
- **BREAKING (wire): `search()` sends `POST /collections/{name}/points/query`**
  instead of Qdrant's retired `/points/search`, which the API now refuses with
  410 `ROUTE_RETIRED`. The call, its options and its return value are
  unchanged: the vector goes in the body as `query`, every other option keeps
  its wire name (`limit`, `offset`, `filter`, `with_payload`, `with_vector`,
  `score_threshold`, `params`), and the matches are read from `result.points`.
  An SDK older than this breaks on search against the current API.
- **`createFieldIndex` resolves only once the index is built**, re-sending the create while the server answers "acknowledged"; new `options.timeout` (ms) bounds the wait, 600000 by default and never unbounded (then `RequestTimeoutError`; a `timeout` that is not a finite number above 0 throws `ValidationError`); each create or `deleteFieldIndex` request gets a 45 s HTTP timeout, since the server may hold it 25 s plus a forward; an "acknowledged" the server did not hold is re-sent only after a 1 s to 10 s pause; `deleteFieldIndex`'s docs now say it resolves `true` for a field that was never indexed.
- **BREAKING: an options object with a key its type does not declare throws a
  `TypeError`.** TypeScript refuses an unknown key only in a fresh object
  literal at a typed call site; plain JavaScript, an options object built
  elsewhere or a spread got no check, and the SDK ignored the key.
  `new AetherfyVectorsClient({ apiKey, region: 'eu-central-1' })` (the Python
  SDK's pre-rename spelling) connected to the default endpoint with no error.
  It now throws
  `AetherfyVectorsClient constructor: unknown option(s): region. Accepted: apiKey, endpoint, timeout, enableConnectionPooling, workspace, apiRegion.`
  Rename `region` to `apiRegion`; there is deliberately no alias. This is the
  JavaScript side of the Python SDK's unknown-argument `TypeError`, and it
  applies to every public options object: the `AetherfyVectorsClient`
  constructor and `create()` (checked before region discovery),
  `setPayload`, `retrieve`, `search`, `scroll`, `scrollIter` and `count`; the
  `MemoryClient` constructor and `createNamespace`; `Namespace.add`,
  `addMany` (each item) and `setSchema`; `Thread.add`, `appendMany` (each
  item), `history` and `iterHistory`; `search`, `retrieve`, `count` and
  `iter` on both scopes; `retryWithBackoff`; `HttpClient`'s constructor and
  `request`; and `fanOut` in `aetherfy-vectors/agent`. What is
  checked is the key, not its value: `{ region: undefined }` throws too, as
  `region=None` does in Python. A declared key set to `undefined` still means
  "not set". `scrollIter`, `iter` and `iterHistory` now throw at the call, not
  at the first `next()`. Points, payloads, schemas, a collection's vector
  config and a spawn payload are data, not options, and are not key-checked.
  The accepted keys are derived from the TypeScript types, so they cannot
  drift from what the types document. `new MemoryClient({ client, ... })`
  also throws for any connection key (`apiKey`, `endpoint`, `timeout`,
  `workspace`, …) passed beside `client`, which is used as-is and used to
  ignore them silently.
- **BREAKING: a thread is a payload scope, not a collection.** Every thread in a
  workspace now lives in ONE collection (`__threads__`) with `thread_id` as a
  payload key, and every per-thread operation is a filtered operation over it.
  The old model gave each thread its own collection, so threads counted against
  `plans.max_collections` — a Free account (limit 3) got THREE CONVERSATIONS,
  EVER, and the fourth `createThread` threw `COLLECTION_LIMIT_EXCEEDED` and
  fired the "you hit your plan limit" email. Creating a thread now consumes no
  collection slot.

  - `createThread(threadId)` no longer accepts a `CreateScopeOptions` argument.
    One collection has one vector size and one distance metric; they come from
    `new MemoryClient({ threadVectorSize: 384, threadDistance: DistanceMetric.COSINE })`
    and are fixed when the threads collection is first created.
    `createNamespace` keeps its options — a namespace is still one collection.
  - `listThreads` is de-duplicated: creating a thread is a check-then-write,
    so two callers racing the exists-check can both write a marker. Nothing
    else notices, but the listing would have named the thread twice.
  - Creating a thread writes one MARKER point, which is what makes an EMPTY
    thread exist: `threadExists`, `listThreads` and `ThreadAlreadyExistsError`
    keep the behaviour they had. The marker is never a message — `history`,
    `iterHistory`, `search`, `count`, `iter` and a filtered `delete` all exclude
    it.
  - `Thread.clear()` is a delete-by-filter on that thread's rows, not a
    collection drop. It keeps its old meaning (the thread stops existing) and
    leaves every sibling thread intact. `Namespace.clear()` still drops its
    collection.
  - A `filter` you pass to a `Thread`'s `search` / `count` / `iter` / `delete`
    is COMBINED with the thread's own clause, never substituted for it, so it
    can narrow a thread's results but cannot reach another thread's messages.
  - `retrieve`, `delete` by id list, and the three metadata writers refuse ids
    belonging to another thread: a thread's point ids are unique within the
    shared collection, not within the thread. `delete` enforces this
    SERVER-side, addressing `{thread_id AND has_id}` in one request; the
    metadata writers read first, because a filter that matches nothing is a
    success and they are documented to throw `PointNotFoundError`.
    `retrieve` cannot be filtered at all — Qdrant's point-request takes ids
    only — so it filters what came back.
  - `delete([])` returns true without a request where it used to send one.
    For a thread that is a safety property: an id list becomes a `has_id`
    clause, and an empty one must never reach the engine.
  - `getThread(id)` reports the shared collection's config with `name` set to
    the thread id and `points_count` set to that thread's own message count.
  - `Thread`'s reserved metadata keys gain `thread_id` and `thread_marker`.
  - New `ThreadVectorSizeMismatchError` when the threads collection already
    exists at another dimension — it names the dimension that is there instead
    of surfacing later as a bare dimension error on the first write.
  - `THREADS_COLLECTION`, `THREAD_ID_KEY` and `THREAD_MARKER_KEY` are exported
    from the memory entry point.

### Added

- **The package root exports everything the SDK hands you.**
  `ThreadVectorSizeMismatchError` was thrown by the memory client and exported
  from the memory module but not from `aetherfy-vectors`, so `err instanceof
  ThreadVectorSizeMismatchError` was impossible for a root importer.
  `ScrollOptions` and `ScrollResult` — the parameter and return types of
  `client.scroll()` — were the only method option/result types the root did not
  export. All three are exported now, and `tests/unit/public-surface.test.ts`
  makes the class structural: for every entry point in package.json `exports`,
  every error class its code throws and every package type in a public
  signature must be importable from it, and so must every error class in the
  entry point's own hierarchy. That last check is anchored on SOURCE, not on
  the exports: each entry point owns its source directory (the root owns
  `src/` minus `src/agent/`), its base errors are the error classes defined
  there whose parent is defined elsewhere, and every base and every
  descendant defined there must be exported. It therefore catches the classes
  only `createErrorFromResponse` builds, and a base dropped from the exports.
  The import walk behind the first check follows static imports only and
  fails on a dynamic `import()` / `require()` rather than silently skipping
  what it loads.
- **`createFieldIndex` / `deleteFieldIndex` on `AetherfyVectorsClient`.**
  `PUT /collections/{name}/index` and
  `DELETE /collections/{name}/index/{fieldName}` have been on the backend (and
  replicated) all along, but no SDK exposed them. A filter on an unindexed
  payload key is scanned, not looked up, so any key you filter on for every
  read wants one. `fieldSchema` defaults to `'keyword'` and is forwarded
  verbatim.

### Release needed

- **Publish together with the API that refuses `/points/search`.** Published
  1.x `search()` calls `/points/search` and gets 410 `ROUTE_RETIRED` from that
  API; this version calls `/points/query`, which that API serves. Push the
  vectordb change and publish this release in the same window.
- **Breaking, in a minor release.** The changes above remove `createThread`'s
  options argument and the `Thread` schema methods, and change where a thread's
  data lives. Threads written by 1.1.0 live in per-thread collections that
  1.2.0 does not read; there is no migration and no shim, which is fine while
  the SDK has no users.
- **The published 1.1.0 does not recognise `AGENT_RUN_CONCURRENCY_LIMIT_EXCEEDED`.**
  It still matches the old code, so against the current platform a full
  runs-in-flight limit reaches 1.1.0 callers as a plain `SpawnError` instead of
  `TooManyRunsInFlight`, the one spawn refusal worth retrying. Publish this
  version before anyone relies on that retry.

## [1.1.0] - 2026-09-07

### Added

- **`aetherfy-vectors/agent` — what code running on an Aetherfy agent does.**
  A new subpath export on this same package, beside the root entry:

  - `payload()` reads this run's input. The file named by
    `AETHERFY_SPAWN_PAYLOAD_PATH` first, then the documented HTTP fallback
    when the machine could not write it; `{}` for a run given no input, which
    is the normal case for a scheduled fire.
  - `machine()` returns the run's `MachineShape` — `vcpus`, `memory_mb`,
    `region` — as numbers rather than the strings the environment carries.
  - `fanOut(fn, items, { width })` runs an in-machine pool and resolves with
    results in INPUT order, re-throwing the lowest-indexed rejection rather
    than swallowing it. Width is promise concurrency and defaults to
    `vcpus * 8` for the I/O-bound work most tasks do; CPU-bound work belongs
    in `worker_threads`, sized from `machine().vcpus`. It prints one line to
    stdout before running, so a run's width is visible in its logs afterwards.
  - `spawn(child, payload?)` runs a different task agent.
    `413 RUN_PAYLOAD_TOO_LARGE` becomes `PayloadTooLarge` (carrying
    `payloadBytes` / `maxBytes`) and
    `429 AGENT_SPAWN_CONCURRENCY_LIMIT_EXCEEDED` becomes
    `TooManyRunsInFlight`, the one refusal worth retrying. THE STATUS AND
    THE CODE TOGETHER select the type: a 413 or 429 carrying any other
    code, or none, becomes a plain `SpawnError` reporting the code and
    message that actually arrived, rather than wearing a code the platform
    never sent. Every other status becomes `SpawnError` with the
    platform's stable `code` too.
    `TooManyRunsInFlight` carries `inFlightCount`, `limit` (which plan limit
    was hit, `"max_in_flight_runs"` today) and `maxInFlightRuns` (its value,
    `null` on a plan that declares no cap). The cap is the ACCOUNT's, set by
    the plan — not a per-agent spawn ceiling. All three are `null` rather
    than `undefined` when absent, so they read the same as the Python
    helper's `None`.
  - `writeResult(value)` returns this run's answer to whoever started it. The
    mirror of `payload()`: a file named by `AETHERFY_SPAWN_RESULT_PATH`,
    nothing over the network. It refuses over the machine's inline cap
    (`AETHERFY_RUN_INLINE_MAX_BYTES`, one number bounding the payload and the
    result alike) with `ResultTooLarge` carrying `resultBytes` / `maxBytes` —
    the platform would have dropped the value and recorded `result_error`
    instead, and a value discarded silently is a value the caller never learns
    to shrink. The cap is measured over the ENCODED BYTES, because
    `JSON.stringify` does not escape non-ASCII and the supervisor compares
    byte lengths. When `AETHERFY_SPAWN_RESULT_PATH` is absent there is nowhere
    to put an answer, and that throws `NotRunningOnAgent` rather than
    no-opping: a library that silently discards the one value it was called to
    deliver is worse than one that says so. That one error explains the two
    ways a machine can lack the path — no inline cap, or a `service` agent,
    which has no runs to answer from — instead of the module's usual "the
    platform sets this before your entrypoint starts", which is true of every
    other variable it reads and not of this one.
  - `result(runId)` reads one run back — `state`, `result`, `result_error`,
    `has_result`, and the rest of the object verbatim in `Run.raw`.
  - `wait(runId, timeoutSeconds = 30)` is the same read with the waiting done
    server-side, holding ONE request open instead of polling. `1..60`, checked
    here before anything is sent, so a bad argument costs no round trip. A
    TIMEOUT IS NOT AN ERROR: the run comes back exactly as it stands and
    `state` is what tells the two apart. Unlike every other call in this module
    it does not retry a dropped connection — a retry would hold a second full
    timeout and hand back a run up to twice as late as the number the caller
    passed — and its socket deadline is deliberately longer than the hold it
    asked for, so a wait the control plane is about to answer is not cut off
    here first.
  - `WAIT_TIMEOUT_MIN_SECONDS`, `WAIT_TIMEOUT_MAX_SECONDS` and
    `WAIT_TIMEOUT_DEFAULT_SECONDS` are exported, and are public in the Python
    helper too — a caller sizing its own loop around `wait()` reads the bound
    rather than copying the numbers out of an error message.

  Reading a run maps its refusals the way `spawn()` does, on the status AND the
  code together: `404 DEPLOYMENT_NOT_FOUND` is `RunNotFound`,
  `403 DEPLOYMENT_ACCESS_DENIED` is `RunAccessDenied`,
  `422 DEPLOYMENT_WAIT_TIMEOUT_INVALID` is `WaitTimeoutInvalid`, and anything
  else — including those statuses carrying another code — is `RunReadError`
  reporting what actually arrived. The plain read and the waiting read refuse
  identically, because upstream they are one loader behind two routes.

  Every id this module puts in a URL path is percent-encoded. Left raw, an
  id carrying a slash or a `..` normalises into a request to a DIFFERENT
  route before it leaves the process, and the answer is then parsed as
  though it were the object that was asked for — a wrong object read as the
  right one, silently. Encoded, the platform answers 404. This covers the
  payload fallback's spawn id as well as the two run reads.

  Each of these was already a documented platform contract that every task
  hand-rolled; none of them is a new protocol. The module adds NO dependency:
  its transport is the runtime's own `fetch` and `node:fs/promises`. Every
  request sets an explicit `User-Agent`, because the default is blocked at the
  edge and produces a 403 that reads exactly like an auth failure.

  `MachineShape`, `Spawn` and `Run` are snake_case, matching the Python helper
  and this SDK's rule that inbound shapes keep their wire spelling — the
  camelCase vocabulary is outbound only.

  The standard runtime image preinstalls this package, so a plain agent gets
  the helper with nothing in its `package.json`, and a version the customer
  pins wins over it.

### Changed

- **Both ESM bundles are now `.mjs`.** The root entry moves from
  `dist/index.esm.js` to `dist/index.mjs`, and the new `./agent` entry
  resolves to `dist/agent.esm.mjs` (import), `dist/agent.cjs.js` (require)
  and `dist/agent/index.d.ts` (types). This package has no
  `"type": "module"`, so Node has to reparse a `.js` ESM file and prints a
  `MODULE_TYPELESS_PACKAGE_JSON` warning. Measured on node 22.20.0 with the
  same bytes in two places: the warning prints from a repo checkout and is
  suppressed under `node_modules`, so a normal `npm install` never showed
  it — the reparse, which Node calls out as a performance overhead, happens
  either way. The gain is the correct extension, one less reparse per
  import, and a clean console for anyone consuming the package outside
  `node_modules` (a linked workspace, a vendored copy, a bundler's dev
  server). The `main`, `module`, `browser` and `types` fields and the export
  conditions are otherwise unchanged, and nothing resolves these paths by
  hand: the exports map is the only way in.
- **There is now ONE version literal**, `SDK_VERSION` in `src/version.ts`.
  `VERSION` re-exports it, the HTTP client's `User-Agent` interpolates it,
  and the agent helper's User-Agent reads it. There were three literals, and
  the client's had already drifted — it announced `Aetherfy-Vectors-JS/1.0.0`
  from a 1.1.0 package, which is only ever discovered by someone trying to
  reproduce a bug report from a User-Agent naming the wrong release. A unit
  test pins the constant against `package.json`, pins all three consumers
  against the constant, and fails if a second literal of the version
  reappears anywhere under `src/`.

### Fixed

- **`Collection.pointsCount` is now `Collection.points_count`.** It was
  `undefined` on every call: `getCollection()` returns `response.data.result`
  verbatim, there is no inbound transform in this SDK, and the wire field is
  `points_count`. The same defect `UsageStats` carried, one interface over —
  and it was provable the whole time, because the e2e suite reads the
  snake_case name *through this method* and passes against live infrastructure.
  `name`, `description`, `status` and `regions` were correct only because the
  two vocabularies spell them identically; that is coincidence, not a
  transform, and the type now says so. Pinned by a new live e2e shape guard.

- `UsageStats` now describes the response `GET /api/v1/analytics/usage`
  actually serves: `storage_bytes_used`, `storage_limit_bytes` (`null` on an
  unlimited tier), `collections_count`, `collections_limit` (also `null` on an
  unlimited tier — one sentinel for both),
  `tier`, `active_regions` and `usage_percentage`. The nine camelCase fields it
  declared before (`currentCollections`, `maxCollections`, `currentPoints`,
  `maxPoints`, `requestsThisMonth`, `maxRequestsPerMonth`, `storageUsedMb`,
  `maxStorageMb`, `planName`) have never appeared in any response body:
  `getUsageStats()` returns `response.data` untouched, so every one of them was
  `undefined` at runtime while TypeScript said otherwise. The type is
  snake_case on purpose — this SDK's camelCase vocabulary is outbound only,
  and the body is returned verbatim. A live e2e call now pins the shape
  (aetherfy-e2e-tests `tests/sdk/js_usage_stats.test.js`).

## [1.0.0] - 2026-08-17

First public release on npm. Everything below ships in it: the `1.0.0`
section previously in this file described the same version before it was
ever published, so the work that accumulated under `[Unreleased]` is folded
in here rather than carried to a `1.0.1` that never existed.

### Added

- `searchParams` on `client.search()` and `Namespace`/`Thread.search()` —
  engine params sent verbatim as the body's `params`, e.g.
  `{ searchParams: { hnsw_ef: 256 } }` to trade latency for recall. Omitting
  it leaves the default body unchanged. Works against every deployed backend:
  the API has always forwarded the search body verbatim, so there is no
  version gate.
- Collection management (create, delete, list, check existence), point
  operations (upsert, delete, retrieve, search), advanced search with
  filters/scoring/pagination, and analytics.
- Full API parity with the Python SDK, including a matching error hierarchy.
- TypeScript type definitions, plus CJS, ESM and UMD (browser) builds.
- Retry logic with automatic backoff.

### Changed

- `client.search()` and `Namespace`/`Thread.search()` now run the
  `assertAllowedOptionKeys` guard, so unknown options throw instead of being
  silently dropped. TypeScript did not cover this — excess-property checking
  fires only on fresh object literals.
- `validatePointId` now enforces the server's point-id rule client-side:
  an id must be an unsigned integer ≤ 2^53 − 1 (`Number.MAX_SAFE_INTEGER`)
  or a UUID string in any of the four Qdrant-accepted forms (canonical,
  simple 32-hex, braced, `urn:uuid:`). Invalid ids throw `ValidationError`
  with the same wording as the server's 400 `INVALID_POINT_ID` response.
  This does not change which ids work — ids the validator now rejects were
  already rejected by the server; the error just surfaces before the
  request is sent.
- Point-id validation now also runs on `upsert`, `delete` (id-list form),
  and `retrieve`, matching the Python SDK's coverage (previously only the
  payload-mutation methods validated ids client-side).
- Filter clauses now serialize in a fixed order (`must`, `must_not`,
  `should`) regardless of the order the caller wrote them. Server cache keys
  are derived from the request body bytes, so two callers expressing the
  same filter differently now share one cache entry.
- An unrecognized filter clause throws instead of being forwarded. A filter
  is no longer passed to the engine unexamined, so `{ mustnot: [...] }` — or
  the Python SDK's `must_not` spelling — fails at the call site with a
  message naming the correct key.

### Fixed

- **`mustNot` filters were silently ignored.** The filter object was
  forwarded to the engine verbatim, with no key translation. `must` and
  `should` survived only because they are spelled identically in the SDK's
  camelCase vocabulary and the engine's snake_case one; `mustNot` is not,
  and the engine has no such key. The clause was dropped with no error and
  no warning, so a search returned exactly the points the caller meant to
  exclude. `mustNot` now reaches the wire as `must_not` from `search`,
  `scroll`, `count` and `delete`-by-filter alike, and the uncast
  `{ mustNot: [...] }` literal typechecks — the `as unknown as Filter` cast
  the docs used to prescribe is no longer needed.
- **ESM consumers crashed on client construction.** `HttpClient` built its
  connection-pool agents with a bare `require('http')`, which survives into
  the ES-module bundle unchanged — and `require` is not defined in ESM
  scope. `import { AetherfyVectorsClient } from 'aetherfy-vectors'` followed
  by `new AetherfyVectorsClient({ apiKey })` threw
  `ReferenceError: require is not defined`. The builtins are now imported
  statically. The whole test suite missed it because every test constructs
  with `enableConnectionPooling: false`, skipping the branch, and loads the
  CJS bundle, where `require` exists.
- `formatPointsForUpsert` (exported util) no longer rejects the valid
  point id `0` as "missing".
- Memory SDK: `Namespace.add`/`addMany` and `Thread.add`/`appendMany` no
  longer `String()`-coerce an explicit `id`. An integer id (a valid
  unsigned-integer point id) now reaches the wire as a number instead of
  being turned into a numeric string like `"42"` — which the point-id
  validator rejects. A non-int/non-UUID explicit id is passed through and
  correctly rejected by the upsert validator. Return types widen from
  `string`/`string[]` to `string | number` / `Array<string | number>`.

### Packaging

- Added the missing `LICENSE` file. `package.json` declared `"license":
  "MIT"` and listed `LICENSE` in `files`, but no such file existed, so the
  tarball would have shipped without one.
- Corrected `repository.url` and `bugs.url`, which pointed at a
  `github.com/aetherfy/aetherfy-vectors-js` repository that does not exist.
  `homepage` now points at the documentation site.
