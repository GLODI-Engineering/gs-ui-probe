#!/usr/bin/env node
// The README's API reference is generated from the code it describes (glodi-docs audit of
// 2026-12-11, recommendation 1; gs-ui-probe#51).
//
// The hand-kept tables had already fallen behind `src/index.ts`: `pointOf`, `position`,
// `DragOptions.button`, the 40 ms drag defaults and five exports were missing. So the three
// tables are written from the TypeScript compiler's own view of the public surface, and from the
// TSDoc on each symbol (the same text an editor shows a consumer from `dist/*.d.ts`):
//
//   generated:exports        every export of src/index.ts, its kind and its TSDoc summary;
//   generated:probe-members  every public member of `Probe`, with its parameters;
//   generated:options        every field of ProbeOptions, ClickOptions and DragOptions.
//
// Each is written only between its markers in README.md, so the prose around it stays
// hand-written. A symbol with no TSDoc summary is an error, not an empty cell: the summary is the
// documentation, and an undocumented export is exactly what the old tables let through.
//
//   node scripts/gen-api-reference.mjs           rewrite README.md
//   node scripts/gen-api-reference.mjs --check   fail, printing the difference, if README.md
//                                                is not what this would write (scripts/gates.sh)
//
// Deterministic: the order is fixed by kind then name, and no date or path is written.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readmePath = join(root, "README.md");
const entry = join(root, "src", "index.ts");
const check = process.argv.includes("--check");
const self = "scripts/gen-api-reference.mjs";

const errors = [];

const program = ts.createProgram([entry], {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  strict: true,
  noEmit: true,
  types: [],
});
const checker = program.getTypeChecker();
const source = program.getSourceFile(entry);
if (!source) {
  console.error(`${self}: cannot read src/index.ts`);
  process.exit(1);
}
const moduleSymbol = checker.getSymbolAtLocation(source);
if (!moduleSymbol) {
  console.error(`${self}: src/index.ts is not a module`);
  process.exit(1);
}

/** The first paragraph of a symbol's TSDoc, on one line, safe inside a table cell. */
function summary(symbol, label) {
  const text = ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim();
  const first = text.split(/\n\s*\n/)[0].replace(/\s+/g, " ").trim();
  if (!first) {
    errors.push(`${label} has no TSDoc summary: add a /** ... */ block to it in src/`);
    return "";
  }
  return first.replace(/\|/g, "\\|");
}

function resolved(symbol) {
  return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

function kindOf(symbol) {
  const f = symbol.flags;
  if (f & ts.SymbolFlags.Class) {
    const type = checker.getDeclaredTypeOfSymbol(symbol);
    const isError = checker.getBaseTypes(type).some(function walk(base) {
      if (base.symbol?.name === "Error") return true;
      return base.isClassOrInterface() && checker.getBaseTypes(base).some(walk);
    });
    return isError ? "error class" : "class";
  }
  if (f & ts.SymbolFlags.Function) return "function";
  if (f & ts.SymbolFlags.Variable) return "constant";
  if (f & ts.SymbolFlags.Interface) return "interface";
  if (f & ts.SymbolFlags.TypeAlias) return "type";
  return "other";
}

const kindOrder = ["class", "error class", "function", "constant", "interface", "type", "other"];

function exportsTable() {
  const rows = checker.getExportsOfModule(moduleSymbol).map((exported) => {
    const symbol = resolved(exported);
    const kind = kindOf(symbol);
    return { name: exported.name, kind, text: summary(symbol, `export ${exported.name}`) };
  });
  rows.sort(
    (a, b) =>
      kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) || a.name.localeCompare(b.name, "en"),
  );
  return [
    "| export | kind | what it is |",
    "| --- | --- | --- |",
    ...rows.map((r) => `| \`${r.name}\` | ${r.kind} | ${r.text} |`),
  ];
}

function exportedSymbol(name) {
  const found = checker.getExportsOfModule(moduleSymbol).find((s) => s.name === name);
  if (!found) {
    errors.push(`src/index.ts no longer exports ${name}, which this generator documents`);
    return undefined;
  }
  return resolved(found);
}

