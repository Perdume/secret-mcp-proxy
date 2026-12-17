import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: "./wrangler.jsonc" },
			// Tests set the operator's details themselves; the deployed values in wrangler.jsonc don't leak in.
			miniflare: { bindings: { OPERATOR_NAME: "", CONTACT: "" } },
		}),
	],
});
