// Checks what the Paseo registry checks first: the manifest, its icon and media files, the overview.
import { existsSync, readFileSync } from "node:fs";

const fail = (message) => {
  console.error(`paseo-plugin.json: ${message}`);
  process.exitCode = 1;
};
const manifest = JSON.parse(readFileSync("paseo-plugin.json", "utf8"));
for (const key of ["id", "name", "description"]) if (!manifest[key]) fail(`missing "${key}"`);
if (manifest.icon && (!/\.png$/i.test(manifest.icon) || !existsSync(manifest.icon))) fail(`icon ${manifest.icon} must be an existing PNG`);
for (const item of manifest.media ?? []) {
  if (/^https:\/\//.test(item)) continue;
  if (!/\.(png|jpe?g|webp|gif|mp4|webm)$/i.test(item)) fail(`media ${item}: unsupported type`);
  else if (!existsSync(item)) fail(`media ${item} not found`);
}
const overview = readFileSync("OVERVIEW.md", "utf8");
if (/paseo plugin (add|install)|npm (install|i) /.test(overview)) fail("OVERVIEW.md must not contain install commands");
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
for (const file of ["paseo-plugin.json", "OVERVIEW.md", "index.server.ts", "index.client.tsx"]) {
  if (!pkg.files.includes(file)) fail(`package.json "files" lacks ${file}`);
}
if (!process.exitCode) console.log(`paseo-plugin.json OK (${manifest.id}, ${(manifest.media ?? []).length} media)`);
