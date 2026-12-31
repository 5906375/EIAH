import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/runProcessor.ts"],
  outDir: "dist",
  format: ["esm"],
  target: "node22",
  sourcemap: true,
  clean: true,
  splitting: false,
  bundle: true,
  shims: false,
  dts: false,
  noExternal: ["@eiah/providers", "@repo/mcp-runner"],
});
