/**
 * Local plan-frame proportions of a built-in corner sofa, shared by the 2D
 * symbol and the 3D part builder so the L shape cannot drift between them.
 *
 * The back band spans the full width along the back (+y) edge; the return
 * wing runs along the left (-x) edge from the band's front edge to the
 * object's front edge.
 */
export type CornerSofaShape = Readonly<{
  bandDepth: number;
  wingWidth: number;
  wingDepth: number;
  backThickness: number;
}>;

export const cornerSofaShape = (
  width: number,
  depth: number,
): CornerSofaShape => {
  const arm = Math.min(width, depth) * 0.42;
  return {
    bandDepth: arm,
    wingWidth: arm,
    wingDepth: depth - arm,
    backThickness: Math.min(width, depth) * 0.1,
  };
};
