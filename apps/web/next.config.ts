import type { NextConfig } from "next";

const serverUrl = process.env.SERVER_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  // @relay/shared ships raw TypeScript; tell Next to compile it like our own code.
  transpilePackages: ["@relay/shared"],

  // The browser calls /api/auth/login on localhost:3000 and Next forwards it to the Node
  // server on :4000. To the browser, the API is SAME-ORIGIN: no CORS setup, and the auth
  // cookies belong to localhost:3000. (In Phase 7, Nginx takes over this job.)
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${serverUrl}/:path*` }];
  },
};

export default nextConfig;
