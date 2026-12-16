import type { Account, AppId } from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { addLink, type WebhookSources } from "./app-accounts.ts";

/**
 * Providers whose personal accounts link themselves to every other app that needs them.
 *
 * An operator lists provider ids (`prv_…`) in `EXECUTOR_AUTO_LINK_PROVIDERS`. When a member
 * connects an account of a listed provider for one app, the same account is linked for that member
 * in every other app they may use whose `user` requirement names the same provider and that they
 * have not linked yet. Linking hands the app the member's credential, so nothing links unless the
 * operator chose the provider. The empty set, the default, changes nothing.
 */
export const parseAutoLinkProviders = (value: string | undefined): ReadonlySet<string> =>
  new Set(
    (value ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => /^prv_[0-9a-f]{64}$/.test(entry)),
  );

const Candidate = Schema.Struct({ app: Schema.String, requirement: Schema.String });

/**
 * Links `account` for `user` to each app the member may use that needs its provider for a `user`
 * requirement and has no link of the member's there yet. Returns the apps it linked. An app whose
 * requirement changed in the meantime is skipped; it never replaces a link the member made.
 */
export const autoLinkUserAccount = (
  sql: SqlClient.SqlClient,
  webhooks: WebhookSources,
  input: {
    readonly account: Pick<Account, "id" | "provider" | "owner">;
    readonly organization: string;
    readonly user: string;
    /** The app the member linked it for themselves, if any. */
    readonly except?: AppId | undefined;
  },
) =>
  Effect.gen(function* () {
    const rows = yield* sql`select app.id as app, r.key as requirement
      from executor_apps app
      join executor_deployments d on d.id = app.active_deployment
      cross join lateral jsonb_each(coalesce(d.requirements::jsonb -> 'accounts', '{}'::jsonb)) r
      join hosted_app_access p on p.id = app.id and p.organization_id = ${input.organization}
      join member m on m."organizationId" = p.organization_id and m."userId" = ${input.user}
      where app.owner = ${input.account.owner} and app.id <> ${input.except ?? ""}
        and r.value ->> 'provider' = ${input.account.provider}
        and coalesce(r.value ->> 'scope', 'user') = 'user'
        and ((p.audience = 'private' and p.creator_id = m."userId") or p.audience = 'everyone'
          or (p.audience = 'groups' and exists(select 1 from hosted_app_groups g
            join hosted_group_members gm on gm.group_id = g.group_id
            where g.app_id = p.id and gm.member_id = m.id)))
        and not exists(select 1 from hosted_app_account_links l
          where l.app = app.id and l.requirement = r.key and l.subject = ${input.user})
      order by app.id, r.key`;
    const candidates = yield* Schema.decodeUnknownEffect(Schema.Array(Candidate))(rows);
    const linked: string[] = [];
    for (const candidate of candidates) {
      const added = yield* addLink(sql, webhooks, {
        app: candidate.app as AppId,
        requirement: candidate.requirement,
        account: input.account.id,
        subject: input.user,
        linkedBy: input.user,
      }).pipe(
        Effect.catchTags({
          RequirementMismatch: () => Effect.succeed(false),
          AccountNotFound: () => Effect.succeed(false),
        }),
      );
      if (added) linked.push(candidate.app);
    }
    if (linked.length > 0)
      yield* Effect.logInfo("account.auto_linked").pipe(
        Effect.annotateLogs({
          "executor.account.id": input.account.id,
          "executor.user.id": input.user,
          "executor.apps": linked.join(","),
        }),
      );
    return linked;
  });
