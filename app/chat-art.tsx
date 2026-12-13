import { memo, useId } from "react";

// Generate the preview's wire curves once per design, independent of chat
// streaming and telemetry. Both surfaces use the active accent as their ink.
const paths: Record<string, string[]> = {};
function curves(layout: string) {
  if (paths[layout]) return paths[layout];
  const paper = layout === "paper";
  return (paths[layout] = Array.from({ length: paper ? 42 : 56 }, (_, i) => {
    const a = (i / 56) * Math.PI * 2;
    const v = i / 41;
    const steps = paper ? 210 : 168;
    let d = "";
    for (let j = 0; j <= steps; j++) {
      const u = j / steps;
      const t = u * Math.PI * 2;
      const r = 62 + 26 * Math.cos(a + t * 2);
      const x = r * Math.cos(t);
      const z = 30 * Math.sin(a + t * 2) + 18 * Math.cos(3 * t + 0.4);
      const yp = r * Math.sin(t) * 0.72 + z * 0.69;
      const px = paper ? j * 2 : 180 + x * 0.88 + yp * 0.48;
      const py = paper
        ? 113 -
          Math.sin(Math.PI * u) ** 0.65 *
            (1 - v) *
            (56 + 22 * Math.sin(7 * u + v * 5) + 9 * Math.sin(17 * u - v * 8) + 4 * Math.cos(53 * u + v * 4)) +
          v * 6
        : 106 + yp * 0.88 - x * 0.48;
      d += (j ? "L" : "M") + px.toFixed(2) + "," + py.toFixed(2);
    }
    return d;
  }));
}

export const ChatArt = memo(function ChatArt({ layout }: { layout: string }) {
  const id = useId();
  const lines = curves(layout);
  if (layout === "paper")
    return (
      <svg className="chat-landscape" viewBox="0 0 420 125" aria-hidden="true">
        <circle cx="283" cy="51" r="32" fill="#d7ad67" />
        <g stroke="currentColor" fill="none" strokeWidth=".89">
          {lines.map((d, i) => (
            <path key={i} d={d} />
          ))}
        </g>
      </svg>
    );
  return (
    <svg className="chat-halo" viewBox="0 0 360 212" aria-hidden="true">
      <defs>
        <linearGradient id={id + "-silk"} x1="0" x2="1" y1=".15" y2=".8">
          <stop stopColor="var(--art-edge)" />
          <stop offset=".35" stopColor="var(--art-light)" />
          <stop offset=".66" stopColor="currentColor" />
          <stop offset="1" stopColor="var(--art-edge)" />
        </linearGradient>
        <radialGradient id={id + "-light"}>
          <stop stopColor="currentColor" stopOpacity=".21" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="180" cy="106" rx="190" ry="148" fill={"url(#" + id + "-light)"} />
      <ellipse cx="180" cy="106" rx="146" ry="34" transform="rotate(-24 180 106)" stroke="currentColor" strokeWidth=".55" fill="none" opacity=".55" />
      <g stroke={"url(#" + id + "-silk)"} strokeWidth=".87" fill="none">
        {lines.map((d, i) => (
          <path key={i} d={d} opacity={0.44 + 0.25 * Math.sin((i / 56) * Math.PI * 2)} />
        ))}
      </g>
      <circle cx="47" cy="165" r="3" fill="currentColor" />
      <circle cx="296" cy="39" r="2.4" fill="currentColor" />
    </svg>
  );
});
