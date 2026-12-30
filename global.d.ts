// TypeScript 6 and 7 check imports that only have side effects, such as
// `import "./globals.css"`. Next.js 16.1 declares types for CSS modules only.
declare module "*.css";
