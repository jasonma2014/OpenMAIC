import tinycolor from 'tinycolor2';
import type { PPTElement, PPTLineElement } from '@openmaic/dsl';
import { getLinePath } from '@openmaic/dsl';

interface RotatedElementData {
  left: number;
  top: number;
  width: number;
  height: number;
  rotate: number;
}

export const getRectRotatedRange = (element: RotatedElementData) => {
  const { left, top, width, height, rotate = 0 } = element;

  const radius = Math.sqrt(Math.pow(width, 2) + Math.pow(height, 2)) / 2;
  const auxiliaryAngle = (Math.atan(height / width) * 180) / Math.PI;

  const tlbraRadian = ((180 - rotate - auxiliaryAngle) * Math.PI) / 180;
  const trblaRadian = ((auxiliaryAngle - rotate) * Math.PI) / 180;

  const middleLeft = left + width / 2;
  const middleTop = top + height / 2;

  const xAxis = [
    middleLeft + radius * Math.cos(tlbraRadian),
    middleLeft + radius * Math.cos(trblaRadian),
    middleLeft - radius * Math.cos(tlbraRadian),
    middleLeft - radius * Math.cos(trblaRadian),
  ];
  const yAxis = [
    middleTop - radius * Math.sin(tlbraRadian),
    middleTop - radius * Math.sin(trblaRadian),
    middleTop + radius * Math.sin(tlbraRadian),
    middleTop + radius * Math.sin(trblaRadian),
  ];

  return {
    xRange: [Math.min(...xAxis), Math.max(...xAxis)],
    yRange: [Math.min(...yAxis), Math.max(...yAxis)],
  };
};

export const getElementRange = (element: PPTElement) => {
  let minX: number, maxX: number, minY: number, maxY: number;

  if (element.type === 'line') {
    const { points } = getLinePath(element);
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    minX = element.left + Math.min(...xs);
    maxX = element.left + Math.max(...xs);
    minY = element.top + Math.min(...ys);
    maxY = element.top + Math.max(...ys);
  } else if ('rotate' in element && element.rotate) {
    const { left, top, width, height, rotate } = element;
    const { xRange, yRange } = getRectRotatedRange({ left, top, width, height, rotate });
    minX = xRange[0];
    maxX = xRange[1];
    minY = yRange[0];
    maxY = yRange[1];
  } else {
    minX = element.left;
    maxX = element.left + element.width;
    minY = element.top;
    maxY = element.top + element.height;
  }
  return { minX, maxX, minY, maxY };
};

export const getTableSubThemeColor = (themeColor: string) => {
  const rgba = tinycolor(themeColor);
  return [rgba.setAlpha(0.3).toRgbString(), rgba.setAlpha(0.1).toRgbString()];
};

export const getLineElementPath = (element: PPTLineElement) => {
  const { kind, points } = getLinePath(element);
  const [start, ...rest] = points.map((point) => point.join(','));
  if (kind === 'polyline') {
    if (rest.length === 3) return `M${start} L${rest[0]} L${rest[1]} ${rest[2]}`;
    return `M${start} L${rest.join(' L')}`;
  }
  return `M${start} ${kind === 'quadratic' ? 'Q' : 'C'}${rest.join(' ')}`;
};
