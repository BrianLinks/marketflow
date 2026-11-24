/** Chooses a round top for the axis and a round step between gridlines, with at most about `maxTicks` lines. */
export function niceScale(maxValue: number, maxTicks = 6): { max: number; step: number } {
  // Nothing to draw, or so close to zero that rounding would divide by zero: fall back to a plain 0-1 axis.
  if (!Number.isFinite(maxValue) || !(maxValue > 1e-9)) return { max: 1, step: 1 };
  const rough = maxValue / (maxTicks - 1);
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= rough) as number;
  return { max: Math.ceil(maxValue / step - 1e-9) * step, step };
}

export interface Bar {
  index: number;
  value: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** A day with more money going out than coming in: drawn as a marker, not a bar. */
  negative: boolean;
}

export interface Layout {
  width: number;
  height: number;
  plot: { left: number; top: number; right: number; bottom: number };
  max: number;
  ticks: Array<{ value: number; y: number }>;
  bars: Bar[];
}

/**
 * Pure geometry for the bar chart, in the chart's own coordinate space. Every bar sits inside the plot
 * area, its height is proportional to its value, and a zero day has no height at all.
 */
export function barChartLayout(values: readonly number[], width: number, height: number, pad = { left: 52, right: 12, top: 12, bottom: 28 }): Layout {
  const plot = { left: pad.left, top: pad.top, right: width - pad.right, bottom: height - pad.bottom };
  const { max, step } = niceScale(Math.max(0, ...values));
  const innerH = plot.bottom - plot.top;
  const band = (plot.right - plot.left) / Math.max(1, values.length);
  const barW = Math.max(2, band * 0.58);
  const ticks: Layout["ticks"] = [];
  for (let v = 0; v <= max + step / 1e6; v += step) ticks.push({ value: v, y: plot.bottom - (v / max) * innerH });
  const bars = values.map((value, index): Bar => {
    const h = value > 0 ? (value / max) * innerH : 0;
    return { index, value, x: plot.left + band * index + (band - barW) / 2, y: plot.bottom - h, width: barW, height: h, negative: value < 0 };
  });
  return { width, height, plot, max, ticks, bars };
}
