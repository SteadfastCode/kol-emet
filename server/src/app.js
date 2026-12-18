/**
 * Express application factory.
 *
 * Everything the API is — middleware, session handling and route mounts — lives
 * here; `index.js` is only the bootstrap that connects to MongoDB and listens.
 * Splitting them lets tests build a real app and drive it over HTTP without a
 * database: pass a `sessionStore` (an `express-session` MemoryStore, say) and
 * nothing here reaches for Mongo at construction time.
 *
 * Mount order is load-bearing and must stay as it is — see the comments below.
 */

import express from 'express';
import cors from 'cors';
import session from 'express-session';
import MongoStore from 'connect-mongo';

import entitiesRouter from './routes/entities.js';
import draftsRouter from './routes/drafts.js';
import tagsRouter from './routes/tags.js';
import openQuestionsRouter from './routes/openQuestions.js';
import relationshipTypesRouter from './routes/relationshipTypes.js';
import entityTypesRouter from './routes/entityTypes.js';
import authRouter from './routes/auth.js';
import templatesRouter from './routes/templates.js';
import mcpRouter from './routes/mcp.js';
import oauthRouter from './routes/oauth.js';
import bridgeRouter, { MCP_PATH as BRIDGE_MCP_PATH, bridgeJsonBody } from './routes/bridge.js';
import routineViewRouter from './routes/routineView.js';
import eventsRouter from './routes/events.js';
import changelogRouter from './routes/changelog.js';
import relationshipGroupsRouter from './routes/relationshipGroups.js';
import chatRouter from './routes/chat.js';
import conversationsRouter from './routes/conversations.js';
import exportRouter from './routes/export.js';
import importRouter, { importJsonBody } from './routes/import.js';
import workspaceRouter, { invitesRouter, workspacesRouter } from './routes/workspace.js';
import healthRouter from './routes/health.js';
import './models/User.js';
import './models/Conversation.js';
import './models/OpenQuestion.js'; // ensure model is registered for population
import './models/RelationshipType.js';
import './models/EntityType.js';
import './models/RelationshipGroup.js';
import { requireAuth } from './middleware/auth.js';
import { originGuard, logOriginGuardStartup } from './middleware/originGuard.js';
import { resolveWorkspace, requireWriteRole } from './middleware/workspace.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createAuthLimiter } from './lib/attemptLimiter.js';
import { sessionCookieOptions } from './lib/sessionCookie.js';

/**
 * @param {object}  [options]
 * @param {object}  [options.sessionStore] express-session store. Defaults to the
 *   MongoStore the deployed app uses; supplied by tests to stay off the database.
 * @param {object}  [options.authLimits] auth throttle, `{ perEmail, perIp,
 *   perUser, perSignupIp, windowMs, signupWindowMs }`; anything left out comes
 *   from AUTH_LIMIT_* in the environment (see lib/attemptLimiter.js).
 * @returns {import('express').Express}
 */
