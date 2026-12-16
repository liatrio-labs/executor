import { property, tests, Violation } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { parseAutoLinkProviders } from "../src/implementation/auto-link.ts";
import declarations from "./auto-link.verifies.ts";

const id = (digit: string) => `prv_${digit.repeat(64)}`;
const Listed = Schema.Literals(["a", "b", "0", "9"]);
const Junk = Schema.Literals([
  "",
  " ",
  "prv_",
  "prv_xyz",
  "Google (read-only)",
  `${id("a")}x`,
  "PRV_" + "a".repeat(64),
]);

tests(declarations, {
  "only-listed-providers": property(
    { first: Listed, second: Listed, junk: Junk, spaced: Schema.Boolean },
    ({ first, second, junk, spaced }) =>
      Effect.gen(function* () {
        const fail = (message: string) => new Violation({ message });
        const gap = spaced ? " , " : ",";
        const set = parseAutoLinkProviders([id(first), junk, id(second)].join(gap));
        if (!set.has(id(first)) || !set.has(id(second)))
          return yield* fail("a listed provider id was dropped");
        if (set.has(junk))
          return yield* fail(`a malformed entry ${JSON.stringify(junk)} was accepted`);
        if (set.size !== new Set([first, second]).size)
          return yield* fail("the set holds something the operator did not list");
        if (parseAutoLinkProviders(undefined).size !== 0 || parseAutoLinkProviders("").size !== 0)
          return yield* fail("an unset setting turned auto-linking on");
        if (parseAutoLinkProviders(junk).size !== 0)
          return yield* fail("a setting of only malformed entries turned auto-linking on");
      }),
  ),
});
