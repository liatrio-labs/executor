import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-app-addresses",
  kind: "invariant",
  tests: {
    "alias-resolves-to-its-app": {
      title:
        "an app page alias resolves to its own app and organization, becomes the page's address, and is served by no other app",
      invariant: "hosted-app-page-alias-resolves-to-its-app",
    },
  },
} as const satisfies TestFile;
