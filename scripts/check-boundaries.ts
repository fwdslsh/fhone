import ts from 'typescript';
import { isBuiltin } from 'node:module';
import { resolve, sep } from 'node:path';

const roots = [resolve('packages/web'), resolve('packages/protocol')];
let failures = 0;
function report(path: string, source: ts.SourceFile, node: ts.Node, message: string) {
  const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  console.error(`${path}:${line}: ${message}`);
  failures++;
}

for (const directory of ['packages/web', 'packages/protocol']) {
  for await (const path of new Bun.Glob(`${directory}/**/*.{ts,js,mjs,svelte}`).scan('.')) {
    if (/(?:^|\/)(?:node_modules|dist)\//.test(path) || /vite\.config\./.test(path)) continue;
    let contents = await Bun.file(path).text();
    if (path.endsWith('.svelte')) contents = [...contents.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1]).join('\n');
    const source = ts.createSourceFile(path, contents, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    function check(node: ts.Node) {
      let module: ts.Node | undefined;
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) module = node.moduleSpecifier;
      if (ts.isExternalModuleReference(node)) module = node.expression;
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) module = node.argument.literal;
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
        module = node.arguments[0];
        if (!module || !ts.isStringLiteralLike(module)) report(path, source, node, 'Use a static module specifier in shared code');
      }
      if (module && ts.isStringLiteralLike(module)) {
        const specifier = module.text;
        const outside = specifier.startsWith('.') && !roots.some((root) =>
          resolve(path, '..', specifier).startsWith(root + sep));
        if (outside || isBuiltin(specifier) || /^(?:node:|bun(?::|-types|\/|$)|qt(?:[.:/]|$)|kde(?:[.:/]|$)|@kde\/|@qt\/|@assistant\/gateway|org\.kde\.)/i.test(specifier)) {
          report(path, source, module, `Host-specific import ${specifier}`);
        }
      }
      ts.forEachChild(node, check);
    }
    check(source);
  }
}
if (failures) process.exitCode = 1;
