import { build } from "vite";

await build({
  configFile: false, publicDir: false, oxc: { jsx: { runtime: "automatic" } }, logLevel: "error",
  resolve: { alias: { "@": process.cwd() } },
  define: { "process.env.NEXT_PUBLIC_HONE_DOCUMENT_REVIEW": JSON.stringify("1") },
  build: { outDir: process.argv[2], rolldownOptions: { input: "scripts/document-review/fixture.jsx", output: { entryFileNames: "fixture.js" } } },
});
