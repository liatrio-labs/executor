import { AppSlug, HttpUrl, type App } from "@executor-js/sdk/core";
import { UiFailed } from "apps/ui/contracts";
import { Effect, Option, Schema } from "effect";
import {
  AppUiAddressInvalid,
  AppUiHostnameLabel,
  type AppUiAliases,
  type AppUiBaseUrl,
} from "../contracts/app-ui.ts";
import { OrganizationSlug } from "../contracts/organization.ts";

const labelsBelow = (base: URL, host: string) => {
  const url = URL.parse(`${base.protocol}//${host}`);
  const suffix = `.${base.hostname}`;
  if (
    url === null ||
    url.host !== host.toLowerCase() ||
    url.port !== base.port ||
    !url.hostname.endsWith(suffix)
  )
    return Option.none();
  return Option.some({ url, labels: url.hostname.slice(0, -suffix.length).split(".") });
};

const hostAddress = Schema.Struct({
  find: Schema.Struct({ slug: AppSlug }),
  slug: OrganizationSlug,
  origin: HttpUrl,
});

export const appAddresses = (
  dashboardOrigin: string,
  baseUrl: AppUiBaseUrl | undefined,
  aliases?: AppUiAliases,
) => {
  const base = baseUrl === undefined ? undefined : new URL(baseUrl);
  const aliasBase = base === undefined || aliases === undefined ? undefined : new URL(aliases.base);
  const aliasEntries = aliasBase === undefined ? [] : (aliases?.entries ?? []);
  const dashboardHost = new URL(dashboardOrigin).host;
  const aliasOrigin = (alias: string) => {
    const url = new URL(aliasBase ?? dashboardOrigin);
    url.hostname = `${alias}.${url.hostname}`;
    return HttpUrl.make(url.origin);
  };
  const aliasOf = (app: string, slug: string) =>
    Option.fromNullishOr(aliasEntries.find((e) => e.app === app && e.organization === slug));
  const nestedOrigin = (app: Pick<App, "slug">, slug: OrganizationSlug) =>
    Effect.gen(function* () {
      if (base === undefined) return yield* new UiFailed({ reason: "unavailable" });
      const labels = yield* Schema.decodeUnknownEffect(Schema.Array(AppUiHostnameLabel))([
        app.slug,
        slug,
      ]).pipe(
        Effect.mapError(
          () =>
            new AppUiAddressInvalid({
              reason: app.slug.length > 63 || slug.length > 63 ? "too_long" : "invalid_slug",
            }),
        ),
      );
      const url = new URL(base);
      const hostname = `${labels.join(".")}.${base.hostname}`;
      url.hostname = hostname;
      if (url.hostname !== hostname)
        return yield* new AppUiAddressInvalid({ reason: "invalid_slug" });
      if (url.hostname.length > 253) return yield* new AppUiAddressInvalid({ reason: "too_long" });
      return HttpUrl.make(url.origin);
    });
  const origin = (app: Pick<App, "slug">, slug: OrganizationSlug) =>
    Effect.gen(function* () {
      const entry = aliasOf(app.slug, slug);
      if (Option.isNone(entry)) return yield* nestedOrigin(app, slug);
      if (base === undefined) return yield* new UiFailed({ reason: "unavailable" });
      return aliasOrigin(entry.value.alias);
    });
  const serves = (app: Pick<App, "slug">, slug: OrganizationSlug, candidate: string) =>
    nestedOrigin(app, slug).pipe(
      Effect.map(
        (nested) =>
          nested === candidate ||
          Option.exists(aliasOf(app.slug, slug), (entry) => aliasOrigin(entry.alias) === candidate),
      ),
    );
  const fromNested = (host: string) => {
    if (base === undefined) return Option.none();
    return Option.flatMap(labelsBelow(base, host), ({ url, labels }) => {
      if (labels.length !== 2) return Option.none();
      return Option.flatMap(
        Schema.decodeUnknownOption(Schema.Array(AppUiHostnameLabel))(labels),
        ([app, slug]) =>
          Schema.decodeUnknownOption(hostAddress)({
            find: { slug: app },
            slug,
            origin: url.origin,
          }),
      );
    });
  };
  const fromAlias = (host: string) => {
    if (aliasBase === undefined) return Option.none();
    return Option.flatMap(labelsBelow(aliasBase, host), ({ url, labels }) => {
      if (labels.length !== 1) return Option.none();
      const entry = aliasEntries.find((e) => e.alias === labels[0]);
      if (entry === undefined) return Option.none();
      return Schema.decodeUnknownOption(hostAddress)({
        find: { slug: entry.app },
        slug: entry.organization,
        origin: url.origin,
      });
    });
  };
  const fromHost = (host: string | undefined) =>
    host === undefined ? Option.none() : Option.orElse(fromNested(host), () => fromAlias(host));
  const under = (target: URL | undefined, host: string) =>
    target !== undefined &&
    (URL.parse(`${target.protocol}//${host}`)?.hostname.endsWith(`.${target.hostname}`) ?? false);
  return {
    dashboardOrigin,
    enabled: base !== undefined,
    origin,
    serves,
    fromHost,
    ownsHost: (host: string | undefined) =>
      base !== undefined &&
      host !== undefined &&
      host.toLowerCase() !== dashboardHost &&
      (under(base, host) || under(aliasBase, host)),
  };
};
