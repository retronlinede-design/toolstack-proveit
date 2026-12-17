// Canonical Vite module IDs on every platform, including Windows. A native
// fileURLToPath result can contain backslashes while Vite's normal resolver
// uses forward slashes. Different IDs must never create two session stores.
const canonical = value => String(value).replaceAll("\\", "/");
export function desktopPlatform({runtimePath, repositoryPath, srcRoot}) {
  const runtime = canonical(runtimePath);
  const repository = canonical(repositoryPath);
  const root = canonical(srcRoot).replace(/\/$/,"") + "/";
  const fullRoot = runtime.slice(0,runtime.lastIndexOf("/")+1);
  return {
    name:"encrypted-desktop-platform",
    enforce:"pre",
    resolveId(source, importer) {
      const from = importer ? canonical(importer) : "";
      const specifier = canonical(source);
      if (specifier === runtime) return runtime;
      if (specifier === repository) return repository;
      if (from.startsWith(fullRoot) && specifier === "./runtime.js") return runtime;
      if (from.startsWith(fullRoot) && specifier === "./repository.js") return repository;
      if (from.startsWith(root)) {
        if (/(^|\/)workspaceRepository\.js$/.test(specifier)) return repository;
        if (/(^|\/)platform\/runtime\.js$/.test(specifier)) return runtime;
      }
    },
    generateBundle() {
      const ids = [...this.getModuleIds()];
      for (const id of ids) {
        const path = canonical(id);
        if (/\/src\/(db\.js|storage\.js|workspaceRepository\.js|platform\/runtime\.js)$/.test(path) || path.includes("/node_modules/idb/")) this.error("Browser persistence entered desktop bundle: " + id);
      }
      // Check raw IDs, not just normalized ones: duplicates with different
      // slash styles must abort the build rather than split session state.
      const runtimeModules = ids.filter(id => canonical(id) === runtime);
      if (runtimeModules.length !== 1 || runtimeModules[0] !== runtime) this.error("Desktop build requires exactly one canonical runtime module.");
    },
  };
}