function isPublic(decl) {
  const flags = ts.getCombinedModifierFlags(decl);
  if (flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) return false;
  if (decl.name && ts.isPrivateIdentifier(decl.name)) return false;
  return true;
}

function parameters(decl) {
  return decl.parameters
    .map((p) => {
      const name = p.name.getText();
      const optional = p.questionToken || p.initializer ? "?" : "";
      return `${name}${optional}`;
    })
    .join(", ");
}

function membersTable() {
  const probe = exportedSymbol("Probe");
  if (!probe) return [];
  const rows = [];
  for (const decl of probe.declarations[0].members) {
    if (!decl.name || !isPublic(decl)) continue;
    if (ts.isConstructorDeclaration(decl)) continue;
    const symbol = checker.getSymbolAtLocation(decl.name);
    if (!symbol) continue;
    const name = decl.name.getText();
    let shown;
    if (ts.isMethodDeclaration(decl)) shown = `${name}(${parameters(decl)})`;
    else if (ts.isGetAccessorDeclaration(decl)) shown = `${name}`;
    else if (ts.isPropertyDeclaration(decl)) shown = `${name}`;
    else continue;
    // An overloaded method would appear once per signature; keep the first.
    if (rows.some((r) => r.shown === shown)) continue;
    rows.push({ shown, text: summary(symbol, `Probe.${name}`) });
  }
  return [
    "| member | what it does |",
    "| --- | --- |",
    ...rows.map((r) => `| \`${r.shown}\` | ${r.text} |`),
  ];
}

function optionsTable() {
  const lines = ["| option | type | what it does |", "| --- | --- | --- |"];
  for (const name of ["ProbeOptions", "ClickOptions", "DragOptions"]) {
    const iface = exportedSymbol(name);
    if (!iface) continue;
    for (const member of iface.declarations[0].members) {
      if (!ts.isPropertySignature(member) || !member.name) continue;
      const symbol = checker.getSymbolAtLocation(member.name);
      if (!symbol) continue;
      const field = member.name.getText();
      const type = (member.type?.getText() ?? "unknown").replace(/\s+/g, " ").replace(/\|/g, "\\|");
      lines.push(`| \`${name}.${field}\` | \`${type}\` | ${summary(symbol, `${name}.${field}`)} |`);
    }
  }
  return lines;
}

const sections = {
  exports: exportsTable(),
  "probe-members": membersTable(),
  options: optionsTable(),
};

if (errors.length) {
  for (const e of errors) console.error(`${self}: ${e}`);
  process.exit(1);
}

const before = readFileSync(readmePath, "utf8");
let after = before;
for (const [name, body] of Object.entries(sections)) {
  const open = `<!-- generated:${name} (${self}) -- do not edit by hand -->`;
  const close = `<!-- /generated:${name} -->`;
  const start = after.indexOf(open);
  const end = after.indexOf(close);
  if (start < 0 || end < start || after.indexOf(open, start + 1) >= 0) {
    console.error(`${self}: README.md must hold exactly one pair of markers:\n  ${open}\n  ${close}`);
    process.exit(1);
  }
  after = `${after.slice(0, start + open.length)}\n${body.join("\n")}\n${after.slice(end)}`;
}

if (!check) {
  if (after !== before) writeFileSync(readmePath, after);
  console.log(after === before ? "README.md API reference already current" : "README.md API reference rewritten");
  process.exit(0);
}

if (after === before) {
  console.log("README.md API reference matches src/index.ts and its TSDoc");
  process.exit(0);
}

const a = before.split("\n");
const b = after.split("\n");
console.error("README.md's API reference differs from what src/ generates:");
const n = Math.max(a.length, b.length);
let shown = 0;
for (let i = 0; i < n && shown < 40; i++) {
  if (a[i] !== b[i]) {
    if (a[i] !== undefined) console.error(`  README.md:${i + 1} - ${a[i]}`);
    if (b[i] !== undefined) console.error(`  README.md:${i + 1} + ${b[i]}`);
    shown++;
  }
}
console.error(`Run: node ${self}   (and commit README.md; never edit between the markers by hand)`);
process.exit(1);
