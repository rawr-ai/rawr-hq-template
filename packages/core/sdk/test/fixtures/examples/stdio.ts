import { NodeStdio } from "@effect/platform-node";
import { launch } from "./calendar";

const closed = Promise.withResolvers<void>();
const close = () => closed.resolve();
process.on("SIGTERM", close);
process.on("SIGINT", close);
const started = await launch({
  kind: "stdio",
  stdio: NodeStdio.layer,
  onClose: close,
});
await closed.promise;
await started.stop();
