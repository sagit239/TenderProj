import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { assertPreviewDatabase } from "./lib/preview-guard";

const nextConfig: NextConfig = {
  // Dev only: lets a phone on the home Wi-Fi open the dev server by the computer's local IP
  allowedDevOrigins: ["10.*.*.*", "192.168.*.*", "172.*.*.*"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default async function config(phase: string): Promise<NextConfig> {
  // A Vercel Preview build fails unless it uses the Development database (lib/preview-guard.ts).
  // Production and local builds skip the check.
  if (phase === PHASE_PRODUCTION_BUILD) await assertPreviewDatabase();
  return nextConfig;
}
