import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["postgres", "@electric-sql/pglite", "bcryptjs"],
  poweredByHeader: false,
};

export default nextConfig;
