import type { PPTLineElement } from './slides.js';

/**
 * The active path in element-local coordinates. Curves include their control
 * points, while elbows include only the vertices that are actually drawn.
 */
export function getLinePath(element: PPTLineElement): {
  kind: 'polyline' | 'quadratic' | 'cubic';
  points: [number, number][];
} {
  const start = Array.isArray(element.start) ? element.start : ([0, 0] as const);
  const end = Array.isArray(element.end) ? element.end : ([100, 100] as const);
  const from: [number, number] = [start[0], start[1]];
  const to: [number, number] = [end[0], end[1]];
  if (element.broken) return { kind: 'polyline', points: [from, element.broken, to] };
  if (element.broken2) {
    const [x, y] = element.broken2;
    // The existing elbow direction depends on the endpoints alone.
    const horizontal = Math.max(from[0], to[0]) >= Math.max(from[1], to[1]);
    return {
      kind: 'polyline',
      points: horizontal
        ? [from, [x, from[1]], [x, to[1]], to]
        : [from, [from[0], y], [to[0], y], to],
    };
  }
  if (element.curve) return { kind: 'quadratic', points: [from, element.curve, to] };
  if (element.cubic) return { kind: 'cubic', points: [from, ...element.cubic, to] };
  return { kind: 'polyline', points: [from, to] };
}
