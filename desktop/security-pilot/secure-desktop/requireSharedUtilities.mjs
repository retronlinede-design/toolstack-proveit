// Keep the expected tokens outside the renderer's Tailwind scan root so the
// guard itself cannot cause missing utility classes to be generated.
export function requireSharedUtilities() {
  return {
    name: "require-shared-application-utilities",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const css = Object.values(bundle).filter(asset => asset.type === "asset" && asset.fileName.endsWith(".css")).map(asset => String(asset.source)).join("\n");
        for (const selector of [".p-3", ".mb-4", ".rounded-lg", ".grid", ".gap-4", ".text-sm", ".bg-amber-950", ".flex", ".w-full"]) {
          if (!css.includes(selector + "{") && !css.includes(selector + " {")) this.error("Missing shared application utility: " + selector);
        }
      },
    },
  };
}
