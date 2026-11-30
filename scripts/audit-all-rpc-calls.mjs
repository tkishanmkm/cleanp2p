import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const root = path.resolve('src');
const outputPath = path.resolve('docs/audits/wayones-rpc-caller-ast-20261129.json');
const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) files.push(full);
  }
}
walk(root);
const grouped = new Map();
const dynamic = [];
let callOccurrences = 0;
for (const file of files) {
  const sourceText = fs.readFileSync(file, 'utf8');
  const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true,
    /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.jsx$/.test(file) ? ts.ScriptKind.JSX : ts.ScriptKind.TS);
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'rpc') {
      callOccurrences += 1;
      const first = node.arguments[0];
      const second = node.arguments[1];
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      const argKeys = second && ts.isObjectLiteralExpression(second)
        ? second.properties.filter(ts.isPropertyAssignment).map(p => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || ts.isNumericLiteral(p.name)) ? p.name.text : null).filter(Boolean)
        : [];
      const caller = { name: ts.isStringLiteralLike(first) ? first.text : null,
        file: path.relative(process.cwd(), file).replaceAll('\\', '/'), line, argKeys };
      if (ts.isStringLiteralLike(first)) {
        const list = grouped.get(first.text) || [];
        list.push(caller);
        grouped.set(first.text, list);
      } else dynamic.push({ ...caller, expression: first?.getText(source) ?? null });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
const names = [...grouped.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([name, callers]) => ({ name, occurrences: callers.length, callers }));
const report = { generatedAt: new Date().toISOString(), filesScanned: files.length, callOccurrences,
  uniqueNames: names.length, dynamicCalls: dynamic.length, names, dynamic };
fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ filesScanned: report.filesScanned, callOccurrences, uniqueNames: names.length,
  dynamicCalls: dynamic.length, legacyWalletIndexCalls: names.find(x => x.name === 'assign_missing_profile_wallet_indexes')?.occurrences ?? 0,
  output: path.relative(process.cwd(), outputPath) }, null, 2));
