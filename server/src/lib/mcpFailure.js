/**
 * One shape for every refused MCP request, on both endpoints (KOL-047).
 *
 * The incident: a claude.ai chat using the bridge saw `bridge_poll` answer a
 * bare `400 {"error":"Bad request: missing or invalid session ID"}` over and
 * over while `bridge_send` still worked, then send began failing the same way.
 * Two things made that un-debuggable from either side.
 *
 * On the wire the body was neither JSON-RPC nor machine-readable, so the client
 * could not tell the two cases apart that matter to it: *re-handshake and
 * retry* (this process never issued that session id, or forgot it on a deploy)
 * from *your credential is wrong* (no amount of retrying will help). Both
 * arrived as an opaque sentence, so the chat side did neither and simply went
 * quiet. Every refusal now carries `error.data.retry`, one of:
 *
 *   reinitialize — run `initialize` again and replay the call; the session is
 *                  the only thing that was wrong.
 *   after_delay  — the server cannot serve this right now (not configured, or
 *                  it failed building a session). Back off and try again.
 *   never        — a human has to act: a bad token, or a method this endpoint
 *                  does not answer. Retrying the same request cannot succeed.
 *
 * Server-side there was nothing to read afterwards: the refusals logged a line
 * each, unparseable and without the caller or the tool, so "which tool broke,
 * for whom, and why was the session id rejected" could not be answered from the
 * logs at all. Every refusal now also emits exactly one JSON record (`event:
 * "mcp_request_refused"`) naming the endpoint, the JSON-RPC method, the tool,
 * the caller, the status and code it answered with, the `reason`, and `source`
 * — the sentence that says *why this request was rejected*, which is the field
 * that separates "never issued by this process" from "issued here and closed"
 * from "this endpoint is stateless and ignores the header".
 *
 * `reason` is the diagnosis and is finer-grained than the wire answer on
 * purpose: `session_unknown` and `session_closed` are both a 404 asking for a
 * re-handshake, but only one of them means this process had the session and let
 * it go.
 *
 * Tiering: the record goes out at the `light` tier, through whichever `log()`
 * the calling router owns (`MCP_LOG_LEVEL`, `BRIDGE_LOG_LEVEL`), so a refusal
 * is visible in a deployed process by default and can still be silenced with
 * `off`. Nothing here logs a credential: the caller's `auth` field says whether
 * a bearer header was present, never its value.
 *
 * Caps (KOL-146). Most of the record is this module's own words, but several
 * fields are the caller's: the JSON-RPC `id`, the `user-agent` header, the
 * `clientInfo` a handshake announces, the method and tool names, and — because
 * `trust proxy` is set — the address. The record is emitted at `light`, the
 * tier a deployment runs, and on `/mcp` the bearer gate refuses *with* it
 * before any credential has been accepted, while the app parses bodies at
 * `express.json()`'s ~100 kB default. So an unauthenticated
 * `POST /mcp {"id": "<100 kB of chosen text>"}` would write 100 kB of a
 * stranger's prose into a deployed log on every request, where the old 401 path
 * printed one fixed line. Every caller-chosen field is therefore cut to its own
 * ceiling (`MCP_RECORD_LIMITS`) here, where the record is built, rather than at
 * the call sites — a new caller of `mcpLogRecord` inherits the cap instead of
 * having to remember it. A cut value carries an explicit marker, `…(+N)` with N
 * the number of characters dropped, so an operator can tell a value this module
 * shortened from one the caller sent short, and still see the scale of what
 * arrived. The caps are on the *record*: the JSON-RPC error body still answers
 * the client with the `id` it sent, verbatim, because that is what lets the
 * client match the answer to its call.
 *
 * `source` was the exception (KOL-153), and the field that looks least like the
 * caller's: at most call sites it is a sentence written here. But two build it
 * out of caller text — `/mcp`'s `session_missing` branch interpolates
 * `req.body.method`, the same value `rpc` cuts to 64, and the bridge's
 * `toolFailure` puts free-string tool arguments in it — so a ~100 kB `method`
 * wrote a ~100 kB line through the one field the caps had skipped, and the
 * promise above ("these plus a few hundred characters of this module's own")
 * was not true of the record this module built. Behind a bearer that is an
 * authenticated caller; with the gate open (`MCP_BEARER_TOKEN` unset outside
 * production, the dev configuration) `session_missing` is reachable with no
 * credential at all. `source` now has a ceiling like every other
 * caller-reachable field — generous, because it is a sentence and not an
 * identifier — and carries the same `…(+N)` marker when it is cut.
 *
 * `extra` is spread *before* the fields that have a ceiling, not after. A call
 * site that passed `rpc`, `tool`, `requestId` or `source` through `extra` would
 * otherwise put an uncapped value straight into a capped field, which was the
 * one way left out of the caps inside this function. It is a reordering and not
 * a removal: a field the body said nothing about is still filled from `extra`
 * if a call site named it — the bridge records the tool it refused that way —
 * only now it passes through the cap on its way in, like the body's own.
 */

