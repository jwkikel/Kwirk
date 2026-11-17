import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  // Native modules must stay external to the server bundle.
  serverExternalPackages: ["sharp", "@node-rs/argon2"],
  // Enables forbidden() / unauthorized() so protected pages can return a real 403.
  experimental: { authInterrupts: true },
};

export default config;
