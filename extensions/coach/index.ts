import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { createCoachService } from "./src/service.js";

export default definePluginEntry({
  id: "coach",
  name: "Coach",
  description: "Persistent coach that watches sessions and nudges drifting agents back on task.",
  register(api) {
    api.registerService(createCoachService({ pluginConfig: api.pluginConfig }));
  },
});
