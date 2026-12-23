import { defineApp } from "@habitat-ai/sdk/app";
import { members } from "./runtime/members.js";
export const app = defineApp({ id: "calendar", plugins: members });
