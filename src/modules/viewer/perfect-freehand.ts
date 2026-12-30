/**
 * Vendored `perfect-freehand` v1.2.2 stroke math (MIT License).
 *
 * Copyright (c) 2021 Stephen Ruiz Ltd
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 * Kept as readable, self-contained functions so the exact same implementation
 * can run server-side (SVG path generation for `@resvg/resvg-js`) and inline in
 * generated HTML for a 1:1 browser preview. No runtime dependency is added.
 */

export type FreehandPoint = Readonly<{ x: number; y: number }>;

type FreehandInputPoint =
  | readonly [number, number]
  | readonly [number, number, number]
  | Readonly<{ x: number; y: number; pressure?: number }>;

export type FreehandStrokeOptions = Readonly<{
  size?: number;
  thinning?: number;
  smoothing?: number;
  streamline?: number;
  easing?: (pressure: number) => number;
  simulatePressure?: boolean;
  last?: boolean;
  start?: Readonly<{
    cap?: boolean;
    taper?: number | boolean;
    easing?: (distance: number) => number;
  }>;
  end?: Readonly<{
    cap?: boolean;
    taper?: number | boolean;
    easing?: (distance: number) => number;
  }>;
}>;

type FreehandStrokePoint = {
  point: Vec;
  pressure: number;
  distance: number;
  vector: Vec;
  runningLength: number;
};

const licenseBanner = `/*! perfect-freehand v1.2.2 | MIT License | Copyright (c) 2021 Stephen Ruiz Ltd */`;

type Vec = [number, number];

type PerfectFreehandApi = Readonly<{
  strokeToSvgPath: (
    points: readonly FreehandPoint[],
    options?: FreehandStrokeOptions,
  ) => string;
}>;

