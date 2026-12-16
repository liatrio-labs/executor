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
  /**
   * Scopes sign-in asks for beyond openid, email and profile, so the sign-in's token can also be
   * saved as the member's account for apps (SSO_EXTRA_SCOPES). With any, sign-in asks for offline
   * access and consent, so the identity provider returns a refresh token.
   */
  extraScopes: Schema.Array(Schema.NonEmptyString),
});

export class SsoOnlyWithoutSso extends Schema.TaggedError<SsoOnlyWithoutSso>()(
  "SsoOnlyWithoutSso",
  { message: Schema.String },
) {}

const nonEmpty = (config: Config.Config<string>) =>
  config.pipe(
    Config.option,
    Config.map((value) => Option.filter(value, (text) => text.trim() !== "")),
    Config.map((value) => Option.getOrNull(Option.map(value, (text) => text.trim()))),
  );
const SignInLogo = Schema.NullOr(
  Schema.String.check(
    Schema.makeFilter(
      (value) => {
        if (value.startsWith("data:image/")) return true;
        try {
          return new URL(value).protocol === "https:";
        } catch {
          return false;
        }
      },
      { message: "SIGN_IN_LOGO_URL must be an https: URL or a data:image/ URL" },
    ),
  ),
);
const SignInPageSettings = Schema.Struct({
  title: Schema.NullOr(Schema.String.check(Schema.isMaxLength(80))),
  message: Schema.NullOr(Schema.String.check(Schema.isMaxLength(300))),
  logo: SignInLogo,
  logoDark: SignInLogo,
  accent: Schema.NullOr(
    Schema.String.check(
      Schema.makeFilter((value) => /^#[0-9a-f]{6}$/i.test(value), {
        message: "SIGN_IN_ACCENT must be a hex colour such as #1a7f15",
      }),
    ),
  ),
  ssoLabel: Schema.NullOr(Schema.String.check(Schema.isMaxLength(60))),
});

// How the SSO-only sign-in page looks. Every setting is optional; a Google discovery URL makes the
// button say Continue with Google.
const signInPage = (discoveryUrl: string | null, domains: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const configured = yield* Config.all({
      title: nonEmpty(Config.String("SIGN_IN_TITLE")),
      message: nonEmpty(Config.String("SIGN_IN_MESSAGE")),
      logo: nonEmpty(Config.String("SIGN_IN_LOGO_URL")),
      logoDark: nonEmpty(Config.String("SIGN_IN_LOGO_DARK_URL")),
      accent: nonEmpty(Config.String("SIGN_IN_ACCENT")),
      ssoLabel: nonEmpty(Config.String("SSO_BUTTON_LABEL")),
    });
    const page = yield* Schema.decodeUnknownEffect(SignInPageSettings)(configured);
    const google =
      discoveryUrl !== null &&
      URL.canParse(discoveryUrl) &&
      new URL(discoveryUrl).hostname === "accounts.google.com";
    return {
      ...page,
      ssoLabel: page.ssoLabel ?? (google ? "Continue with Google" : "Continue with SSO"),
      provider: google ? ("google" as const) : ("oidc" as const),
      domains: [...domains],
    };
  });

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
    return { ...base, sso: null, passwordSignIn: true, signInPage: yield* signInPage(null, []) };
  }
  const configured = yield* Config.all({
    clientId: Config.String("SSO_CLIENT_ID"),
    clientSecret: Config.Redacted("SSO_CLIENT_SECRET"),
    domains: Config.String("SSO_ALLOWED_DOMAINS"),
    extraScopes: Config.String("SSO_EXTRA_SCOPES").pipe(Config.withDefault("")),
  });
  const sso = yield* Schema.decodeUnknownEffect(Sso)({
    ...configured,
    discoveryUrl: discovery.value,
    allowedDomains: configured.domains
      .split(",")
      .map((domain) => domain.trim().toLowerCase())
      .filter(Boolean),
    extraScopes: configured.extraScopes
      .split(/[\s,]+/u)
      .filter((scope) => scope !== "" && !["openid", "email", "profile"].includes(scope)),
  });
  return {
    ...base,
    sso,
    passwordSignIn: !ssoOnly,
    signInPage: yield* signInPage(sso.discoveryUrl, sso.allowedDomains),
  };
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
                  scopes: ["openid", "email", "profile", ...settings.sso.extraScopes],
                  ...(settings.sso.extraScopes.length === 0
                    ? {}
                    : { accessType: "offline", prompt: "consent" as const }),
                },
              ],
      }),
    ],
  };
};
