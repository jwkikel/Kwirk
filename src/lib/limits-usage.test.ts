import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// enforceLimit is async (it may talk to Redis). Calling it without `await` type-checks fine but
// silently stops enforcing the limit, so guard against that mistake with a source check.

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) yield* files(full);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name)) yield full;
  }
}

describe("rate limit calls", () => {
  it("always await enforceLimit and limiter.reset", () => {
    const offenders: string[] = [];
    for (const file of files(path.join(process.cwd(), "src"))) {
      const lines = readFileSync(file, "utf8").split(/\r?\n/);
      lines.forEach((line, i) => {
        const call = /\b(enforceLimit\(|limiters\.\w+\.reset\(|Limiters\.\w+\.reset\()/.exec(line);
        if (!call) return;
        if (/function enforceLimit|^\s*(\/\/|\*)/.test(line)) return;
        if (!/await\s/.test(line.slice(0, call.index))) offenders.push(`${path.relative(process.cwd(), file)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it("finds the calls it is meant to check (so the test cannot pass by looking at nothing)", () => {
    let seen = 0;
    for (const file of files(path.join(process.cwd(), "src", "app", "api"))) {
      seen += (readFileSync(file, "utf8").match(/await enforceLimit\(/g) ?? []).length;
    }
    expect(seen).toBeGreaterThanOrEqual(15);
  });
});
