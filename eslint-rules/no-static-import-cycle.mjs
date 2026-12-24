import { analyse, byTarget, reportAtImports, rootOption, SOURCE_ROOT } from './import-graph.mjs';

/**
 * Flags each import in a cycle of static imports that the baseline does not
 * list. Type-only and deferred (`import()`) imports never close a cycle.
 * Baseline: gitnexus/test/helpers/import-boundary-baseline.ts.
 */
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
    const root = context.options[0]?.root ?? SOURCE_ROOT;
    const graph = analyse(root, context.filename, context.sourceCode.text);
    // Each cycle reads `a > b > … > a`; this file's hop is the import of the next file.
    const hops = (graph?.cycles ?? []).flatMap((cycle) => {
      const files = cycle.split(' > ');
      const at = files.indexOf(graph.rel);
      return at === -1 ? [] : [[files[at + 1], { messageId: 'cycle', data: { cycle } }]];
    });
    return hops.length === 0 ? {} : reportAtImports(context, graph.resolve, byTarget(hops));
  },
};
