import { readFile } from "node:fs/promises";
import { defineRuntimeProfile, providerSelection } from "@habitat-ai/sdk/runtime/profiles";
import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import { calendar } from "../../src/calendar.js";
import { render } from "../../src/writer-dep.js";

const provider = defineRuntimeProvider({
  id: "calendar.writer",
  title: "writer",
  provides: calendar,
  requires: [],
  build: () =>
    providerFx.acquireRelease({
      acquire: providerFx.tryPromise({
        try: async () => {
          console.log("acquire-sol-163d");
          const data = await readFile(new URL("./schedule.txt", import.meta.url), "utf8");
          return { read: () => "provider-sol-163d " + render(data.trim()) };
        },
        catch: (cause) => ({
          _tag: "CalendarLoadFailed" as const,
          message: "Cannot load calendar",
          cause,
        }),
      }),
      release: () => providerFx.succeed(undefined),
    }),
});
export const profile = defineRuntimeProfile({
  id: "writer",
  providers: [providerSelection({ provider })],
});
