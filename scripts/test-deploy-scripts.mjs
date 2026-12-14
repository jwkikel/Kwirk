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
// The PowerShell helpers (bundle.ps1) are tested in throwaway git repositories; they need git and PowerShell.
const psTests = readdirSync(path.join(deployDir, "tests")).filter((f) => /^test-.*\.ps1$/.test(f)).sort();
const shell = process.platform === "win32" ? "powershell" : "pwsh";
for (const test of psTests) {
  console.log(`\n##### ${test}`);
  const run = spawnSync(shell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(deployDir, "tests", test)], { stdio: "inherit" });
  if (run.status !== 0) failed++;
}

const total = tests.length + psTests.length;
console.log(failed ? `\n${failed} of ${total} test file(s) FAILED.` : `\nAll ${total} test files passed.`);
process.exit(failed ? 1 : 0);
