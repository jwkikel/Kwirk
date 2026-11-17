import { describe, expect, it } from "vitest";
import { clientIp } from "./request";

const req = (headers: Record<string, string>) => new Request("http://x.test/", { headers });

describe("clientIp", () => {
  it("with one trusted proxy, takes the address that proxy appended (the rightmost)", () => {
    expect(clientIp(req({ "x-forwarded-for": "198.51.100.7" }), 1)).toBe("198.51.100.7");
    // A client can put anything at the front; only what our proxy appended counts.
    expect(clientIp(req({ "x-forwarded-for": "6.6.6.6, 198.51.100.7" }), 1)).toBe("198.51.100.7");
    expect(clientIp(req({ "x-forwarded-for": "1.1.1.1, 2.2.2.2, 198.51.100.7" }), 1)).toBe("198.51.100.7");
  });

  it("with two trusted proxies (a CDN then a load balancer), skips the inner one", () => {
    expect(clientIp(req({ "x-forwarded-for": "6.6.6.6, 198.51.100.7, 10.0.0.2" }), 2)).toBe("198.51.100.7");
  });

  it("can't be spoofed by prepending entries", () => {
    const real = "198.51.100.7";
    for (const spoof of ["1.2.3.4", "1.2.3.4, 5.6.7.8", "1.2.3.4,5.6.7.8,9.9.9.9"]) {
      expect(clientIp(req({ "x-forwarded-for": `${spoof}, ${real}` }), 1)).toBe(real);
    }
  });

  it("with fewer entries than proxies, uses what there is rather than one shared bucket", () => {
    expect(clientIp(req({ "x-forwarded-for": "198.51.100.7" }), 3)).toBe("198.51.100.7");
  });

  it("ignores forwarding headers entirely when told no proxy is trusted", () => {
    expect(clientIp(req({ "x-forwarded-for": "198.51.100.7", "x-real-ip": "198.51.100.8" }), 0)).toBe("unknown");
  });

  it("falls back to x-real-ip, then 'unknown'", () => {
    expect(clientIp(req({ "x-real-ip": " 198.51.100.8 " }), 1)).toBe("198.51.100.8");
    expect(clientIp(req({}), 1)).toBe("unknown");
    expect(clientIp(req({ "x-forwarded-for": " , ," }), 1)).toBe("unknown");
  });

  it("reads TRUSTED_PROXY_HOPS from the environment, defaulting to one, and ignores junk", () => {
    const prior = process.env.TRUSTED_PROXY_HOPS;
    try {
      const r = req({ "x-forwarded-for": "6.6.6.6, 198.51.100.7, 10.0.0.2" });
      delete process.env.TRUSTED_PROXY_HOPS;
      expect(clientIp(r)).toBe("10.0.0.2"); // default: one proxy
      process.env.TRUSTED_PROXY_HOPS = "2";
      expect(clientIp(r)).toBe("198.51.100.7");
      process.env.TRUSTED_PROXY_HOPS = "0";
      expect(clientIp(r)).toBe("unknown");
      process.env.TRUSTED_PROXY_HOPS = "banana";
      expect(clientIp(r)).toBe("10.0.0.2");
    } finally {
      if (prior === undefined) delete process.env.TRUSTED_PROXY_HOPS;
      else process.env.TRUSTED_PROXY_HOPS = prior;
    }
  });
});
