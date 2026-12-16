import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-sign-in-accounts",
  kind: "invariant",
  tests: {
    "extra-scopes-operator-only": {
      title:
        "an operator's extra scopes widen what its own Google client may hold, and never what Executor's production client may hold",
      invariant: "hosted-first-party-extra-scopes-operator-only",
    },
  },
} as const satisfies TestFile;
