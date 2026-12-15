import { property, tests, Violation } from "@executor-js/lab";
import { AppSlug } from "@executor-js/sdk/core";
import { Effect, Option, Schema } from "effect";
import { AppUiAliases, AppUiBaseUrl } from "../src/contracts/app-ui.ts";
import { OrganizationSlug } from "../src/contracts/organization.ts";
import { appAddresses } from "../src/implementation/app-addresses.ts";
import declarations from "./app-addresses.verifies.ts";

const dashboard = "https://executor.example.com";
const appBase = Schema.decodeUnknownSync(AppUiBaseUrl)("https://apps.example.com");
const Label = Schema.Literals(["web", "home", "ops", "docs", "a1", "x-y"]);

tests(declarations, {
  "alias-resolves-to-its-app": property(
    {
      app: Label,
      alias: Label,
      otherAlias: Label,
      unknown: Schema.Literals(["nope", "zz"]),
      firstOrg: Schema.Literals(["acme", "beta"]),
      secondOrg: Schema.Literals(["gamma", "delta"]),
    },
    ({ app, alias, otherAlias, unknown, firstOrg, secondOrg }) =>
      Effect.gen(function* () {
        if (alias === otherAlias) return;
        const aliases = Schema.decodeUnknownSync(AppUiAliases)({
          base: "https://pages.example.org",
          entries: [
            { alias, organization: firstOrg, app },
            { alias: otherAlias, organization: secondOrg, app },
          ],
        });
        const addresses = appAddresses(dashboard, appBase, aliases);
        const page = { slug: AppSlug.make(app) };
        const first = OrganizationSlug.make(firstOrg);
        const second = OrganizationSlug.make(secondOrg);
        const aliasOrigin = `https://${alias}.pages.example.org`;
        const otherOrigin = `https://${otherAlias}.pages.example.org`;
        const nested = `https://${app}.${firstOrg}.apps.example.com`;
        const fail = (message: string) => new Violation({ message });

        const found = addresses.fromHost(`${alias}.pages.example.org`);
        if (
          Option.isNone(found) ||
          found.value.find.slug !== app ||
          found.value.slug !== firstOrg ||
          found.value.origin !== aliasOrigin
        )
          return yield* fail(`${aliasOrigin} resolves to ${JSON.stringify(found)}`);
        const origin = yield* addresses.origin(page, first);
        if (origin !== aliasOrigin)
          return yield* fail(`${firstOrg}/${app} has address ${origin}, not ${aliasOrigin}`);
        const otherAddress = yield* addresses.origin(page, second);
        if (otherAddress !== otherOrigin)
          return yield* fail(`${secondOrg}/${app} has address ${otherAddress}, not ${otherOrigin}`);
        if (!(yield* addresses.serves(page, first, aliasOrigin)))
          return yield* fail(`${firstOrg}/${app} does not serve its alias ${aliasOrigin}`);
        if (!(yield* addresses.serves(page, first, nested)))
          return yield* fail(`${firstOrg}/${app} no longer serves its nested address ${nested}`);
        if (yield* addresses.serves(page, first, otherOrigin))
          return yield* fail(`${firstOrg}/${app} serves ${otherOrigin}, another app's alias`);
        if (Option.isSome(addresses.fromHost(`${unknown}.pages.example.org`)))
          return yield* fail(`the unknown alias ${unknown} resolves to an app`);
        if (Option.isSome(addresses.fromHost(`${alias}.${firstOrg}.pages.example.org`)))
          return yield* fail(`a nested name under the alias base resolves to an app`);
        if (!addresses.ownsHost(`${unknown}.pages.example.org`))
          return yield* fail(`an unknown name under the alias base reaches the dashboard`);
      }),
    { seed: 20261215, runs: 300 },
  ),
});
