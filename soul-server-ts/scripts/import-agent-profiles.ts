import { runAgentProfileImport } from "../src/agent_profile_import_run.js";

process.exitCode = await runAgentProfileImport(process.argv.slice(2), {
  fetch,
  env: process.env,
  write: (text) => {
    process.stdout.write(text);
  },
});