function perfectFreehandImplementation(): PerfectFreehandApi {
  function addVec(left: Vec, right: Vec): Vec {
    return [left[0] + right[0], left[1] + right[1]];
  }

  function subtractVec(left: Vec, right: Vec): Vec {
    return [left[0] - right[0], left[1] - right[1]];
  }

  function multiplyVec(vector: Vec, scalar: number): Vec {
    return [vector[0] * scalar, vector[1] * scalar];
  }

  function negateVec(vector: Vec): Vec {
    return [-vector[0], -vector[1]];
  }

  function perpendicularVec(vector: Vec): Vec {
    return [vector[1], -vector[0]];
  }

  function dotVec(left: Vec, right: Vec): number {
    return left[0] * right[0] + left[1] * right[1];
  }

  function equalVec(left: Vec, right: Vec): boolean {
    return left[0] === right[0] && left[1] === right[1];
  }

  function vectorLength(vector: Vec): number {
    return Math.hypot(vector[0], vector[1]);
  }

  function unitVec(vector: Vec): Vec {
    const length = vectorLength(vector);
    return [vector[0] / length, vector[1] / length];
  }

  function distanceSquared(left: Vec, right: Vec): number {
    const difference = subtractVec(left, right);
    return difference[0] * difference[0] + difference[1] * difference[1];
  }

  function pointDistance(left: Vec, right: Vec): number {
    return Math.hypot(left[1] - right[1], left[0] - right[0]);
  }

  function rotatePoint(point: Vec, center: Vec, radians: number): Vec {
    const sin = Math.sin(radians);
    const cos = Math.cos(radians);
    const x = point[0] - center[0];
    const y = point[1] - center[1];
    const rotatedX = x * cos - y * sin;
    const rotatedY = x * sin + y * cos;
    return [rotatedX + center[0], rotatedY + center[1]];
  }

  function interpolateVec(start: Vec, end: Vec, distance: number): Vec {
    return addVec(start, multiplyVec(subtractVec(end, start), distance));
  }

  function projectPoint(point: Vec, vector: Vec, distance: number): Vec {
    return addVec(point, multiplyVec(vector, distance));
  }

  function getStrokeRadius(
    size: number,
    thinning: number,
    pressure: number,
    easing: (pressure: number) => number,
  ): number {
    return size * easing(0.5 - thinning * (0.5 - pressure));
  }

  function getStrokePoints(
    inputPoints: readonly FreehandInputPoint[],
    options: FreehandStrokeOptions = {},
  ): FreehandStrokePoint[] {
    const streamline = options.streamline ?? 0.5;
    const size = options.size ?? 16;
    const last = options.last ?? false;
    if (inputPoints.length === 0) return [];
    const streamlineAmount = 0.15 + (1 - streamline) * 0.85;
    let points: [number, number, number | undefined][] = inputPoints.map(
      (point) =>
        "x" in point
          ? [
              point.x,
              point.y,
              point.pressure === undefined ? 0.5 : point.pressure,
            ]
          : [point[0], point[1], point[2]],
    );
    if (points.length === 2) {
      const end = points[1];
      const start = points[0];
      if (end !== undefined && start !== undefined) {
        points = points.slice(0, -1);
        for (let step = 1; step < 5; step += 1) {
          const interpolated = interpolateVec(
            [start[0], start[1]],
            [end[0], end[1]],
            step / 4,
          );
          points.push([interpolated[0], interpolated[1], undefined]);
        }
      }
    }
    if (points.length === 1) {
      const only = points[0];
      if (only !== undefined) {
        const doubled = addVec([only[0], only[1]], [1, 1]);
        points = [only, [doubled[0], doubled[1], only[2]]];
      }
    }
    const firstPoint = points[0];
    if (firstPoint === undefined) return [];
    const firstPressure =
      typeof firstPoint[2] === "number" && firstPoint[2] >= 0
        ? firstPoint[2]
        : 0.25;
    let previous: FreehandStrokePoint = {
      point: [firstPoint[0], firstPoint[1]],
      pressure: firstPressure,
      vector: [1, 1],
      distance: 0,
      runningLength: 0,
    };
    const strokePoints: FreehandStrokePoint[] = [previous];
    let complete = false;
    let totalLength = 0;
    const lastIndex = points.length - 1;
    for (let index = 1; index < points.length; index += 1) {
      const rawPoint = points[index];
      if (rawPoint === undefined) continue;
      const nextPoint: Vec =
        last && index === lastIndex
          ? [rawPoint[0], rawPoint[1]]
          : interpolateVec(
              previous.point,
              [rawPoint[0], rawPoint[1]],
              streamlineAmount,
            );
      if (equalVec(previous.point, nextPoint)) continue;
      const distance = pointDistance(nextPoint, previous.point);
      totalLength += distance;
      if (index < lastIndex && !complete) {
        if (totalLength < size) continue;
        complete = true;
      }
      const pointPressure =
        typeof rawPoint[2] === "number" && rawPoint[2] >= 0 ? rawPoint[2] : 0.5;
      const previousPoint = previous.point;
      previous = {
        point: nextPoint,
        pressure: pointPressure,
        vector: unitVec(subtractVec(previousPoint, nextPoint)),
        distance,
        runningLength: totalLength,
      };
      strokePoints.push(previous);
    }
    const firstStrokePoint = strokePoints[0];
    if (firstStrokePoint !== undefined) {
      const secondStrokePoint = strokePoints[1];
      firstStrokePoint.vector = secondStrokePoint
        ? [secondStrokePoint.vector[0], secondStrokePoint.vector[1]]
        : [0, 0];
    }
    return strokePoints;
  }

  function getStrokeOutlinePoints(
    points: readonly FreehandStrokePoint[],
    options: FreehandStrokeOptions = {},
  ): Vec[] {
    const size = options.size ?? 16;
    const smoothing = options.smoothing ?? 0.5;
    const thinning = options.thinning ?? 0.5;
    const simulatePressure = options.simulatePressure ?? true;
    const easing = options.easing ?? ((pressure: number) => pressure);
    const last = options.last ?? false;
    const start = options.start ?? {};
    const end = options.end ?? {};
    const startCap = start.cap ?? true;
    const endCap = end.cap ?? true;
    const startEasing =
      start.easing ?? ((distance: number) => distance * (2 - distance));
    const endEasing =
      end.easing ??
      ((distance: number) => {
        const shifted = distance - 1;
        return shifted * shifted * shifted + 1;
      });
    const firstPoint = points[0];
    const lastPoint = points[points.length - 1];
    if (firstPoint === undefined || lastPoint === undefined || size <= 0)
      return [];
    const totalLength = lastPoint.runningLength;
    const startTaper =
      start.taper === false
        ? 0
        : start.taper === true
          ? Math.max(size, totalLength)
          : start.taper;
    const endTaper =
      end.taper === false
        ? 0
        : end.taper === true
          ? Math.max(size, totalLength)
          : end.taper;
    const minDistance = (size * smoothing) ** 2;
    const leftPoints: Vec[] = [];
    const rightPoints: Vec[] = [];
    let firstPressure = firstPoint.pressure;
    for (const sample of points.slice(0, 10)) {
      let pressure = sample.pressure;
      if (simulatePressure) {
        const distanceRatio = Math.min(1, sample.distance / size);
        const remainingRatio = Math.min(1, 1 - distanceRatio);
        pressure = Math.min(
          1,
          firstPressure +
            (remainingRatio - firstPressure) * (distanceRatio * 0.275),
        );
      }
      firstPressure = (firstPressure + pressure) / 2;
    }
    let radius = getStrokeRadius(size, thinning, lastPoint.pressure, easing);
    let previousVector: number | undefined;
    let lastVector: Vec = [firstPoint.vector[0], firstPoint.vector[1]];
    let leftCursor: Vec = [firstPoint.point[0], firstPoint.point[1]];
    let rightCursor: Vec = [firstPoint.point[0], firstPoint.point[1]];
    let afterCorner = false;
    const lastIndex = points.length - 1;
    const capSpan = Math.PI + 1e-4;

    for (let index = 0; index < points.length; index += 1) {
      const strokePoint = points[index];
      if (strokePoint === undefined) continue;
      const point = strokePoint.point;
      const vector = strokePoint.vector;
      const distance = strokePoint.distance;
      const runningLength = strokePoint.runningLength;
      if (index < lastIndex && totalLength - runningLength < 3) continue;
      let pressure = strokePoint.pressure;
      if (thinning) {
        if (simulatePressure) {
          const distanceRatio = Math.min(1, distance / size);
          const remainingRatio = Math.min(1, 1 - distanceRatio);
          pressure = Math.min(
            1,
            firstPressure +
              (remainingRatio - firstPressure) * (distanceRatio * 0.275),
          );
        }
        radius = getStrokeRadius(size, thinning, pressure, easing);
      } else {
        radius = size / 2;
      }
      if (previousVector === undefined) previousVector = radius;
      const startEase =
        startTaper !== undefined && runningLength < startTaper
          ? startEasing(runningLength / startTaper)
          : 1;
      const endEase =
        endTaper !== undefined && totalLength - runningLength < endTaper
          ? endEasing((totalLength - runningLength) / endTaper)
          : 1;
      radius = Math.max(0.01, radius * Math.min(startEase, endEase));
      const nextVector =
        index < lastIndex ? (points[index + 1]?.vector ?? vector) : vector;
      const cornerDot = index < lastIndex ? dotVec(vector, nextVector) : 1;
      const sharpTurn = dotVec(vector, lastVector) < 0 && !afterCorner;
      const corner = cornerDot < 0;
      if (sharpTurn || corner) {
        const offset = multiplyVec(perpendicularVec(lastVector), radius);
        for (let step = 1 / 13, progress = 0; progress <= 1; progress += step) {
          const left = rotatePoint(
            subtractVec(point, offset),
            point,
            capSpan * progress,
          );
          leftPoints.push(left);
          const right = rotatePoint(
            addVec(point, offset),
            point,
            capSpan * -progress,
          );
          rightPoints.push(right);
          leftCursor = left;
          rightCursor = right;
        }
        if (corner) afterCorner = true;
        continue;
      }
      afterCorner = false;
      if (index === lastIndex) {
        const offset = multiplyVec(perpendicularVec(vector), radius);
        leftPoints.push(subtractVec(point, offset));
        rightPoints.push(addVec(point, offset));
        continue;
      }
      const offset = multiplyVec(
        perpendicularVec(interpolateVec(nextVector, vector, cornerDot)),
        radius,
      );
      const nextLeft = subtractVec(point, offset);
      if (index <= 1 || distanceSquared(leftCursor, nextLeft) > minDistance) {
        leftPoints.push(nextLeft);
        leftCursor = nextLeft;
      }
      const nextRight = addVec(point, offset);
      if (index <= 1 || distanceSquared(rightCursor, nextRight) > minDistance) {
        rightPoints.push(nextRight);
        rightCursor = nextRight;
      }
      firstPressure = pressure;
      lastVector = [vector[0], vector[1]];
    }

    const firstPoint2D: Vec = [firstPoint.point[0], firstPoint.point[1]];
    const lastPoint2D: Vec =
      points.length > 1
        ? [lastPoint.point[0], lastPoint.point[1]]
        : addVec(firstPoint.point, [1, 1]);
    const startCapPoints: Vec[] = [];
    const endCapPoints: Vec[] = [];
    if (points.length === 1) {
      if (!(startTaper || endTaper) || last) {
        const direction = unitVec(
          perpendicularVec(subtractVec(firstPoint2D, lastPoint2D)),
        );
        const capCenter = projectPoint(
          firstPoint2D,
          direction,
          -(previousVector || radius),
        );
        const circle: Vec[] = [];
        for (
          let step = 1 / 13, progress = step;
          progress <= 1;
          progress += step
        ) {
          circle.push(
            rotatePoint(capCenter, firstPoint2D, capSpan * 2 * progress),
          );
        }
        return circle;
      }
    } else {
      if (!(startTaper || (endTaper && points.length === 1))) {
        if (startCap) {
          const startRight = rightPoints[0];
          if (startRight !== undefined) {
            for (
              let step = 1 / 13, progress = step;
              progress <= 1;
              progress += step
            ) {
              startCapPoints.push(
                rotatePoint(startRight, firstPoint2D, capSpan * progress),
              );
            }
          }
        } else {
          const startLeft = leftPoints[0];
          const startRight = rightPoints[0];
          if (startLeft !== undefined && startRight !== undefined) {
            const span = subtractVec(startLeft, startRight);
            const half = multiplyVec(span, 0.5);
            const nearHalf = multiplyVec(span, 0.51);
            startCapPoints.push(
              subtractVec(firstPoint2D, half),
              subtractVec(firstPoint2D, nearHalf),
              addVec(firstPoint2D, nearHalf),
              addVec(firstPoint2D, half),
            );
          }
        }
      }
      const endVector = perpendicularVec(negateVec(lastPoint.vector));
      if (endTaper || (startTaper && points.length === 1)) {
        endCapPoints.push(lastPoint2D);
      } else if (endCap) {
        const capCenter = projectPoint(lastPoint2D, endVector, radius);
        for (
          let step = 1 / 29, progress = step;
          progress < 1;
          progress += step
        ) {
          endCapPoints.push(
            rotatePoint(capCenter, lastPoint2D, capSpan * 3 * progress),
          );
        }
      } else {
        endCapPoints.push(
          addVec(lastPoint2D, multiplyVec(endVector, radius)),
          addVec(lastPoint2D, multiplyVec(endVector, radius * 0.99)),
          subtractVec(lastPoint2D, multiplyVec(endVector, radius * 0.99)),
          subtractVec(lastPoint2D, multiplyVec(endVector, radius)),
        );
      }
    }
    return [
      ...leftPoints,
      ...endCapPoints,
      ...rightPoints.slice().reverse(),
      ...startCapPoints,
    ];
  }

  function getStroke(
    inputPoints: readonly FreehandInputPoint[],
    options: FreehandStrokeOptions = {},
  ): Vec[] {
    return getStrokeOutlinePoints(
      getStrokePoints(inputPoints, options),
      options,
    );
  }

  function roundPathCoordinate(value: number): number {
    return Math.round(value * 100) / 100;
  }

  /** Builds a closed SVG path string from perfect-freehand's outline polygon. */
  function strokeToSvgPath(
    points: readonly FreehandPoint[],
    options: FreehandStrokeOptions = {},
  ): string {
    if (points.length === 0) return "";
    const input: [number, number, number][] = points.map((point) => [
      point.x,
      point.y,
      0.5,
    ]);
    const outline = getStroke(input, options);
    if (outline.length === 0) return "";
    const commands = outline.map((point) => {
      const x = roundPathCoordinate(point[0]);
      const y = roundPathCoordinate(point[1]);
      return `${x} ${y}`;
    });
    return `M${commands.join("L")}Z`;
  }

  return { strokeToSvgPath };
}

const perfectFreehand = perfectFreehandImplementation();

export const strokeToSvgPath = perfectFreehand.strokeToSvgPath;

/**
 * Readable JavaScript source inlined into the generated HTML viewer script.
 * It is derived from the same implementation the server uses for PNG rendering.
 */
export const perfectFreehandBrowserSource = (): string =>
  [
    licenseBanner,
    `var strokeToSvgPath = (${perfectFreehandImplementation.toString()})().strokeToSvgPath;`,
  ].join("\n");
