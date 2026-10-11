// SVG path for a fixed-scale sparkline; gaps (null) break the line rather than interpolate.
export function sparklinePath(values, { width = 100, height = 24, min = 0, max = 100 } = {}) {
  if (values.length < 2) return "";
  const span = Math.max(1e-9, max - min);
  const step = width / (values.length - 1);
  let path = "";
  let open = false;
  values.forEach((value, index) => {
    if (value == null || !Number.isFinite(value)) {
      open = false;
      return;
    }
    const y = height - ((Math.min(max, Math.max(min, value)) - min) / span) * height;
    path += `${open ? "L" : "M"}${(index * step).toFixed(1)},${y.toFixed(1)}`;
    open = true;
  });
  return path;
}

export function appendSample(samples, value, limit = 300) {
  return [...samples.slice(-(limit - 1)), value];
}
