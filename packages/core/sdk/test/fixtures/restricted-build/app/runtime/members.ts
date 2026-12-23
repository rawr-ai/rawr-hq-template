import { members as peer } from "./peer.js";
import { members as writer } from "./writer.js";

export const members = [...peer, ...writer] as const;
