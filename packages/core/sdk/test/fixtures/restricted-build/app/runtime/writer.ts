import { defineServerLocalPlugin, useService } from "@habitat-ai/sdk/plugins/server/local";
import { Effect, Queue } from "effect";
import { today } from "../src/calendar.js";
import { result } from "../src/report.js";

const writer = defineServerLocalPlugin({
  capability: "calendar",
  instance: "writer",
  services: { today: useService(today) },
  subscribe: () => Effect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown),
  run: ({ clients }) =>
    Effect.gen(function* () {
      const value = yield* clients.today.withInvocation({}).read();
      result.resolve("draft-sol-163d " + value);
    }),
});
export const members = [writer] as const;
