/**
 * The install commands in the documents run code on the reader's machine, so they must
 * name one exact version of this repository, and nothing that a stranger could publish.
 * An agent chooses a tool, and pays for it, by its description, so that must be true too.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { PACKAGE_VERSION, PAID_ROUTE_MAP, TOOL_DEFINITIONS } from "../src/tools.mjs";
import { allCode, settingsInCode } from "../test-support/helpers.mjs";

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
    const { description } = TOOL_DEFINITIONS.find(({ name }) => name === tool);
    assert.ok(description.startsWith(`[PAID ${price} USDC via x402/MPP] `), description);
    for (const file of ["README.md", "SKILL.md"]) {
      const row = read(file).split("\n").find((line) => line.startsWith(`| \`${tool}\``));
      assert.ok(row?.includes(price), `${file}: ${tool} should cost ${price}`);
    }
  }
});

test("every setting that the code reads is explained in the README and in --help", () => {
  const used = settingsInCode();

  assert.ok(used.has("SOVEREIGN_PAYMENT_HEADER") && used.has("SOVEREIGN_MAX_PRICE_USD"));
  const help = read("bin/cli.mjs");
  const readme = read("README.md");
  for (const name of used) {
    assert.match(help, new RegExp(`^  ${name}\\s`, "m"), `--help does not explain ${name}`);
    assert.ok(readme.includes(`\`${name}\``), `README.md does not explain ${name}`);
  }
});

for (const [what, form, examples] of [
  ["status that a paid tool can return", /(?:outcome\(|\{ status: )"([a-z_]+)"/g, ["settled", "price_unknown"]],
  ["flag that the probe can raise", /riskFlags\.push\(["`](\w+)/g, ["plain_http", "non_402_status_"]],
]) {
  test(`every ${what} is explained in the README`, () => {
    const names = new Set([...allCode().matchAll(form)].map(([, name]) => name));

    for (const example of examples) assert.ok(names.has(example), example);
    const explained = read("README.md").split("\n").filter((line) => line.startsWith("| `")).map((row) => row.split("|")[1]);
    for (const name of names) {
      const start = name.endsWith("_") ? `\`${name}` : `\`${name}\``; // a flag that ends in _ goes on with a number
      assert.ok(explained.some((cell) => cell.includes(start)), `README.md does not explain ${name}`);
    }
  });
}

/** Words that promised more than the tools do. The list of changes may name them. */
const TOO_MUCH = new RegExp(
  [
    "sybil",
    "physical[- ]edge",
    "\\bedge (url )?livecheck",
    "attested",
    "attestation receipt",
    "cryptographic",
    "exact mark",
    "100% on-chain",
    "\\binstant\\b",
    "zero (auth|payment) friction",
    "deterministic",
  ].join("|"),
  "i"
);

for (const [name, text] of [
  ["the README", read("README.md").split("\n## Changes in ")[0]],
  ["the skill file", read("SKILL.md")],
  ["the package file", read("package.json")],
  ["satellite.json", read("satellite.json")],
  ["the code, with the descriptions of the tools", allCode()],
]) {
  test(`${name} promises no more than the tools do`, () => {
    assert.doesNotMatch(text, TOO_MUCH);
  });
}

test("every paid tool says that it only tells its price until it is paid, and no free tool does", () => {
  for (const { name, description } of TOOL_DEFINITIONS) {
    assert.equal(description.endsWith("Without a payment, this tool only tells its live price."), name in PAID_ROUTE_MAP, name);
  }
});

test("the documents say what the signature of an answer shows, and what it doesn't", () => {
  for (const file of ["README.md", "SKILL.md"]) {
    assert.match(read(file), /Ed25519[^\n]*shows that this server gave the answer, not that the answer is right/, file);
  }
});

test("nobody is told that the paid server is always there", () => {
  assert.match(read("README.md").split("\n---\n")[0], /server_unavailable/, "the top of README.md");
  assert.match(read("SKILL.md"), /server_unavailable/);
  assert.match(read("src/mcp_server.mjs"), /instructions:\s*"[^"]*server_unavailable/);
});
