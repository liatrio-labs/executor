import { usePageUrl } from "@executor-js/dashboard-start/page";
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { AuthFailed, sessionAtom } from "@executor-js/hosted-web/contracts/auth";
import {
  ContinueAfterSignIn,
  ContinueToSetup,
  LoginLegalFooter,
  type LoginProps,
} from "@executor-js/hosted-web/pages/login";
import { Button } from "@executor-js/ui/components/button";
import { Input } from "@executor-js/ui/components/input";
import { Cause, Exit, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import type { SignInPage } from "../../contracts/document.ts";
import {
  configurationAtom,
  selfHostSignInAtom,
  type SelfHostSignIn,
} from "../../contracts/auth.ts";
import { ssoRefusalExplanation } from "../../contracts/sso.ts";
import { productTitle, useDocumentTitle } from "@executor-js/ui/hooks/document-title";
import { SelfHostLoginPending } from "../components/login-pending.tsx";
import { useSettled } from "@executor-js/ui/hooks/settle";

export function SelfHostLoginPage({ redirect, error: callbackError }: LoginProps) {
  useDocumentTitle(productTitle("Sign in"));
  const page = usePageUrl();
  const config = useAtomValue(configurationAtom);
  const session = useAtomValue(sessionAtom);
  const refreshSession = useAtomRefresh(sessionAtom);
  const pending = useAtomValue(selfHostSignInAtom);
  const submit = useSettled(useAtomSet(selfHostSignInAtom, { mode: "promiseExit" }));
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [submittedKind, setSubmittedKind] = useState<SelfHostSignIn["kind"] | null>(null);
  const lastSession = AsyncResult.value(session);
  const signedOut = Option.isSome(lastSession) && lastSession.value === null;
  const signedIn = AsyncResult.isSuccess(session) && !session.waiting && session.value !== null;
  if (AsyncResult.isFailure(session) && !signedOut)
    return (
      <div className="auth-pending min-h-dvh flex items-center justify-center gap-4">
        <p>Unable to check your session.</p>
        <Button variant="outline" onClick={refreshSession}>
          Try again
        </Button>
      </div>
    );
  if (signedIn)
    return submittedKind === "setup" &&
      !["/mcp/authorize", "/device"].includes(new URL(redirect, page.origin).pathname) ? (
      <ContinueToSetup userId={session.value.user.id} />
    ) : (
      <ContinueAfterSignIn
        redirect={submittedKind === "invite" ? "/" : redirect}
        userId={session.value.user.id}
      />
    );
  if (
    (session.waiting && !signedOut) ||
    AsyncResult.isInitial(session) ||
    AsyncResult.isInitial(config)
  )
    return <SelfHostLoginPending />;
  if (AsyncResult.isFailure(config))
    return (
      <main className="auth-page flex flex-col min-h-dvh items-center justify-center p-[24px]">
        <p role="alert">Unable to load sign-in settings. Reload to try again.</p>
      </main>
    );
  const invitation = new URL(redirect, page.origin).searchParams.get("invitation");
  const setup = config.value.setup;
  const ssoOnly = !setup && !config.value.password;
  const registration = setup || (!ssoOnly && joining && invitation !== null);
  const complete = async (input: SelfHostSignIn) => {
    setError(null);
    setSubmittedKind(input.kind);
    const result = await submit(input);
    if (Exit.isFailure(result)) {
      const failure = Cause.squash(result.cause);
      setError(
        failure instanceof AuthFailed
          ? failure.message
          : "Sign-in could not be completed. Try again.",
      );
    }
  };
  if (ssoOnly)
    return (
      <SsoOnlyLogin
        page={config.value.page}
        signingIn={pending.waiting}
        onContinue={() => complete({ kind: "sso", redirect })}
        error={error ?? (callbackError ? ssoRefusalExplanation(callbackError) : null)}
      />
    );
  return (
    <main className="auth-page flex flex-col min-h-dvh items-center justify-center p-[24px]">
      <section className="auth-form w-full max-w-85 flex flex-col gap-6 [&_form]:flex [&_form]:flex-col [&_form]:gap-4 [&_label]:flex [&_label]:flex-col [&_label]:gap-1.75 [&_label]:text-[13px] [&_label]:font-medium [&_input]:h-10.5 [&_form_>_button]:min-h-10.5 [&_.wordmark]:p-0 [&_.wordmark]:h-8 [&_.wordmark]:min-h-8 [&_.wordmark]:w-auto [&_.wordmark]:justify-start">
        <div className="wordmark flex items-center gap-2 h-12 py-0 px-[8px] font-mono text-[15px] font-medium [&_img]:w-5.25 [&_img]:h-5.25 max-[740px]:p-0 max-[740px]:w-11 max-[740px]:h-11 max-[740px]:justify-center max-[740px]:shrink-0 max-[740px]:[&_>_span]:hidden">
          <img src="/favicon.png" alt="" />
          executor
        </div>
        <h1 className="text-[22px] font-semibold tracking-[-0.035em] leading-[1.35] [&>span]:text-muted-foreground [&>span]:text-[13px] [&>span]:font-mono [&>span]:font-normal [&>span]:ml-[8px] [&>span]:align-middle">
          {setup ? "Set up Executor" : registration ? "Join Executor" : "Sign in to Executor"}
        </h1>
        {setup && <p>Create your administrator account and organization.</p>}
        <form
          className="settings-form [&_h2]:text-[15px] [&_h2]:font-medium flex flex-col gap-4 w-full max-w-100 mt-7 [&_label]:flex [&_label]:flex-col [&_label]:gap-1.5 [&_label]:text-[13px]"
          onSubmit={async (event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const email = String(data.get("email")).trim(),
              password = String(data.get("password")),
              name = String(data.get("name")).trim();
            if (setup)
              await complete({
                kind: "setup",
                name,
                email,
                password,
                organizationName: String(data.get("organizationName")).trim(),
              });
            else if (joining && invitation)
              await complete({ kind: "invite", name, email, password, invitation });
            else await complete({ kind: "login", email, password });
          }}
        >
          {setup && (
            <label>
              Organization name
              <Input name="organizationName" required maxLength={100} autoComplete="organization" />
            </label>
          )}
          {registration && (
            <label>
              Your name
              <Input name="name" required maxLength={100} autoComplete="name" />
            </label>
          )}
          <label>
            Email
            <Input name="email" type="email" required autoComplete="email" />
          </label>
          <label>
            Password
            <Input
              name="password"
              type="password"
              required
              minLength={registration ? 8 : undefined}
              maxLength={128}
              autoComplete={registration ? "new-password" : "current-password"}
            />
          </label>
          <Button loading={pending.waiting}>
            {setup
              ? "Create administrator account"
              : registration
                ? "Accept invitation"
                : "Sign in"}
          </Button>
        </form>
        {!setup && invitation && (
          <Button variant="ghost" disabled={pending.waiting} onClick={() => setJoining(!joining)}>
            {joining ? "Back to sign in" : "Join with this invitation"}
          </Button>
        )}
        {!setup && config.value.sso && (
          <Button
            variant="outline"
            disabled={pending.waiting}
            onClick={() => complete({ kind: "sso", redirect })}
          >
            Continue with SSO
          </Button>
        )}
        {(error || callbackError) && (
          <p className="auth-error text-destructive text-[13px]" role="alert">
            {error ?? ssoRefusalExplanation(callbackError ?? "")}
          </p>
        )}
        {AsyncResult.isFailure(session) && (
          <div role="alert" className="space-y-3 text-sm text-destructive">
            <p>Unable to check your session.</p>
            <Button type="button" variant="outline" onClick={refreshSession}>
              Try again
            </Button>
          </div>
        )}
        <LoginLegalFooter
          privacyUrl="https://executor.sh/privacy"
          termsUrl="https://executor.sh/terms"
        />
      </section>
    </main>
  );
}

const googleMark = (
  <svg aria-hidden="true" viewBox="0 0 48 48" className="size-5 shrink-0">
    <path
      fill="#EA4335"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="#FBBC05"
      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
  </svg>
);

const accountHint = (page: SignInPage) => {
  const domains = page.domains.map((domain) => `@${domain}`);
  const list =
    domains.length <= 1
      ? (domains[0] ?? "")
      : `${domains.slice(0, -1).join(", ")} or ${domains[domains.length - 1]}`;
  const kind = page.provider === "google" ? "Google account" : "work account";
  return list === "" ? `Sign in with your ${kind}.` : `Sign in with your ${list} ${kind}.`;
};

function SsoOnlyLogin({
  page,
  signingIn,
  onContinue,
  error,
}: {
  readonly page: SignInPage;
  readonly signingIn: boolean;
  readonly onContinue: () => void;
  readonly error: string | null;
}) {
  const accent = page.accent === null ? undefined : { backgroundColor: page.accent, color: "#fff" };
  return (
    <main className="auth-page flex flex-col min-h-dvh items-center justify-center p-[24px] bg-muted/40">
      <section className="auth-form w-full max-w-95 flex flex-col gap-6 rounded-xl border border-border bg-background p-8 shadow-sm max-[480px]:border-0 max-[480px]:shadow-none max-[480px]:bg-transparent max-[480px]:p-2">
        {page.logo === null ? (
          <div className="wordmark flex items-center gap-2 h-8 font-mono text-[15px] font-medium [&_img]:w-5.25 [&_img]:h-5.25">
            <img src="/favicon.png" alt="" />
            executor
          </div>
        ) : (
          <div className="h-10 flex items-center [&_img]:h-10 [&_img]:w-auto [&_img]:max-w-full">
            <img
              src={page.logo}
              alt=""
              className={page.logoDark === null ? undefined : "dark:hidden"}
            />
            {page.logoDark !== null && (
              <img src={page.logoDark} alt="" className="hidden dark:block" />
            )}
          </div>
        )}
        <div className="flex flex-col gap-2">
          <h1 className="text-[22px] font-semibold tracking-[-0.035em] leading-[1.35]">
            {page.title ?? "Sign in to Executor"}
          </h1>
          <p className="text-[14px] leading-[1.5] text-muted-foreground">
            {page.message ?? accountHint(page)}
          </p>
        </div>
        <Button
          variant={page.provider === "google" && accent === undefined ? "outline" : "default"}
          className="h-11 w-full gap-3 text-[15px] hover:brightness-95"
          style={accent}
          loading={signingIn}
          onClick={onContinue}
        >
          {page.provider === "google" && (
            <span className="flex size-7 items-center justify-center rounded-full bg-white">
              {googleMark}
            </span>
          )}
          {page.ssoLabel}
        </Button>
        {error && (
          <p className="auth-error text-destructive text-[13px]" role="alert">
            {error}
          </p>
        )}
        <LoginLegalFooter
          privacyUrl="https://executor.sh/privacy"
          termsUrl="https://executor.sh/terms"
        />
      </section>
    </main>
  );
}
