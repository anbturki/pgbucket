import { copyFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import source from "../package.json";

const CLIENT = resolve(import.meta.dir, "..");
const STAGE = resolve(CLIENT, "out");

const COPIED = [
  { from: "../LICENSE", to: "LICENSE" },
  { from: "../NOTICE", to: "NOTICE" },
  {
    from: "../licenses/supabase-storage.LICENSE",
    to: "licenses/supabase-storage.LICENSE",
  },
  { from: "README.md", to: "README.md" },
] as const;

/** The workspace runs the client's source; the published package runs its build. */
const manifest = {
  name: source.name,
  version: source.version,
  description: source.description,
  license: source.license,
  repository: source.repository,
  homepage: source.homepage,
  bugs: source.bugs,
  type: source.type,
  sideEffects: false,
  engines: source.engines,
  exports: {
    ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
  },
  files: ["dist", "licenses", "NOTICE"],
};

await mkdir(resolve(STAGE, "licenses"), { recursive: true });
for (const { from, to } of COPIED) {
  await copyFile(resolve(CLIENT, from), resolve(STAGE, to));
}
await Bun.write(
  resolve(STAGE, "package.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
