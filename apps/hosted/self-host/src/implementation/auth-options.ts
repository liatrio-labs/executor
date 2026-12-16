import {
  authOptions,
  authSettings,
  singleResourceOrigin,
  type GrantObservers,
} from "@executor-js/hosted-server";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { organization } from "better-auth/plugins/organization";
import { Config, Effect, Option, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";

const httpsUrl = (message: string) =>
  Schema.String.check(
    Schema.makeFilter(
      (value) => {
        try {
          return new URL(value).protocol === "https:";
        } catch {
          return false;
        }
      },
      { message },
    ),
  );

const Sso = Schema.Struct({
  discoveryUrl: httpsUrl("SSO discovery must use HTTPS"),
  clientId: Schema.NonEmptyString,
  clientSecret: Schema.Redacted(Schema.NonEmptyString),
  allowedDomains: Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1)),
});

export class SsoOnlyWithoutSso extends Schema.TaggedError<SsoOnlyWithoutSso>()(
  "SsoOnlyWithoutSso",
  { message: Schema.String },
) {}

export const selfHostAuthSettings = Effect.gen(function* () {
  const settings = yield* authSettings;
  const base = {
    ...settings,
    resourceOrigins: singleResourceOrigin(settings.url),
    issuer: `${settings.url}/api/auth`,
  };
  const discovery = yield* Config.String("SSO_DISCOVERY_URL").pipe(Config.option);
  const ssoOnly = yield* Config.Boolean("SSO_ONLY").pipe(Config.withDefault(false));
  if (Option.isNone(discovery) || discovery.value === "") {
    if (ssoOnly)
      return yield* Effect.fail(
        new SsoOnlyWithoutSso({
          message:
            "SSO_ONLY is set, but SSO is not configured. Set SSO_DISCOVERY_URL, SSO_CLIENT_ID, SSO_CLIENT_SECRET and SSO_ALLOWED_DOMAINS, or unset SSO_ONLY.",
        }),
      );
    return { ...base, sso: null, passwordSignIn: true };
  }
  const configured = yield* Config.all({
    clientId: Config.String("SSO_CLIENT_ID"),
    clientSecret: Config.Redacted("SSO_CLIENT_SECRET"),
    domains: Config.String("SSO_ALLOWED_DOMAINS"),
  });
  const sso = yield* Schema.decodeUnknownEffect(Sso)({
    ...configured,
    discoveryUrl: discovery.value,
    allowedDomains: configured.domains
      .split(",")
      .map((domain) => domain.trim().toLowerCase())
      .filter(Boolean),
  });
  return { ...base, sso, passwordSignIn: !ssoOnly };
});

const endpoint = httpsUrl("Every endpoint must be an absolute HTTPS URL");
const SsoDiscovery = Schema.Struct({
  issuer: endpoint,
  authorization_endpoint: endpoint,
  token_endpoint: endpoint,
  jwks_uri: endpoint,
  userinfo_endpoint: Schema.optionalKey(endpoint),
  end_session_endpoint: Schema.optionalKey(endpoint),
  id_token_signing_alg_values_supported: Schema.NonEmptyArray(Schema.NonEmptyString),
});

class SsoDiscoveryUnusable extends Schema.TaggedError<SsoDiscoveryUnusable>()(
  "SsoDiscoveryUnusable",
  { reason: Schema.String },
) {}

export const selfHostSsoDiscovery = (settings: Effect.Success<typeof selfHostAuthSettings>) => {
  if (settings.sso === null) return Effect.succeed(null);
  const { discoveryUrl } = settings.sso;
  return Effect.gen(function* () {
    const http = (yield* HttpClient.HttpClient).pipe(
      HttpClient.filterOrFail(
        (response) => response.status < 300 || response.status >= 400,
        (response) =>
          new SsoDiscoveryUnusable({
            reason: `It redirected (HTTP ${response.status}). SSO does not follow redirects; set SSO_DISCOVERY_URL to the final HTTPS URL.`,
          }),
      ),
      HttpClient.filterStatusOk,
    );
    return yield* http
      .get(discoveryUrl)
      .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(SsoDiscovery)));
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Effect.catchTag(["HttpClientError", "SchemaError", "TimeoutError"], (error) =>
      Effect.fail(new SsoDiscoveryUnusable({ reason: error.message })),
    ),
    Effect.catchTag("SsoDiscoveryUnusable", (error) =>
      Effect.logError(
        `SSO is unavailable: discovery at ${discoveryUrl} is not usable. Fix it and restart.`,
        error.reason,
      ).pipe(Effect.as(null)),
    ),
  );
};

export const selfHostAuthOptions = (
  settings: Effect.Success<typeof selfHostAuthSettings>,
  ipAddressHeaders: string[],
  discovery: typeof SsoDiscovery.Type | null,
  observers: GrantObservers = {},
) => {
  const base = authOptions(settings, ipAddressHeaders, observers);
  return {
    ...base,
    emailAndPassword: { enabled: settings.passwordSignIn, disableSignUp: true },
    plugins: [
      organization({ disableOrganizationDeletion: true, allowUserToCreateOrganization: false }),
      ...base.plugins,
      genericOAuth({
        config:
          settings.sso === null || discovery === null
            ? []
            : [
                {
                  providerId: "sso",
                  name: "Single sign-on",
                  discoveryDocument: discovery,
                  clientId: settings.sso.clientId,
                  clientSecret: Redacted.value(settings.sso.clientSecret),
                  requireIdTokenVerification: true,
                  scopes: ["openid", "email", "profile"],
                },
              ],
      }),
    ],
  };
};
