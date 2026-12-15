import {
  AppUiAlias,
  AppUiBaseUrl,
  type AppUiAliases,
} from "@executor-js/hosted-server/app-ui/contracts";
import { Config, Effect, Option, Schema } from "effect";

export const dataDirectory = Config.NonEmptyString("EXECUTOR_DATA_DIR").pipe(
  Config.withDefault(".local/hosted"),
);

export const appUiBaseUrl = (dashboardOrigin: string) =>
  Effect.gen(function* () {
    const configured = yield* Config.String("EXECUTOR_APP_UI_BASE_URL").pipe(Config.option);
    if (Option.isSome(configured))
      return yield* Schema.decodeUnknownEffect(AppUiBaseUrl)(configured.value);
    const dashboard = new URL(dashboardOrigin);
    if (dashboard.hostname !== "localhost" && dashboard.hostname !== "127.0.0.1") return undefined;
    dashboard.hostname = "localhost";
    return yield* Schema.decodeUnknownEffect(AppUiBaseUrl)(dashboard.origin);
  });

export class SelfHostSettingInvalid extends Schema.TaggedError<SelfHostSettingInvalid>()(
  "SelfHostSettingInvalid",
  { message: Schema.String },
) {}

export const appUiAliases = (dashboardOrigin: string, appBase: AppUiBaseUrl | undefined) =>
  Effect.gen(function* () {
    const configuredBase = yield* Config.String("EXECUTOR_APP_UI_ALIAS_BASE_URL").pipe(
      Config.option,
    );
    const configuredList = yield* Config.String("EXECUTOR_APP_UI_ALIASES").pipe(Config.option);
    const invalid = (message: string) => Effect.fail(new SelfHostSettingInvalid({ message }));
    if (Option.isNone(configuredBase) && Option.isNone(configuredList)) return undefined;
    if (Option.isNone(configuredBase) || Option.isNone(configuredList))
      return yield* invalid(
        "Set EXECUTOR_APP_UI_ALIAS_BASE_URL and EXECUTOR_APP_UI_ALIASES together, or neither.",
      );
    if (appBase === undefined)
      return yield* invalid(
        "EXECUTOR_APP_UI_ALIASES needs app pages: set EXECUTOR_APP_UI_BASE_URL.",
      );
    const base = yield* Schema.decodeUnknownEffect(AppUiBaseUrl)(configuredBase.value).pipe(
      Effect.catch(() =>
        invalid(
          "EXECUTOR_APP_UI_ALIAS_BASE_URL must be a bare HTTPS origin such as https://pages.example.com.",
        ),
      ),
    );
    const hostOf = (origin: string) => new URL(origin).hostname;
    const within = (inner: string, outer: string) =>
      inner === outer || inner.endsWith(`.${outer}`) || outer.endsWith(`.${inner}`);
    if (within(hostOf(base), hostOf(appBase)) || within(hostOf(base), hostOf(dashboardOrigin)))
      return yield* invalid(
        "EXECUTOR_APP_UI_ALIAS_BASE_URL must not be, contain or sit under the app base or the dashboard's host.",
      );
    const entries: Array<typeof AppUiAlias.Type> = [];
    for (const item of configuredList.value.split(/[\s,]+/u).filter((part) => part !== "")) {
      const match = /^([^=]+)=([^/]+)\/(.+)$/u.exec(item);
      const entry = Schema.decodeUnknownOption(AppUiAlias)(
        match === null ? undefined : { alias: match[1], organization: match[2], app: match[3] },
      );
      if (Option.isNone(entry))
        return yield* invalid(
          `EXECUTOR_APP_UI_ALIASES entry "${item}" must be alias=organization/app, each a lower-case DNS label.`,
        );
      if (entries.some((e) => e.alias === entry.value.alias))
        return yield* invalid(
          `EXECUTOR_APP_UI_ALIASES names the alias "${entry.value.alias}" twice.`,
        );
      if (
        entries.some(
          (e) => e.organization === entry.value.organization && e.app === entry.value.app,
        )
      )
        return yield* invalid(
          `EXECUTOR_APP_UI_ALIASES gives ${entry.value.organization}/${entry.value.app} more than one alias.`,
        );
      entries.push(entry.value);
    }
    if (entries.length === 0) return yield* invalid("EXECUTOR_APP_UI_ALIASES names no alias.");
    const aliases: AppUiAliases = { base, entries };
    return aliases;
  });

export const allowPrivateAppFetch = Config.Boolean("EXECUTOR_APPS_ALLOW_PRIVATE_FETCH").pipe(
  Config.withDefault(false),
);

export const npmRegistry = Config.String("EXECUTOR_NPM_REGISTRY").pipe(Config.option);

const clientCount = (name: string, fallback: number) =>
  Effect.flatMap(Config.String(name).pipe(Config.option), (value) =>
    Option.isNone(value)
      ? Effect.succeed(fallback)
      : /^[1-9][0-9]*$/.test(value.value.trim())
        ? Effect.succeed(Number(value.value.trim()))
        : Effect.fail(
            new SelfHostSettingInvalid({
              message: `${name} must be a whole number of at least 1.`,
            }),
          ),
  );

export interface McpClientLimits {
  readonly total: number;
  readonly perUser: number;
}
export const defaultMcpClientLimits: McpClientLimits = { total: 512, perUser: 256 };
export const mcpClientLimits = Effect.gen(function* () {
  const limits: McpClientLimits = {
    total: yield* clientCount("EXECUTOR_MCP_CLIENTS", defaultMcpClientLimits.total),
    perUser: yield* clientCount("EXECUTOR_MCP_CLIENTS_PER_USER", defaultMcpClientLimits.perUser),
  };
  return limits;
});
