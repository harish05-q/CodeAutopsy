if (process.env.VERCEL_ENV === "production") {
  let api;
  try {
    api = new URL(process.env.NEXT_PUBLIC_API_BASE);
  } catch {
    throw new Error("Set NEXT_PUBLIC_API_BASE to the public HTTPS backend URL ending in /api/v1.");
  }
  if (
    api.protocol !== "https:" || api.username || api.password || api.search || api.hash ||
    api.pathname !== "/api/v1" || ["localhost", "127.0.0.1", "[::1]"].includes(api.hostname)
  ) {
    throw new Error("NEXT_PUBLIC_API_BASE must be a public HTTPS URL ending in /api/v1, with no credentials.");
  }
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
};

export default nextConfig;
