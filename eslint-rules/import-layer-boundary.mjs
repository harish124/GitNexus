import { importGraphFor, rootOption } from './import-graph.mjs';
import { reportAtImports } from './import-rule-report.mjs';

/**
 * Flags an import that makes `core` depend on `cli`, `mcp` or `server`,
 * directly or through other folders, unless the baseline already lists it.
 * Every import kind counts: static, `import type` and `import()`.
 * An indirect path is flagged twice: on the `core` import that leaves `core`,
 * and on the last hop. Layers and baseline: gitnexus/test/helpers/import-boundary-baseline.ts.
 */
export default {
  meta: {
    type: 'problem',
    docs: { description: 'Keep core from importing cli, mcp or server beyond the baseline.' },
    schema: [rootOption],
    messages: {
      layer: '{{edge}}: core must not reach cli, mcp or server. Move the shared code into core.',
    },
  },
  create(context) {
    const graph = importGraphFor(context);
    if (!graph || graph.layer.length === 0) return {};
    const pairs = graph.layer.map(([target, data]) => [target, { messageId: 'layer', data }]);
    return reportAtImports(context, graph.resolve, pairs);
  },
};
