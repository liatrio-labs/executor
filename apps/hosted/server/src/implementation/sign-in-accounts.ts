import {
  AccountId,
  ProviderId,
  type Executor,
  type FirstPartyOAuthClientId,
} from "@executor-js/sdk/core";
import { Effect, Option, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { organizationOwner, type OrganizationId } from "../contracts/organization.ts";
import { autoLinkUserAccount, parseAutoLinkProviders } from "./auto-link.ts";
import { personalAccountCreation } from "./resource-lifecycle.ts";

/**
 * What a member's last sign-in at the host's identity provider received: the tokens the operator's
 * own OAuth client was given, and when the host saved them.
 */
export interface SignInGrant {
  readonly accessToken: string;
  readonly refreshToken?: string | undefined;
  readonly expiresAt?: number | undefined;
  readonly scopes: ReadonlyArray<string>;
  readonly updatedAt: number;
}

/**
 * Providers whose account a member gets from signing in (`EXECUTOR_SIGN_IN_ACCOUNT_PROVIDERS`).
 * The same rules as auto-link: only `prv_…` ids the operator lists, and none by default.
 */
export const parseSignInAccountProviders = parseAutoLinkProviders;

const Saved = Schema.Record(
  Schema.String,
  Schema.Struct({ account: AccountId, updatedAt: Schema.Number }),
);
const Definition = Schema.Struct({
  auth: Schema.Record(
    Schema.String,
    Schema.Struct({ type: Schema.String, grant: Schema.optional(Schema.String) }),
  ),
});

/** The provider's one authorization-code OAuth method, which a sign-in's tokens can fill. */
const oauthMethod = (sql: SqlClient.SqlClient, provider: string) =>
  Effect.gen(function* () {
    const rows = yield* sql`select definition from executor_providers where id = ${provider}`;
    if (rows.length !== 1) return undefined;
    const raw = (rows[0] as { definition: unknown }).definition;
    const definition = yield* Schema.decodeUnknownEffect(Definition)(
      typeof raw === "string" ? JSON.parse(raw) : raw,
    );
    const methods = Object.entries(definition.auth).filter(
      ([, method]) => method.type === "oauth2" && method.grant !== "client_credentials",
    );
    return methods.length === 1 ? methods[0]?.[0] : undefined;
  });

/**
 * Saves the member's sign-in tokens as their own account of each listed provider, renewed with the
 * operator's client `firstParty`, and links it to every app they may use that needs it. Runs on
 * a member's requests; it does nothing until they sign in again with newer tokens. A provider the
 * sign-in did not grant every scope for is skipped, so a member never gets a half-working account.
 * Failures are logged, never raised: signing in still works without the account.
 */
export const connectSignInAccounts = (
  executor: Executor,
  input: {
    readonly organization: OrganizationId;
    readonly user: string;
    readonly providers: ReadonlySet<string>;
    readonly firstParty: FirstPartyOAuthClientId;
    readonly grant: Effect.Effect<SignInGrant | null, unknown>;
  },
) =>
  Effect.gen(function* () {
    if (input.providers.size === 0) return;
    const sql = yield* SqlClient.SqlClient;
    const rows =
      yield* sql`select coalesce(metadata::jsonb -> 'signInAccounts' -> ${input.user}, '{}'::jsonb) as saved
      from "organization" where id = ${input.organization}`;
    if (rows.length !== 1) return;
    const raw = (rows[0] as { saved: unknown }).saved;
    const saved = yield* Schema.decodeUnknownEffect(Saved)(
      typeof raw === "string" ? JSON.parse(raw) : raw,
    );
    const grant = yield* input.grant;
    if (grant === null) return;
    const owner = organizationOwner(input.organization);
    for (const provider of input.providers) {
      const before = saved[provider];
      if (before !== undefined && before.updatedAt >= grant.updatedAt) continue;
      const method = yield* oauthMethod(sql, provider);
      if (method === undefined) continue;
      const account = yield* executor.managedAccounts
        .grantFirstParty({
          owner,
          provider: ProviderId.make(provider),
          method,
          firstParty: input.firstParty,
          ...(before === undefined ? {} : { account: before.account }),
          accessToken: Redacted.make(grant.accessToken),
          ...(grant.refreshToken === undefined
            ? {}
            : { refreshToken: Redacted.make(grant.refreshToken) }),
          ...(grant.expiresAt === undefined ? {} : { expiresAt: grant.expiresAt }),
          scopes: grant.scopes,
        })
        .pipe(
          personalAccountCreation(input.user),
          Effect.map(Option.some),
          Effect.catchTag(["OAuthCompletionFailed", "AuthMethodInvalid"], (refused) =>
            Effect.logWarning("account.sign_in_skipped").pipe(
              Effect.annotateLogs({ "executor.provider.id": provider, reason: refused._tag }),
              Effect.as(Option.none()),
            ),
          ),
        );
      if (Option.isNone(account)) continue;
      yield* sql`update "organization" set metadata = jsonb_set(
        jsonb_set(coalesce(metadata::jsonb, '{}'::jsonb), '{signInAccounts}',
          coalesce(metadata::jsonb -> 'signInAccounts', '{}'::jsonb)),
        array['signInAccounts', ${input.user}::text],
        coalesce(metadata::jsonb -> 'signInAccounts' -> ${input.user}, '{}'::jsonb)
          || jsonb_build_object(${provider}::text,
            jsonb_build_object('account', ${account.value.id}::text, 'updatedAt', ${grant.updatedAt}::bigint))
      )::text where id = ${input.organization}`;
      if (before === undefined)
        yield* autoLinkUserAccount(sql, executor.webhooks, {
          account: account.value,
          organization: input.organization,
          user: input.user,
        });
      yield* Effect.logInfo("account.from_sign_in").pipe(
        Effect.annotateLogs({
          "executor.account.id": account.value.id,
          "executor.user.id": input.user,
        }),
      );
    }
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("Saving the sign-in account failed", cause)),
  );
