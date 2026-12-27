---
name: habitat-cli-topic-frame
description: Project existing service capability into an explicitly selected CLI topic.
---

# CLI topics

In `plugins/cli/topics/<topic>/src/index.ts`, export a fixed topic as a
value. Declare its service uses in `services.ts` and its command descriptors
in `commands/`.

Set `blueprint = "plugin-cli-topic"` and `blueprintVersion = 3` in
`habitat.toml`. Place command files directly in `commands/` or inside nested
groups such as `commands/calendar/events/list.ts`. Each group must contain
a command or another group. Start each group name and file stem with a
lowercase letter. Use lowercase letters and digits, with single hyphens
between them. Give command files the `.ts` extension.

```ts
import { defineCliTopicPlugin } from "@habitat-ai/sdk/plugins/cli";
import { list } from "./commands/list.js";
import { services } from "./services.js";

export const calendar = defineCliTopicPlugin({
  capability: "calendar",
  services,
  commands: [list],
});
```

Select `calendar` directly in the app. If a command needs app configuration,
export a function that takes those options and returns a topic. Keep provider
acquisition, caller identity and command execution out of module initialization.

A package may declare multiple topics. The command generator edits only one
exported, fixed declaration with an explicit command list. The index can also
export types and literal constants. For a configured topic or any other value
exports, add the descriptor to the intended topic's command list by hand.
The host dispatches the selected descriptors and manages their lifetime.