/** What the client should do about it; see the header. */
export const RETRY = {
  REINITIALIZE: 'reinitialize',
  AFTER_DELAY: 'after_delay',
  NEVER: 'never',
};

/**
 * The refusal catalogue: `reason` -> what goes on the wire. The message is a
 * full sentence because a client is expected to show it to a person.
 */
export const MCP_REFUSALS = {
  unauthorized: {
    status: 401,
    code: -32000,
    retry: RETRY.NEVER,
    message: 'The bearer token for this endpoint is missing or wrong. Check the credential — re-running initialize will not help.',
  },
  not_configured: {
    status: 503,
    code: -32000,
    retry: RETRY.AFTER_DELAY,
    message: 'This endpoint is not configured to serve: its token is unset in this process. Retry later; an operator has to set it.',
  },
  session_missing: {
    status: 400,
    code: -32001,
    retry: RETRY.REINITIALIZE,
    message: 'This request carried no MCP session id and was not an initialize call. Run initialize first, then retry with the session id it returns.',
  },
  session_unknown: {
    status: 404,
    code: -32001,
    retry: RETRY.REINITIALIZE,
    message: 'This server has no record of that MCP session — it was never issued here, or the process restarted and forgot it. Run initialize again and retry the call.',
  },
  session_closed: {
    status: 404,
    code: -32001,
    retry: RETRY.REINITIALIZE,
    message: 'That MCP session was closed and cannot be used again. Run initialize again and retry the call.',
  },
  session_identity_mismatch: {
    status: 403,
    code: -32002,
    retry: RETRY.REINITIALIZE,
    message: 'That MCP session belongs to a different connector authorization than this request presented. Run initialize again with the credential you want to act as.',
  },
  session_scope_mismatch: {
    status: 403,
    code: -32002,
    retry: RETRY.REINITIALIZE,
    message: 'That MCP session was initialized with a different scope than this request asks for. Run initialize again in the scope you want.',
  },
  method_not_allowed: {
    status: 405,
    code: -32600,
    retry: RETRY.NEVER,
    message: 'This MCP endpoint answers POST only; it keeps no standalone event stream.',
  },
  init_failed: {
    status: 500,
    code: -32603,
    retry: RETRY.AFTER_DELAY,
    message: 'The server could not build an MCP session for this request. Retry; if it persists the server is misconfigured.',
  },
  internal_error: {
    status: 500,
    code: -32603,
    retry: RETRY.AFTER_DELAY,
    message: 'The server failed while handling this MCP request.',
  },
};

/** Session ids are long and appear in logs a lot; eight characters identify one. */
export const shortSession = (id) => (id ? `${String(id).slice(0, 8)}…` : null);

/**
 * Ceilings, in characters, for the fields of a record whose content the caller
 * chooses or can reach (KOL-146, KOL-153; see the header). Each is generous for
 * the honest case — a real `user-agent` is well under 200 characters, a client
 * announces a name and a semver, a JSON-RPC method is `tools/call`, and an id
 * is an id — and together they are what bounds the record: a refusal line is
 * these plus a few hundred characters of this module's own, however large the
 * request was.
 *
 * `source` is the one entry that is a sentence rather than an identifier, so it
 * gets several times the room: the longest one this codebase writes is under
 * 150 characters, and a call site that interpolates a method name, a session
 * id, a timestamp or an error message into one should still be recorded whole.
 * 512 leaves that margin and still bounds the line.
 */
export const MCP_RECORD_LIMITS = Object.freeze({
  requestId: 64,
  ua: 200,
  client: 80,
  ip: 64,
  rpc: 64,
  tool: 64,
  source: 512,
});

/** The marker a cut value carries, naming how many characters went missing. */
export const clipMark = (dropped) => `…(+${dropped})`;

/**
 * One caller-chosen value, cut to `max` and marked when it was cut. A value at
 * or under its ceiling is recorded verbatim and unmarked, which is the whole
 * point of the marker: it is how a reader tells those two cases apart.
 */
export function clip(value, max) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.length <= max ? text : `${text.slice(0, max)}${clipMark(text.length - max)}`;
}

/**
 * `requestId` for the record. A JSON-RPC id is a string, a number or null. A
 * parsed number needs no ceiling of its own — however many digits were sent, a
 * double prints in about twenty characters — so it is recorded as it came, and
 * a string is cut to the id ceiling. Anything else is not an id at all: an
 * object or an array is recorded as its type name, because stringifying it
 * whole puts an unbounded structure of the caller's choosing inside a line this
 * module promises is one bounded, parseable record, and "the caller sent an
 * object" is the only fact about it a log needs.
 */
