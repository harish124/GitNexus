/**
 * Flags an import that makes `core` depend on `cli`, `mcp` or `server`,
 * directly or through other folders, unless the baseline already lists it.
 * Every import kind counts: static, `import type` and `import()`.
 * An indirect path is flagged on each of its imports, from the one that
 * leaves `core` to the last hop. Also flags relative or computed imports the scan cannot
 * follow, since both boundary rules are blind to them, and imports of a saved
 * file that does not parse.
 * Layers and baseline: gitnexus/test/helpers/import-boundary-baseline.ts.
 */
import { importGraphFor, rootOption } from './import-graph.mjs';
import { reportAtImports } from './import-rule-report.mjs';

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Keep core from importing cli, mcp or server beyond the baseline.' },
    schema: [rootOption],
    messages: {
      layer: '{{edge}}: core must not reach cli, mcp or server. Move the shared code into core.',
      unresolved:
        'Import boundaries cannot follow {{specifier}}. Use a literal relative path to an existing file, e.g. ./x.js.',
      unparsed:
        '{{file}} does not parse, so import boundaries cannot check paths through it. Fix its syntax.',
    },
  },
  create(context) {
    const graph = importGraphFor(context);
    if (!graph) return {};
    const pairs = [
      ...graph.layer.map(([target, data, kind]) => [target, { messageId: 'layer', data, kind }]),
      // Accepted ones first, so they take the first matching imports and the extra one is flagged.
      ...graph.unresolved
        .toSorted((a, b) => Number(b.accepted) - Number(a.accepted))
        .map(({ specifier, accepted }) => [
          specifier,
          { messageId: 'unresolved', data: { specifier }, silent: accepted, perImport: true },
        ]),
      ...graph.unparsed.map(([target, data]) => [target, { messageId: 'unparsed', data }]),
    ];
    return pairs.length === 0 ? {} : reportAtImports(context, graph, pairs);
  },
};
