/**
 * Puts each report on the import it is about: the import specifier that
 * resolves to the imported file, or the `import()` whose target is computed. Shared by `import-layer-boundary` and
 * `no-static-import-cycle`.
 */

const isStaticString = (node) =>
  (node.type === 'Literal' && typeof node.value === 'string') ||
  (node.type === 'TemplateLiteral' && node.expressions.length === 0);

/**
 * Visitors reporting `{ messageId, data }` for each `[key, report]` pair on
 * the import that `graph.resolve` maps to that key (an imported file, or an
 * unresolved specifier), and on a computed `import()` for
 * `graph.computedImport`; on the first line when nothing matches.
 */
export function reportAtImports(context, graph, pairs) {
  const reportsByKey = new Map();
  for (const [key, report] of pairs) {
    reportsByKey.set(key, [...(reportsByKey.get(key) ?? []), report]);
  }
  const reportAll = (where, key) => {
    for (const report of reportsByKey.get(key) ?? []) context.report({ ...where, ...report });
    reportsByKey.delete(key);
  };
  // Only import specifiers: an ordinary string that looks like a path must not take the report.
  const atSource = (source) => {
    if (!source) return;
    if (!isStaticString(source)) {
      reportAll({ node: source }, graph.computedImport);
      return;
    }
    const specifier = source.type === 'Literal' ? source.value : source.quasis[0].value.cooked;
    if (specifier.startsWith('.')) reportAll({ node: source }, graph.resolve(specifier));
  };
  return {
    ImportDeclaration: (node) => atSource(node.source),
    ExportNamedDeclaration: (node) => atSource(node.source),
    ExportAllDeclaration: (node) => atSource(node.source),
    ImportExpression: (node) => atSource(node.source),
    TSImportEqualsDeclaration: (node) => {
      if (node.moduleReference.type === 'TSExternalModuleReference') {
        atSource(node.moduleReference.expression);
      }
    },
    // `import('./x.js').T` in a type; older parsers name the literal `argument`.
    TSImportType: (node) => atSource(node.source ?? node.argument?.literal),
    'Program:exit': () => {
      for (const key of [...reportsByKey.keys()]) reportAll({ loc: { line: 1, column: 0 } }, key);
    },
  };
}
