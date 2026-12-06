// Transient resolver bookkeeping must travel with a working copy or worker
// packet. It is not another style source and is never written into .style.
export function styleContext(project) {
  const display = project.extensions?.display;
  if (!display?.__ofmpBaselineStyles) return null;
  return {
    styles: display.__ofmpBaselineStyles,
    basePaintOverrides: display.__ofmpBaselineRanges === display.styleRanges,
  };
}
export function restoreStyleContext(project, context) {
  if (!context) return;
  const display = (project.extensions.display ??= {});
  Object.defineProperties(display, {
    __ofmpBaselineStyles: {
      value: context.styles,
      enumerable: false,
      configurable: true,
    },
    __ofmpBaselineRanges: {
      value: context.basePaintOverrides ? display.styleRanges : null,
      enumerable: false,
      configurable: true,
    },
  });
}
