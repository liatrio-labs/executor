import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-auto-link",
  kind: "invariant",
  tests: {
    "only-listed-providers": {
      title:
        "only well-formed provider ids the operator lists turn on auto-linking, and an empty or malformed setting turns on none",
      invariant: "hosted-auto-link-only-listed-providers",
    },
  },
} as const satisfies TestFile;
