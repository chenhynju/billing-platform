/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  distDir: process.env.NEXT_BUILD_DIR || '.next',
  // Docker 部署用：产物自带 node_modules 裁剪，next start 免装依赖
  output: process.env.NEXT_LOCAL_BUILD === 'true' ? undefined : 'standalone',
};
module.exports = nextConfig;
