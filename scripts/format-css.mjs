// Lay out short rules on one line, keeping selector, value and comment text intact.
import { readFile, readdir, writeFile } from "node:fs/promises";
import postcss from "postcss";

function layout(block, indent = "") {
  const { nodes } = block;
  const root = block.type === "root";
  const pad = root ? "" : indent + "  ";
  let width = 0;
  for (const node of nodes) {
    const gap = /\n\s*\n/.test(node.raws.before) ? "\n\n" : "\n";
    node.raws.before = root && node === block.first ? "" : gap + pad;
    if (node.nodes) layout(node, pad);
    if (node.type !== "decl") {
      width = 0;
      continue;
    }
    node.raws.between = ": ";
    const length = node.toString().length + 1;
    if (width && width + length + 1 <= 150 && gap === "\n") {
      node.raws.before = " ";
      width += length + 1;
    } else width = pad.length + length;
  }
  block.raws.after = root ? "\n" : "\n" + indent;
  if (root) return;
  block.raws.between = " ";
  block.raws.semicolon = true;
  if (!nodes.length || !nodes.every(node => node.type === "decl")) return;
  if (indent.length + block.toString().replace(/\n */g, " ").length <= 150) {
    for (const node of nodes) node.raws.before = " ";
    block.raws.after = " ";
  }
}

for (const name of await readdir("app")) {
  if (!name.endsWith(".css")) continue;
  const file = "app/" + name;
  const source = await readFile(file, "utf8");
  const root = postcss.parse(source, { from: file });
  layout(root);
  if (source === root.toString()) continue;
  if (process.argv.includes("--write")) await writeFile(file, root.toString());
  else {
    console.error("Run npm run format to format " + file);
    process.exitCode = 1;
  }
}
