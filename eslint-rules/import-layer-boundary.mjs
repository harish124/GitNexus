import { analyse, byTarget, reportAtImports, rootOption, SOURCE_ROOT } from './import-graph.mjs';

/**
 * Flags an import that makes `core` depend on `cli`, `mcp` or `server`,
 * directly or through other folders, unless the baseline already lists it.
 * Layers and baseline: gitnexus/test/helpers/import-boundary-baseline.ts.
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
    const root = context.options[0]?.root ?? SOURCE_ROOT;
    const graph = analyse(root, context.filename, context.sourceCode.text);
    const mine = graph?.layer.filter((e) => e.source === graph.rel) ?? [];
    if (mine.length === 0) return {};
    return reportAtImports(
      context,
      graph.resolve,
      byTarget(
        mine.map((e) => [e.target, { messageId: 'layer', data: { edge: graph.describeEdge(e) } }]),
      ),
    );
  },
};
