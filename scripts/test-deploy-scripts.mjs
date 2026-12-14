// Tests the server-side shell scripts (deploy/server-prep.sh and deploy/diagnose-remote.sh) inside a clean
// Ubuntu 24.04 container, the same operating system as the server. Needs Docker; changes nothing on your
// machine and touches no server. Run it after editing either script:
//
//   npm run test:deploy-scripts
//
// What it cannot cover, because a container is not a server: installing Docker, the firewall, swap, the
// full package upgrade, and reloading the SSH service. Those are skipped here and exercised on the real server.

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const deployDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "deploy");
const tests = readdirSync(path.join(deployDir, "tests")).filter((f) => /^test-.*\.sh$/.test(f)).sort();

const docker = spawnSync("docker", ["info"], { stdio: "ignore" });
if (docker.status !== 0) {
  console.error("Docker is not running. Start Docker Desktop and try again.");
  process.exit(2);
}

let failed = 0;
for (const test of tests) {
  console.log(`\n##### ${test}`);
  const run = spawnSync("docker", ["run", "--rm", "-v", `${deployDir}:/s:ro`, "ubuntu:24.04", "bash", `/s/tests/${test}`], { stdio: "inherit" });
  if (run.status !== 0) failed++;
}
console.log(failed ? `\n${failed} of ${tests.length} test file(s) FAILED.` : `\nAll ${tests.length} test files passed.`);
process.exit(failed ? 1 : 0);
