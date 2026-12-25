/**
 * Flags each import in a cycle of static imports that the baseline does not
 * list. Type-only and deferred (`import()`) imports never close a cycle,
 * except an `await import()` at the top level, which waits for its target.
 * Baseline: gitnexus/test/helpers/import-boundary-baseline.ts.
 */
import { importGraphFor, rootOption } from './import-graph.mjs';
import { reportAtImports } from './import-rule-report.mjs';

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Forbid static import cycles beyond the baseline.' },
    schema: [rootOption],
    messages: {
      cycle: 'Static import cycle: {{cycle}}. Break it, or import one side lazily with import().',
    },
  },
  create(context) {
    const graph = importGraphFor(context);
    if (!graph || graph.cycles.length === 0) return {};
    const pairs = graph.cycles.map(([target, data]) => [
      target,
      // Only a static import is part of the cycle; a type-only one before it is not.
      { messageId: 'cycle', data, kind: 'static' },
    ]);
    return reportAtImports(context, graph, pairs);
  },
};
