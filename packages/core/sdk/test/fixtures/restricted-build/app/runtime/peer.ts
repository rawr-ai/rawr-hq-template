import { defineServerLocalPlugin, useService } from "@habitat-ai/sdk/plugins/server/local";
import { Effect, Queue } from "effect";
import { today } from "../src/calendar.js";
import { result } from "../src/report.js";

const peer = defineServerLocalPlugin({
  capability: "calendar",
  instance: "peer",
  services: { today: useService(today) },
  subscribe: () => Effect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown),
  run: ({ clients }) =>
    Effect.gen(function* () {
      const value = yield* clients.today.withInvocation({}).read();
      result.resolve("preview-aurora-21a5 " + value);
    }),
});
export const members = [peer] as const;
