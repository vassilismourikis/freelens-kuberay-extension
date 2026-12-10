import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const { name, version } = JSON.parse(await readFile("package.json", "utf8"));
const filename = name + "-" + version + ".tgz";
const digest = createHash("sha256")
  .update(await readFile(filename))
  .digest("hex");
await writeFile(filename + ".sha256", digest + "  " + filename + "\n");
