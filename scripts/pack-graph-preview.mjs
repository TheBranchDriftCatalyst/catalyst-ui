// Pack the graph entry points and their dependencies from the normal library build.
// Run the library build first. The preview has the same import paths as the published package.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = resolve(root, "dist/packages");
const dist = resolve(root, "dist/lib");
const {
  name,
  version,
  exports: publicExports,
  dependencies,
  peerDependencies,
} = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const components = ["GraphTour", "GraphNodeCard", "Readout", "SectionHead"];
const exports = Object.fromEntries(
  Object.entries(publicExports).filter(([key]) => key.startsWith("./graph/"))
);
for (const component of components) {
  exports[`./components/${component}`] = Object.fromEntries(
    Object.entries(publicExports["./components/*"]).map(([condition, path]) => [
      condition,
      path.replace("*", component),
    ])
  );
}

const files = new Map();
const externalDependencies = {};
const externalPeers = {};

function include(path) {
  if (files.has(path)) return;
  const sourcePath = relative(dist, path);
  if (
    sourcePath.startsWith("..") ||
    isAbsolute(sourcePath) ||
    sourcePath.split(/[\\/]+/).some(part => ["fixtures", "__tests__", "tests"].includes(part)) ||
    /\.(?:test|spec|stories)\./.test(sourcePath)
  ) {
    throw new Error(`Graph preview includes a path outside the library surface: ${sourcePath}`);
  }
  const contents = readFileSync(path, "utf8").replace(/^\/\/# sourceMappingURL=.*\n?/gm, "");
  files.set(path, contents);
  if (path.endsWith(".css")) return;

  const declaration = path.endsWith(".d.ts");
  const imports = ts.preProcessFile(contents, true, !declaration).importedFiles;
  for (const { fileName } of imports) {
    if (fileName.startsWith(".")) {
      const imported = resolve(dirname(path), fileName);
      const candidates = declaration
        ? [
            imported.replace(/\.[cm]?[jt]sx?$/, ".d.ts"),
            `${imported}.d.ts`,
            join(imported, "index.d.ts"),
          ]
        : [imported];
      const existing = candidates.find(candidate =>
        statSync(candidate, { throwIfNoEntry: false })?.isFile()
      );
      if (!existing) {
        throw new Error(`Could not resolve ${fileName} imported by ${sourcePath}`);
      }
      include(existing);
    } else {
      const key = fileName
        .split("/")
        .slice(0, fileName.startsWith("@") ? 2 : 1)
        .join("/");
      if (peerDependencies[key]) externalPeers[key] = peerDependencies[key];
      else if (dependencies[key]) externalDependencies[key] = dependencies[key];
      else throw new Error(`Undeclared package ${key} imported by ${sourcePath}`);
    }
  }
}

for (const entry of Object.values(exports)) {
  for (const path of typeof entry === "string" ? [entry] : Object.values(entry)) {
    const asset = resolve(root, path);
    if (!statSync(asset, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Missing ${path}. Run yarn build before packing the graph preview.`);
    }
    include(asset);
  }
}

const staging = mkdtempSync(join(tmpdir(), "catalyst-ui-graph-"));
try {
  for (const [source, contents] of files) {
    const destination = join(staging, relative(root, source));
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, contents);
  }
  writeFileSync(
    join(staging, "package.json"),
    JSON.stringify(
      {
        name,
        version: `${version}-graph-preview.3`,
        private: true,
        type: "module",
        exports,
        sideEffects: ["**/*.css"],
        dependencies: externalDependencies,
        peerDependencies: externalPeers,
        peerDependenciesMeta: Object.fromEntries(
          Object.keys(externalPeers).map(peer => [peer, { optional: true }])
        ),
      },
      null,
      2
    ) + "\n"
  );

  mkdirSync(output, { recursive: true });
  const result = spawnSync(
    "npm",
    ["pack", "--json", "--ignore-scripts", "--pack-destination", output],
    {
      cwd: staging,
      encoding: "utf8",
    }
  );
  if (result.status !== 0) {
    throw new Error(result.stderr || result.error?.message || "npm pack failed");
  }
  const [{ filename }] = JSON.parse(result.stdout);
  const artifact = join(output, "catalyst-ui-graph.tgz");
  renameSync(join(output, filename), artifact);
  console.log(relative(root, artifact));
} finally {
  rmSync(staging, { recursive: true, force: true });
}
