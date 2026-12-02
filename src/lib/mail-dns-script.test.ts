import { describe, expect, it } from "vitest";

// Plain Node scripts (no build step), loaded by path.
const path = "../../scripts/check-mail-dns.mjs";
type Item = { level: "pass" | "warn" | "fail"; text: string };
const { analyzeSpf, analyzeDmarc, analyzeDkim, senderDomain } = (await import(/* @vite-ignore */ path)) as {
  analyzeSpf: (r: string[]) => Item[];
  analyzeDmarc: (r: string[]) => Item[];
  analyzeDkim: (selector: string, r: string[]) => Item[];
  senderDomain: (s?: string) => string | null;
};

const levels = (items: Item[]) => items.map((i) => i.level);
const worst = (items: Item[]) => (levels(items).includes("fail") ? "fail" : levels(items).includes("warn") ? "warn" : "pass");

describe("SPF", () => {
  it("passes a normal record", () => {
    expect(worst(analyzeSpf(["v=spf1 include:amazonses.com ~all"]))).toBe("pass");
    expect(worst(analyzeSpf(["v=spf1 include:_spf.example.net -all"]))).toBe("pass");
  });
  it("fails when missing, duplicated, or open to everyone", () => {
    expect(worst(analyzeSpf(["google-site-verification=abc"]))).toBe("fail");
    expect(worst(analyzeSpf(["v=spf1 include:a.test ~all", "v=spf1 include:b.test ~all"]))).toBe("fail");
    expect(worst(analyzeSpf(["v=spf1 include:a.test +all"]))).toBe("fail");
    expect(worst(analyzeSpf(["v=spf1 include:a.test ?all"]))).toBe("fail");
  });
  it("warns about a missing 'all', ptr, a record that authorises nobody, and many lookups", () => {
    expect(worst(analyzeSpf(["v=spf1 include:a.test"]))).toBe("warn");
    expect(worst(analyzeSpf(["v=spf1 ptr include:a.test ~all"]))).toBe("warn");
    expect(worst(analyzeSpf(["v=spf1 ~all"]))).toBe("warn");
    const many = `v=spf1 ${Array.from({ length: 9 }, (_, i) => `include:s${i}.test`).join(" ")} ~all`;
    expect(worst(analyzeSpf([many]))).toBe("warn");
    const tooMany = `v=spf1 ${Array.from({ length: 11 }, (_, i) => `include:s${i}.test`).join(" ")} ~all`;
    expect(worst(analyzeSpf([tooMany]))).toBe("fail");
  });
  it("does not mistake a different record for SPF", () => {
    expect(worst(analyzeSpf(["v=spf10 something"]))).toBe("fail");
  });
});

describe("DMARC", () => {
  it("passes quarantine and reject with a report address", () => {
    expect(worst(analyzeDmarc(["v=DMARC1; p=reject; rua=mailto:d@flair.test"]))).toBe("pass");
    expect(worst(analyzeDmarc(["v=DMARC1; p=quarantine; rua=mailto:d@flair.test"]))).toBe("pass");
  });
  it("warns on p=none, no reports, or partial coverage", () => {
    expect(worst(analyzeDmarc(["v=DMARC1; p=none; rua=mailto:d@flair.test"]))).toBe("warn");
    expect(worst(analyzeDmarc(["v=DMARC1; p=reject"]))).toBe("warn");
    expect(worst(analyzeDmarc(["v=DMARC1; p=reject; pct=25; rua=mailto:d@flair.test"]))).toBe("warn");
  });
  it("fails when missing, duplicated, or without a policy", () => {
    expect(worst(analyzeDmarc([]))).toBe("fail");
    expect(worst(analyzeDmarc(["v=DMARC1; p=none", "v=DMARC1; p=reject"]))).toBe("fail");
    expect(worst(analyzeDmarc(["v=DMARC1; rua=mailto:d@flair.test"]))).toBe("fail");
    expect(worst(analyzeDmarc(["v=DMARC1; p=maybe"]))).toBe("fail");
  });
});

describe("DKIM", () => {
  const key = (bytes: number) => Buffer.alloc(bytes, 7).toString("base64");
  it("passes 2048-bit and ed25519 keys, warns on 1024-bit, fails on weak, empty or missing", () => {
    expect(worst(analyzeDkim("s1", [`v=DKIM1; k=rsa; p=${key(294)}`]))).toBe("pass");
    expect(worst(analyzeDkim("s1", [`v=DKIM1; k=ed25519; p=${key(32)}`]))).toBe("pass");
    expect(worst(analyzeDkim("s1", [`v=DKIM1; p=${key(162)}`]))).toBe("warn");
    expect(worst(analyzeDkim("s1", [`v=DKIM1; p=${key(60)}`]))).toBe("fail");
    expect(worst(analyzeDkim("s1", ["v=DKIM1; p="]))).toBe("fail"); // revoked
    expect(worst(analyzeDkim("s1", []))).toBe("fail");
    expect(worst(analyzeDkim("s1", [`v=DKIM9; p=${key(294)}`]))).toBe("fail");
  });
  it("copes with a key split by whitespace, as long DNS records often are", () => {
    const k = key(294);
    expect(worst(analyzeDkim("s1", [`v=DKIM1; k=rsa; p=${k.slice(0, 100)} ${k.slice(100)}`]))).toBe("pass");
  });
});

describe("senderDomain", () => {
  it("reads the domain from a MAIL_FROM value", () => {
    expect(senderDomain("Example Site <no-reply@Flair.Example.com>")).toBe("flair.example.com");
    expect(senderDomain("no-reply@flair.example.com")).toBe("flair.example.com");
    expect(senderDomain("nonsense")).toBeNull();
    expect(senderDomain(undefined)).toBeNull();
  });
});
