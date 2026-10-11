import { sparklinePath } from "./sparkline.mjs";

export function ResourceSparkline({
  values,
  secondary,
  label,
  min = 0,
  max = 100,
  secondaryRange = [0, 100],
}: {
  values: Array<number | null>;
  secondary?: Array<number | null>;
  label: string;
  min?: number;
  max?: number;
  secondaryRange?: [number, number];
}) {
  const main = sparklinePath(values, { width: 120, height: 22, min, max });
  if (!main) return <span className="resource-sparkline empty" aria-hidden="true" />;
  const extra = secondary
    ? sparklinePath(secondary, { width: 120, height: 22, min: secondaryRange[0], max: secondaryRange[1] })
    : "";
  return (
    <svg className="resource-sparkline" viewBox="0 0 120 22" preserveAspectRatio="none" role="img" aria-label={label}>
      <path d={main} />
      {extra && <path className="secondary" d={extra} />}
    </svg>
  );
}