export function requestIdView(id) {
  if (id === null || id === undefined) return null;
  if (typeof id === 'number') return id;
  if (typeof id === 'string') return clip(id, MCP_RECORD_LIMITS.requestId);
  return `<${Array.isArray(id) ? 'array' : typeof id}>`;
}

/**
 * Who is calling, as far as a refused request can tell. `auth` describes the
 * *presentation* of the credential, never its value — a rejected token is a
 * secret someone typed, and the routers already log it at `verbose` only.
 */
export function callerView(req) {
  const auth = req.headers?.['authorization'];
  const clientInfo = req.body?.params?.clientInfo;
  return {
    // Every field but `auth` is the caller's own text, so every field but
    // `auth` is capped (KOL-146). `ip` included: `trust proxy` is set in
    // src/app.js, so this can be a value a forwarding header carried.
    ip: clip(req.ip ?? req.socket?.remoteAddress ?? null, MCP_RECORD_LIMITS.ip),
    ua: clip(req.headers?.['user-agent'] ?? null, MCP_RECORD_LIMITS.ua),
    client: clientInfo?.name ? clip(`${clientInfo.name}/${clientInfo.version ?? '?'}`, MCP_RECORD_LIMITS.client) : null,
    auth: !auth ? 'absent' : /^Bearer /.test(auth) ? 'bearer' : 'non-bearer',
  };
}

/**
 * What was asked. A JSON-RPC batch is an array — there is no single id or
 * method then, and `null` is the correct id for an error about the whole batch.
 */
export function rpcView(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { id: null, rpc: Array.isArray(body) ? 'batch' : null, tool: null };
  }
  const id = body.id ?? null;
  const rpc = typeof body.method === 'string' ? body.method : null;
  // The tool name is the single most useful field in the record: "bridge_poll
  // was refused 40 times" is the shape of the incident this came from.
  const tool = rpc === 'tools/call' && typeof body.params?.name === 'string' ? body.params.name : null;
  return { id, rpc, tool };
}

/**
 * The JSON record for one refused (or otherwise notable) MCP request. One line,
 * parseable, with `source` saying why — see the header.
 */
export function mcpLogRecord({ event, endpoint, req, status = null, code = null, reason = null, retry = null, source, extra = {} }) {
  const { id, rpc, tool } = rpcView(req.body);
  return JSON.stringify({
    event,
    endpoint,
    method: req.method,
    status,
    code,
    reason,
    retry,
    // `extra` comes before the fields that have a ceiling, so a call site that
    // names one of them cannot hand the record an uncapped value for it
    // (KOL-153). Where the body carried nothing for such a field the value from
    // `extra` is still used — the bridge names the tool it refused that way,
    // and a batch body has no single tool of its own — but it arrives through
    // the same cap as the body's. `event` leads the line either way, which is
    // how these are grepped.
    ...extra,
    // `rpc`, `tool` and `requestId` come off the body the caller sent; capped
    // here so every record is bounded wherever it is logged from (KOL-146).
    rpc: clip(rpc ?? extra.rpc, MCP_RECORD_LIMITS.rpc),
    tool: clip(tool ?? extra.tool, MCP_RECORD_LIMITS.tool),
    requestId: requestIdView(id ?? extra.requestId),
    session: shortSession(req.headers?.['mcp-session-id']),
    caller: callerView(req),
    // Mostly this module's own sentence, but two call sites build it from the
    // caller's text, so it is capped with the rest (KOL-153).
    source: clip(source, MCP_RECORD_LIMITS.source),
  });
}

/**
 * Refuse one MCP request: log the record at `light`, then answer a JSON-RPC
 * error body carrying the machine-readable `reason`/`retry` pair.
 *
 * `source` is required — a refusal whose log does not say what made it a
 * refusal is the thing this module exists to prevent. `extra` goes to the
 * record only: the body is the same four fields whatever went wrong, so a
 * client can branch on it without knowing which refusal it is holding, and
 * server-side counts stay server-side.
 */
export function refuseMcp(req, res, { endpoint, reason, source, log, headers = {}, extra = {} }) {
  const refusal = MCP_REFUSALS[reason];
  if (!refusal) throw new Error(`refuseMcp: unknown reason "${reason}"`);
  const { status, code, retry, message } = refusal;

  log('light', mcpLogRecord({ event: 'mcp_request_refused', endpoint, req, status, code, reason, retry, source, extra }));

  for (const [name, value] of Object.entries(headers)) res.set(name, value);
  return res.status(status).json({
    jsonrpc: '2.0',
    id: rpcView(req.body).id,
    error: {
      code,
      message,
      data: { reason, retry, endpoint, status },
    },
  });
}
