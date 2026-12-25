/**
 * The install commands in the documents run code on the reader's machine, so they must
 * name one exact version of this repository, and nothing that a stranger could publish.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { PACKAGE_VERSION, PAID_ROUTE_MAP } from "../src/tools.mjs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const DOCUMENTS = ["README.md", "SKILL.md", "bin/cli.mjs"];
const PACKAGE = "github:ari-OCTOPUS/sovereign-oracle-mcp";

for (const file of DOCUMENTS) {
  test(`${file}: every install command names this version`, () => {
    const references = read(file).match(/github:ari-OCTOPUS\/sovereign-oracle-mcp[^\s"'`\]]*/g);

    assert.ok(references?.length, `${file} no longer says how to install`);
    for (const reference of references) {
      assert.equal(reference, `${PACKAGE}#v${PACKAGE_VERSION}`);
    }
  });

  test(`${file}: every install command also works with npm 12`, () => {
    // Since version 12, npm fetches a package from Git only when the command allows it.
    // The narrower --allow-git=root fails with npx in npm 11.10 to 11.12.
    const commands = read(file).split("\n").filter((line) => line.includes(PACKAGE) && /-y\b/.test(line));

    assert.ok(commands.length);
    for (const command of commands) {
      assert.match(command, /--allow-git=all["',\s]+github:/, command);
    }
  });

  test(`${file}: no command runs the package name from the npm registry`, () => {
    // Nobody has registered the name there, so anybody could publish code under it.
    const commands = read(file).match(/\b(npx|npm (exec|install|i)|bunx|pnpm dlx)\b.*/g) ?? [];

    for (const command of commands) {
      assert.doesNotMatch(command, /(^|[\s"])sovereign-oracle-mcp/, command);
    }
  });
}

test("the version is the same in the code, the package file and the skill file", () => {
  assert.equal(JSON.parse(read("package.json")).version, PACKAGE_VERSION);
  assert.match(read("SKILL.md"), new RegExp(`^version: ${PACKAGE_VERSION.replaceAll(".", "\\.")}$`, "m"));
});

test("the listed prices are the same in the code and the documents", () => {
  for (const [tool, { listedPriceUsd }] of Object.entries(PAID_ROUTE_MAP)) {
    const price = `$${listedPriceUsd.toFixed(3)}`;
    for (const file of ["README.md", "SKILL.md"]) {
      const row = read(file).split("\n").find((line) => line.startsWith(`| \`${tool}\``));
      assert.ok(row?.includes(price), `${file}: ${tool} should cost ${price}`);
    }
  }
});

test("every setting that the code reads is explained in the README and in --help", () => {
  const used = new Set();
  for (const file of ["src/tools.mjs", "src/payments.mjs", "src/host.mjs", "src/mcp_server.mjs", "bin/cli.mjs"]) {
    for (const [, name] of read(file).matchAll(/process\.env\.([A-Z_]+)/g)) used.add(name);
    for (const [, name] of read(file).matchAll(/variable: "([A-Z_]+)"/g)) used.add(name);
  }

  assert.ok(used.has("SOVEREIGN_PAYMENT_HEADER") && used.has("SOVEREIGN_MAX_PRICE_USD"));
  const help = read("bin/cli.mjs");
  const readme = read("README.md");
  for (const name of used) {
    assert.match(help, new RegExp(`^  ${name}\\s`, "m"), `--help does not explain ${name}`);
    assert.ok(readme.includes(`\`${name}\``), `README.md does not explain ${name}`);
  }
});

test("every status that a paid tool can return is explained in the README", () => {
  const code = read("src/tools.mjs");
  const statuses = new Set(
    [/outcome\("([a-z_]+)"/g, /\{ status: "([a-z_]+)"/g].flatMap((form) => [...code.matchAll(form)].map(([, name]) => name))
  );

  assert.ok(statuses.has("settled") && statuses.has("price_unknown"));
  const table = read("README.md").split("\n").filter((line) => line.startsWith("| `"));
  for (const status of statuses) {
    assert.ok(table.some((row) => row.split("|")[1].includes(`\`${status}\``)), `README.md does not explain ${status}`);
  }
});

test("nobody is told that the paid server is always there", () => {
  assert.match(read("README.md").split("\n---\n")[0], /server_unavailable/, "the top of README.md");
  assert.match(read("SKILL.md"), /server_unavailable/);
  assert.match(read("src/mcp_server.mjs"), /instructions:\s*"[^"]*server_unavailable/);
});
