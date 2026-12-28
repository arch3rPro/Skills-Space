import { run } from "@tauri-apps/cli";

const args = process.argv.slice(2);
const separator = args.indexOf("--");
const options = separator === -1 ? args : args.slice(0, separator);
const [command] = options;

// Merge first so an isolated QA build can still supply its own identifier.
if (command === "dev" || (["build", "bundle"].includes(command) && options.includes("--debug"))) {
  args.splice(1, 0, "--config", "src-tauri/tauri.test.conf.json");
}

await run(args, "pnpm tauri");
