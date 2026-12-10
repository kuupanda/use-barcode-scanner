import { defineConfig } from "tsup";

export default defineConfig({
	entry: ["src/index.ts"],
	format: ["esm", "cjs"],
	dts: true,
	sourcemap: true,
	clean: true,
	platform: "browser",
	splitting: false,
	external: ["react", "react-dom"],
	// zbar ships its wasm inlined for the "zbar-inlined" condition, so the bundle needs no extra asset.
	noExternal: ["@undecaf/zbar-wasm"],
	esbuildOptions(options) {
		options.conditions = ["zbar-inlined", "browser", "import", "module"];
	},
	banner: {
		// preserved for each output — both hooks touch the DOM directly and
		// must not be evaluated as a React Server Component.
		js: '"use client";',
	},
});
