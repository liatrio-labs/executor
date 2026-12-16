import {
  selfHostAuthOptions,
  selfHostAuthSettings,
  selfHostSsoDiscovery,
} from "./implementation/auth-options.ts";
import { selfHostRegistration, selfHostUserHooks } from "./implementation/registration.ts";
import {
  SelfHostMemberDeparted,
  selfHostMemberDeparture,
} from "./implementation/member-departure.ts";
import { betterAuth } from "better-auth";
import { symmetricDecrypt } from "better-auth/crypto";
import { HostedAppSessions, hostedAppSessions } from "@executor-js/hosted-server/app-ui";
import {
  McpAuthentication,
  McpOAuthServer,
  mcpBrowserGrantError,
  mcpConnectionStore,
  provisionHostedOAuthResources,
  BearerAuthentication,
  apiBearerAccess,
  callerSpanAttributes,
  describeMcpAccess,
  mcpBearerAccess,
  SessionAuthentication,
  AuthenticationUnavailable,
  sessionPrincipal,
  lookupMembership,
  lookupOrganizationSlug,
  lookupOrganization,
  deleteOrganizationRecords,
  deleteUserRecords,
  grantExpiry,
  authEndpointTemplates,
} from "@executor-js/hosted-server";
import { routeTemplates } from "@executor-js/telemetry";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { AuthDatabase } from "./contracts/database.ts";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