export function createApp({ sessionStore, authLimits } = {}) {
  const app = express();

  app.set('trust proxy', 1); // trust a hosted reverse proxy, so secure cookies work

  // Built here, not at import time, so each app — every test app included —
  // gets its own counters; routes/auth.js reads it back off req.app.locals.
  // `trust proxy` above is what makes the req.ip it keys on the real client.
  app.locals.authLimiter = createAuthLimiter(authLimits ?? {});

  app.use(cors({
    origin: process.env.CLIENT_ORIGIN,
    credentials: true,
  }));
  // Ahead of the app-wide parser, and path-scoped: an import carries a whole
  // workspace graph, which does not fit the 100 kB default, and its parse
  // failure is the caller's 400 rather than a 500 (routes/import.js). The first
  // parser to run sets body-parser's own `req._body`, so the one below skips a
  // request this has already read.
  app.use('/import', importJsonBody);
  // The bridge's box sync is bigger than 100 kB too; only for a caller holding BRIDGE_TOKEN (routes/bridge.js).
  app.use(BRIDGE_MCP_PATH, bridgeJsonBody);
  app.use(express.json());
  // No app-wide express.urlencoded on purpose (KOL-058): a form-encoded POST is
  // a CORS-*simple* request, so an attacker's page can send one cross-site with
  // the victim's cookie and no preflight. With no form parser mounted here, such
  // a request cannot form a body any route will read. The four endpoints that
  // genuinely take a form — the two OAuth issuers' /authorize and /oauth/token
  // — mount the parser themselves, next to their own routes.

  // `??` short-circuits, so the Mongo-backed store is never constructed when
  // a caller supplied its own.
  const store = sessionStore ?? MongoStore.create({ mongoUrl: process.env.MONGO_URI });

  // How an open `GET /events` stream asks whether the session it was
  // authenticated by still exists (KOL-062). The broadcaster records a session
  // id per connection and re-checks it on its 30-second keep-alive sweep;
  // passing the lookup in from here is what keeps that module free of
  // express-session and of Mongo — it holds nothing but sockets and ids.
  //
  // Rejects rather than answering false when the store errors: the sweep fails
  // *open* on a rejection, so a database blip cannot be the thing that drops
  // every live stream in the deployment. Only a store that answered, with
  // nothing, ends a connection.
  app.locals.sessionAlive = (sessionId) => new Promise((resolve, reject) => {
    store.get(sessionId, (err, stored) => {
      if (err) return reject(err);
      resolve(Boolean(stored));
    });
  });

  app.use(session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    store,
    // Built here rather than written inline: the two routes that end a session
    // have to clear the cookie with these same attributes, and the domain is a
    // per-deployment setting (SESSION_COOKIE_DOMAIN) rather than this
    // instance's. See lib/sessionCookie.js.
    cookie: sessionCookieOptions(process.env),
  }));

  // A cookie-authenticated write has to come from this deployment's own client:
  // the session cookie is sameSite:'none' in production, so a browser sends it
  // cross-site, and CORS withholds only the response, never the write. After the
  // session middleware because it reads req.session; ahead of every router below
  // so a route added later cannot land outside it. See middleware/originGuard.js.
  logOriginGuardStartup(process.env);
  app.use(originGuard);

  // First of the mounts, and unauthenticated: whether this instance can reach
  // Mongo is the one question a monitor must be able to ask without a session.
  // Behind originGuard like everything else, which costs it nothing — the guard
  // checks unsafe methods only. See routes/health.js.
  app.use('/health', healthRouter);
  app.use('/', oauthRouter);
  // The Steadfast bridge: its own MCP endpoint (/bridge/mcp), token and OAuth
  // issuer, mounted at root for the /.well-known discovery paths. See routes/bridge.js.
  app.use('/', bridgeRouter);
  // The routine for the Steadfast Code admin's Routine page: read plus four typed queue edits,
  // on its own token (ROUTINE_VIEW_TOKEN), never BRIDGE_TOKEN. See routes/routineView.js.
  app.use('/', routineViewRouter);
  app.use('/auth', authRouter);
  // Unauthenticated: the signup form lists these before an account exists.
  app.use('/templates', templatesRouter);
  app.use('/mcp', mcpRouter);
  // resolveWorkspace here too: the SSE stream pushes full entity documents, so
  // each connection must be tagged with a workspace to filter broadcasts by.
  app.use('/events', requireAuth, resolveWorkspace, eventsRouter);
  // Which workspace the caller acts in: their memberships, and the choice
  // (KOL-090). Mounted ahead of the `/` changelog catch-all below on purpose —
  // that mount runs resolveWorkspace for every path, which 403s a caller with
  // no membership at all, and "you are a member of nothing" is exactly what
  // `GET /workspaces` has to be able to answer. requireAuth only, and no
  // resolveWorkspace of its own: a membership list is not content in one
  // workspace, and the choice must not be gated on the role the caller happens
  // to hold in the workspace they are leaving. Distinct from the `/workspace`
  // mount below, which is the resolved one as a resource.
  app.use('/workspaces', requireAuth, workspacesRouter);
  // The invitee's side of a collaborator invite (KOL-124). Mounted like
  // `/workspaces` above and ahead of the `/` catch-all for the same reasons: an
  // invitation is about a workspace the caller is *not* a member of, so there is
  // no role in it to gate on and resolveWorkspace has nothing to resolve. The
  // owner's side — who is pending, who is a member — is on the `/workspace`
  // mount below, where there is a role.
  app.use('/invites', requireAuth, invitesRouter);
  // resolveWorkspace sits behind requireAuth on every route that touches tenant
  // content: it sets req.workspaceId, which those routes filter every query on.
  // requireWriteRole follows it on every router that writes the graph (KOL-103):
  // a GET passes, anything else needs `editor`. It is mounted here, once per
  // router, rather than on each route, so a route added to one of them later
  // inherits the gate instead of having to remember it.
  app.use('/entities', requireAuth, resolveWorkspace, requireWriteRole, entitiesRouter);
  // No requireWriteRole at this mount, unlike every other content router: the
  // changelog router is mounted at '/', which matches every path, so a gate
  // here would also judge a request on its way to `/chat` or `/conversations`
  // below. Its one write — the rollback — carries the gate itself. See
  // routes/changelog.js.
  app.use('/', requireAuth, resolveWorkspace, changelogRouter);
  app.use('/relationship-groups', requireAuth, resolveWorkspace, requireWriteRole, relationshipGroupsRouter);
  app.use('/tags', requireAuth, resolveWorkspace, requireWriteRole, tagsRouter);
  app.use('/open-questions', requireAuth, resolveWorkspace, requireWriteRole, openQuestionsRouter);
  app.use('/relationship-types', requireAuth, resolveWorkspace, requireWriteRole, relationshipTypesRouter);
  app.use('/entity-types', requireAuth, resolveWorkspace, requireWriteRole, entityTypesRouter);
  // Chat authenticates per-route rather than at mount, so it resolves the
  // workspace per-route too — see routes/chat.js.
  //
  // Neither /chat nor /conversations takes requireWriteRole: asking the
  // assistant a question reads the graph and writes nothing to it, and a saved
  // conversation is the asker's own row (Conversation.userId), not shared
  // content. A floor on who may spend the workspace's AI allowance is a
  // pricing decision nobody has made — see the Decision Log for KOL-103.
  //
  // "Writes nothing to it" is now enforced rather than assumed (KOL-113). On
  // the Responses-API path the route hands the provider this deployment's own
  // /mcp endpoint with the connector's bearer token, so an unrestricted relay
  // was a way around the gate above: the write tools behind that token run as
  // Settings.mcpUserId, not as the caller. Chat's relay is a read-only MCP
  // session — allowed_tools plus a scope header /mcp honours by registering no
  // write tools. See lib/mcpScope.js.
  //
  // "Reads the graph" means the caller's own graph (KOL-114). The reads behind
  // that token are the connector's too, so the relay is only used when the
  // connector stands in the caller's workspace; every other turn takes the
  // Chat Completions path, whose tools the route executes itself against
  // req.workspaceId. See relayDecision() in routes/chat.js.
  app.use('/chat', chatRouter);
  app.use('/conversations', requireAuth, resolveWorkspace, conversationsRouter);
  // Drafts are gated: a draft stages changes to the graph and `POST /:id/apply`
  // writes them, so the whole router is a write surface.
  app.use('/drafts', requireAuth, resolveWorkspace, requireWriteRole, draftsRouter);
  // The way out: the whole workspace graph as one canonical JSON file. Behind
  // the same two middlewares as every other tenant-content route, so the
  // workspace exported is the caller's own and cannot be named in a parameter.
  app.use('/export', requireAuth, resolveWorkspace, exportRouter);
  // And the way back in (KOL-077): one export document into an empty
  // workspace. Same two middlewares, so the workspace written is the caller's
  // own; the owner-only gate is in the route.
  app.use('/import', requireAuth, resolveWorkspace, importRouter);
  // The workspace itself: its name, and the caller's role in it (KOL-071).
  // Same two middlewares again — the role PATCH gates on is the one
  // resolveWorkspace read from the caller's own membership, so a rename cannot
  // be aimed at another tenant's workspace or performed by a non-owner.
  app.use('/workspace', requireAuth, resolveWorkspace, workspaceRouter);

  // Last, and it has to be last: Express walks error middleware in mount order,
  // so one mounted before a router can never see that router's errors. Every
  // router above now ends its catches in `next(err)` and this is the single
  // place that turns an error into a response — so nothing Mongoose or the
  // driver says reaches a caller verbatim. See middleware/errorHandler.js for
  // the rules and ERROR_LOG_LEVEL.
  app.use(errorHandler);

  return app;
}

export default createApp;
