import { copyFile, readFile, readdir, writeFile } from "node:fs/promises";
import { zipSync } from "fflate";

const root = new URL("../", import.meta.url);
const notices = ["LICENSE", "NOTICE", "THIRD-PARTY-NOTICES"];
const source = [
  ...notices, "README.md", "package.json", "package-lock.json",
  "tsconfig.json", "vite.site.config.ts",
];
for (const directory of ["desktop", "native", "scripts", "site", "site/public", "src", "tools"]) {
  const entries = await readdir(new URL(`${directory}/`, root), { withFileTypes: true });
  source.push(...entries.filter(entry => entry.isFile()).map(entry => `${directory}/${entry.name}`));
}
const files = await Promise.all(source.sort().map(async filename =>
  [filename, await readFile(new URL(filename, root))],
));
const output = new URL("dist/site/", root);
await writeFile(new URL("g3-console-source.zip", output), zipSync(Object.fromEntries(files), { level: 9 }));
await Promise.all(notices.map(filename => copyFile(new URL(filename, root), new URL(filename, output))));
