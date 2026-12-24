/**
 * Puts each report on the import it is about: the string literal whose
 * relative specifier resolves to the imported file, or the `import()` whose
 * target is computed. Shared by `import-layer-boundary` and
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
  const atSpecifier = (node, specifier) => {
    if (typeof specifier === 'string' && specifier.startsWith('.')) {
      reportAll({ node }, graph.resolve(specifier));
    }
  };
  return {
    Literal: (node) => atSpecifier(node, node.value),
    TemplateLiteral: (node) => {
      if (node.expressions.length === 0) atSpecifier(node, node.quasis[0].value.cooked);
    },
    ImportExpression: (node) => {
      if (!isStaticString(node.source)) reportAll({ node }, graph.computedImport);
    },
    'Program:exit': () => {
      for (const key of [...reportsByKey.keys()]) reportAll({ loc: { line: 1, column: 0 } }, key);
    },
  };
}
