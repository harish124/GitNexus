/**
 * Puts each report on the import it is about: the string literal whose
 * relative specifier resolves to the imported file. Shared by
 * `import-layer-boundary` and `no-static-import-cycle`.
 */

/**
 * Visitors reporting `{ messageId, data }` for each `[imported file, report]`
 * pair on that file's import, or on the first line when none matches.
 */
export function reportAtImports(context, resolve, pairs) {
  const reportsByTarget = new Map();
  for (const [target, report] of pairs) {
    reportsByTarget.set(target, [...(reportsByTarget.get(target) ?? []), report]);
  }
  const reportAll = (where, target) => {
    for (const report of reportsByTarget.get(target) ?? []) context.report({ ...where, ...report });
    reportsByTarget.delete(target);
  };
  const atSpecifier = (node, specifier) => {
    if (typeof specifier === 'string' && specifier.startsWith('.')) {
      reportAll({ node }, resolve(specifier));
    }
  };
  return {
    Literal: (node) => atSpecifier(node, node.value),
    TemplateLiteral: (node) => {
      if (node.expressions.length === 0) atSpecifier(node, node.quasis[0].value.cooked);
    },
    'Program:exit': () => {
      for (const target of [...reportsByTarget.keys()]) {
        reportAll({ loc: { line: 1, column: 0 } }, target);
      }
    },
  };
}
