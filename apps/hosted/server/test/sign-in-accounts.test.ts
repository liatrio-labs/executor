import { property, tests, Violation } from "@executor-js/lab";
import { ConfigProvider, Effect, Schema } from "effect";
import { allowedScopes } from "@executor-js/sdk/core";
import { firstPartyOAuthClients } from "../src/implementation/first-party-oauth.ts";
import declarations from "./sign-in-accounts.verifies.ts";

const Extra = Schema.Literals([
  "https://www.googleapis.com/auth/analytics.readonly",
  "https://www.googleapis.com/auth/tagmanager.readonly",
  "https://www.googleapis.com/auth/webmasters.readonly",
]);

const googleScopes = (registrations: "executor" | "operator", env: Record<string, string>) =>
  firstPartyOAuthClients({ registrations }).pipe(
    Effect.map((clients) => {
      const google = clients.find((client) => client.id === "google");
      return google === undefined ? undefined : allowedScopes(google);
    }),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
    Effect.orDie,
  );

tests(declarations, {
  "extra-scopes-operator-only": property(
    { first: Extra, second: Extra, comma: Schema.Boolean },
    ({ first, second, comma }) =>
      Effect.gen(function* () {
        const fail = (message: string) => new Violation({ message });
        const credentials = {
          EXECUTOR_OAUTH_GOOGLE_CLIENT_ID: "client",
          EXECUTOR_OAUTH_GOOGLE_CLIENT_SECRET: "secret",
        };
        const env = {
          ...credentials,
          EXECUTOR_OAUTH_GOOGLE_EXTRA_SCOPES: [first, second].join(comma ? "," : " "),
        };
        const operator = yield* googleScopes("operator", env);
        if (operator === undefined) return yield* fail("the operator's Google client was dropped");
        if (!operator.includes(first) || !operator.includes(second))
          return yield* fail("an extra scope the operator listed is not allowed for its client");
        if (!operator.includes("openid"))
          return yield* fail("the extra scopes replaced the client's own scopes");
        const executor = yield* googleScopes("executor", env);
        if (executor === undefined) return yield* fail("Executor's Google client was dropped");
        if (executor.includes(first) || executor.includes(second))
          return yield* fail("an extra scope widened Executor's production client");
        const plain = yield* googleScopes("operator", credentials);
        if (plain?.includes(first) === true)
          return yield* fail("a scope is allowed that nobody listed");
      }),
  ),
});
