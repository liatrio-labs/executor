import type { HostedDocument } from "@executor-js/hosted-web/document";
import { Schema } from "effect";

export const SignInPage = Schema.Struct({
  title: Schema.NullOr(Schema.String),
  message: Schema.NullOr(Schema.String),
  logo: Schema.NullOr(Schema.String),
  logoDark: Schema.NullOr(Schema.String),
  accent: Schema.NullOr(Schema.String),
  ssoLabel: Schema.String,
  provider: Schema.Literals(["google", "oidc"]),
  domains: Schema.Array(Schema.String),
});
export type SignInPage = typeof SignInPage.Type;

export const SignInSettings = Schema.Struct({
  setup: Schema.Boolean,
  sso: Schema.Boolean,
  password: Schema.Boolean,
  page: SignInPage,
});
export type SignInSettings = typeof SignInSettings.Type;

export interface SelfHostDocumentContext extends HostedDocument {
  readonly signIn: SignInSettings | null;
}