export const selfHostAuth = Effect.gen(function* () {
  const settings = yield* selfHostAuthSettings;
  const database = yield* AuthDatabase;
  const sql = yield* SqlClient.SqlClient;
  const discovery = yield* selfHostSsoDiscovery(settings);
  const base = selfHostAuthOptions(settings, ["x-executor-client-ip"], discovery);
  const departed = yield* SelfHostMemberDeparted;
  const options = {
    ...base,
    plugins: [
      ...base.plugins,
      selfHostRegistration(settings),
      ...(departed === undefined ? [] : [selfHostMemberDeparture(departed)]),
    ],
    databaseHooks: selfHostUserHooks(settings),
    database,
    secret: Redacted.value(settings.secret),
  };
  const auth = betterAuth(options);
  const context = yield* Effect.tryPromise({
    try: () => auth.$context,
    catch: () => new AuthenticationUnavailable(),
  });
  const origins = {
    origin: settings.url,
    resourceOrigins: settings.resourceOrigins,
    issuer: settings.issuer,
  };
  yield* provisionHostedOAuthResources(origins, context).pipe(
    Effect.mapError(() => new AuthenticationUnavailable()),
  );
  const identity = Layer.succeed(SessionAuthentication, {
    ...origins,
    oauthRedirectUri: Option.getOrUndefined(settings.oauthRedirectUri),
    current: (headers) =>
      Effect.tryPromise({
        try: () =>
          auth.api.getSession({
            headers,
            query: { disableRefresh: true, disableCookieCache: true },
          }),
        catch: () => new AuthenticationUnavailable(),
      })
        .pipe(Effect.flatMap(sessionPrincipal))
        .pipe(Effect.withSpan("auth.current")),
    organization: (reference) => lookupOrganization(context.adapter, reference),
    organizationSlug: (headers, organizationId) =>
      lookupOrganizationSlug(() =>
        auth.api.getOrganization({ headers, query: { organizationId } }),
      ).pipe(Effect.withSpan("auth.organizationSlug")),
    membership: (principal, organizationId) =>
      lookupMembership(context.adapter, principal, organizationId).pipe(
        Effect.withSpan("auth.membership"),
      ),
    removeOrganization: (organizationId) =>
      deleteOrganizationRecords(context.adapter, organizationId).pipe(
        Effect.withSpan("auth.removeOrganization"),
      ),
    removeUser: (user) =>
      deleteUserRecords(context.adapter, user).pipe(Effect.withSpan("auth.removeUser")),
  });
  const mcpAuthentication = Layer.succeed(McpAuthentication, {
    ...origins,
    authenticate: (headers, named, organization) =>
      mcpBearerAccess(origins, { headers, ...named, organization }).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.tap(({ access, userId }) =>
          Effect.annotateCurrentSpan(callerSpanAttributes(access.organization, userId)),
        ),
        Effect.withSpan("auth.authenticate"),
      ),
    browserGrant: (headers, id) =>
      Effect.tryPromise({
        try: () => auth.api.getMcpBrowserAccess({ headers, body: { id } }),
        catch: mcpBrowserGrantError,
      }),
    describe: (access) =>
      describeMcpAccess(access).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
  });
  const mcpOAuthServer = Layer.succeed(McpOAuthServer, {
    metadata: Effect.tryPromise({
      try: () => auth.api.getOAuthServerConfig(),
      catch: () => new AuthenticationUnavailable(),
    }),
    connections: mcpConnectionStore((run) =>
      Effect.tryPromise({ try: () => run(auth.api), catch: (cause) => cause }),
    ),
  });
  const mcpIdentity = Layer.merge(mcpAuthentication, mcpOAuthServer);
  const apiIdentity = Layer.succeed(BearerAuthentication, {
    ...origins,
    authenticate: (headers, organization, options) =>
      apiBearerAccess(origins, {
        headers,
        organization,
        desktop: options?.desktop,
        tools: options?.tools,
      }).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.tap(({ access, userId }) =>
          Effect.annotateCurrentSpan(callerSpanAttributes(access.organization, userId)),
        ),
        Effect.withSpan("auth.authenticate"),
      ),
  });
  const routes = routeTemplates(authEndpointTemplates(auth.api));
  const handler = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const incoming = yield* HttpServerRequest.toWeb(request);
    yield* routes.record(new URL(incoming.url).pathname);
    const web = new Request(incoming, { headers: new Headers(incoming.headers) });
    web.headers.delete("x-executor-client-ip");
    if (Option.isSome(request.remoteAddress))
      web.headers.set("x-executor-client-ip", request.remoteAddress.value);
    const response = yield* Effect.tryPromise({
      try: () => auth.handler(web),
      catch: () => new AuthenticationUnavailable(),
    });
    return HttpServerResponse.fromWeb(response).pipe(
      HttpServerResponse.setHeader("cache-control", "no-store"),
    );
  }).pipe(
    Effect.catchTag("AuthenticationUnavailable", () =>
      Effect.succeed(HttpServerResponse.empty({ status: 503 })),
    ),
  );
  const appSessions = Layer.succeed(
    HostedAppSessions,
    hostedAppSessions(context, globalThis.crypto),
  );
  // The tokens a member's last SSO sign-in received, for saving as their account for apps when
  // SSO_EXTRA_SCOPES asks for more than identity. Null without an SSO sign-in.
  // Tokens are stored encrypted (encryptOAuthTokens); better-auth's own reads decrypt them this way.
  const decryptToken = (token: string) =>
    token.startsWith("$ba$") || (token.length % 2 === 0 && /^[0-9a-f]+$/iu.test(token))
      ? symmetricDecrypt({ key: context.secretConfig, data: token })
      : Promise.resolve(token);
  const signInGrant = (userId: string) =>
    Effect.tryPromise({
      try: async () => {
        const sso = (await context.internalAdapter.findAccounts(userId)).find(
          (account) => account.providerId === "sso",
        );
        if (sso === undefined || !sso.accessToken) return null;
        const accessToken = await decryptToken(sso.accessToken);
        const refreshToken = sso.refreshToken ? await decryptToken(sso.refreshToken) : undefined;
        return {
          accessToken,
          refreshToken: refreshToken || undefined,
          expiresAt: sso.accessTokenExpiresAt?.getTime(),
          scopes: (sso.scope ?? "").split(/[\s,]+/u).filter(Boolean),
          updatedAt: sso.updatedAt.getTime(),
        };
      },
      catch: () => new AuthenticationUnavailable(),
    });
  return {
    signInGrant,
    identity,
    mcpIdentity,
    apiIdentity,
    appSessions,
    agentGrants: grantExpiry((run) =>
      Effect.tryPromise({ try: () => run(auth.api), catch: (cause) => cause }),
    ),
    origin: settings.url,
    handler,
  };
});

export class SelfHostAuth extends Context.Service<
  SelfHostAuth,
  Effect.Success<typeof selfHostAuth>
>()("self-host/Auth") {}
