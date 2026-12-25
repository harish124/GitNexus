/**
 * Puts each report on the import it is about: the import specifier that
 * resolves to the imported file, or the `import()` whose target is computed. Shared by `import-layer-boundary` and
 * `no-static-import-cycle`.
 */

/** Compile-time string from a literal, template without holes, or `+` chain, as the scanner reads it. */
function staticString(node) {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0].value.cooked ?? node.quasis[0].value.raw;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = staticString(node.left);
    const right = staticString(node.right);
    if (left !== undefined && right !== undefined) return left + right;
  }
  return undefined;
}

/**
 * A function body that runs after module load: any function except one called
 * on the spot. Same test as `collectRawImports` in the scanner.
 */
const runsLater = (node) =>
  ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type) &&
  !(node.parent?.type === 'CallExpression' && node.parent.callee === node);

const DECLARATION_FILE = /\.d\.[mc]?ts$/;

/** `import type`, or a braced list whose every specifier is a type, as the scanner reads it. */
const typeOnly = (kind, specifiers, isType) =>
  kind === 'type' || (specifiers.length > 0 && specifiers.every(isType));

/**
 * Visitors reporting `{ messageId, data, kind?, perImport? }` for each
 * `[key, report]` pair on every import that `graph.resolve` maps to that key
 * (an imported file, or an unresolved specifier), and on a computed `import()`
 * for `graph.computedImport`. A report with a `kind` goes only on imports of
 * that kind. A `perImport` report takes one import: equal ones go one per
 * matching import, in order. Whatever is left goes on the first line.
 */
export function reportAtImports(context, graph, pairs) {
  const reportsByKey = new Map();
  for (const [key, report] of pairs) {
    reportsByKey.set(key, [...(reportsByKey.get(key) ?? []), report]);
  }
  // A `silent` report takes its import without reporting it: a baseline-accepted one.
  const emit = (where, { kind, perImport, silent, placed, ...report }) => {
    if (!silent) context.report({ ...where, ...report });
  };
  const reportAt = (node, key, kind) => {
    const left = [];
    const seen = new Set();
    for (const report of reportsByKey.get(key) ?? []) {
      const id = JSON.stringify([report.messageId, report.data]);
      if (seen.has(id) || (report.kind && report.kind !== kind)) {
        left.push(report);
        continue;
      }
      seen.add(id);
      emit({ node }, report);
      if (!report.perImport) left.push({ ...report, placed: true });
    }
    if (left.length > 0) reportsByKey.set(key, left);
    else reportsByKey.delete(key);
  };
  // Only import specifiers: an ordinary string that looks like a path must not take the report.
  const atSource = (source, kind, commonJs) => {
    if (!source) return;
    const specifier = staticString(source);
    if (specifier === undefined) {
      reportAt(source, graph.computedImport, kind);
      return;
    }
    // A declaration file emits nothing, so the scanner reads all its imports as type-only.
    const effective = DECLARATION_FILE.test(graph.file) ? 'type-only' : kind;
    if (specifier.startsWith('.')) reportAt(source, graph.resolve(specifier, commonJs), effective);
  };
  const declarationKind = (kind, specifiers, isType) =>
    typeOnly(kind, specifiers, isType) ? 'type-only' : 'static';
  return {
    ImportDeclaration: (node) =>
      atSource(
        node.source,
        declarationKind(node.importKind, node.specifiers, (s) => s.importKind === 'type'),
      ),
    ExportNamedDeclaration: (node) =>
      atSource(
        node.source,
        declarationKind(node.exportKind, node.specifiers, (s) => s.exportKind === 'type'),
      ),
    ExportAllDeclaration: (node) => atSource(node.source, declarationKind(node.exportKind, [])),
    // ESM resolution even in a .cts file. Inside an `await` at load time it orders initialization, as the scanner reads it.
    ImportExpression: (node) => {
      const ancestors = context.sourceCode.getAncestors(node);
      const atLoad =
        ancestors.some((a) => a.type === 'AwaitExpression') && !ancestors.some(runsLater);
      atSource(node.source, atLoad ? 'static' : 'deferred', false);
    },
    // A literal `require('./x')`: static at the top level, deferred inside a function, as the scanner reads it.
    CallExpression: (node) => {
      const [source] = node.arguments;
      if (node.callee.type !== 'Identifier' || node.callee.name !== 'require' || !source) return;
      if (staticString(source) === undefined) return;
      const inFunction = context.sourceCode.getAncestors(node).some(runsLater);
      atSource(source, inFunction ? 'deferred' : 'static', true);
    },
    TSImportEqualsDeclaration: (node) => {
      if (node.moduleReference.type === 'TSExternalModuleReference') {
        atSource(node.moduleReference.expression, declarationKind(node.importKind, []), true);
      }
    },
    // `import('./x.js').T` in a type; older parsers name the literal `argument`.
    TSImportType: (node) => atSource(node.source ?? node.argument?.literal, 'type-only'),
    'Program:exit': () => {
      for (const reports of reportsByKey.values()) {
        for (const report of reports) {
          if (!report.placed) emit({ loc: { line: 1, column: 0 } }, report);
        }
      }
    },
  };
}
