import { httpError } from "./http-error.mjs";

export function parseLaunchArguments(commandLine, unfinishedMessage = "Additional arguments contain an unfinished escape or quote") {
  const words = [];
  let current = "";
  let quote = null;
  let escaped = false;
  for (const character of String(commandLine ?? "")) {
    if (escaped) {
      current += character;
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = null;
      else current += character;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (/\s/.test(character)) {
      if (current) {
        words.push(current);
        current = "";
      }
      continue;
    }
    current += character;
  }
  if (escaped || quote) throw httpError(400, unfinishedMessage);
  if (current) words.push(current);
  return words;
}

export function quoteLaunchArgument(value) {
  const text = String(value);
  return /^[A-Za-z0-9_./:=+,-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;
}

export const samplers = [
  {
    label: "Temperature",
    flag: "--temp",
    alias: "--temperature",
    min: 0,
    max: 2,
    step: 0.01,
    initial: 0.8,
    hint: "Lower for predictable replies, higher for variety.",
  },
  {
    label: "Top K",
    flag: "--top-k",
    min: 0,
    max: 200,
    step: 1,
    initial: 40,
    hint: "Choose from the K most likely tokens. Zero disables this filter.",
  },
  {
    label: "Top P",
    flag: "--top-p",
    min: 0,
    max: 1,
    step: 0.01,
    initial: 0.95,
    hint: "Keep likely tokens until their combined probability reaches this value.",
  },
  { label: "Min P", flag: "--min-p", min: 0, max: 1, step: 0.01, initial: 0.05, hint: "Filter out tokens far less likely than the top choice." },
  { label: "Repeat penalty", flag: "--repeat-penalty", min: 0, max: 2, step: 0.01, initial: 1, hint: "Values above 1 discourage repetition." },
  {
    label: "Typical P",
    flag: "--typical-p",
    alias: "--typical",
    min: 0,
    max: 1,
    step: 0.01,
    initial: 1,
    hint: "Lower values favor tokens with a typical level of surprise.",
  },
  {
    label: "Presence penalty",
    flag: "--presence-penalty",
    min: -2,
    max: 2,
    step: 0.01,
    initial: 0,
    hint: "Positive values favor words that haven’t appeared yet.",
  },
  {
    label: "Frequency penalty",
    flag: "--frequency-penalty",
    min: -2,
    max: 2,
    step: 0.01,
    initial: 0,
    hint: "Positive values penalize words more each time they appear.",
  },
];

// The launch form, saved presets and command preview all use the same flags.
// Parse quoted arguments before editing to avoid altering paths and aliases.
export function samplingArguments(extra) {
  const values = new Map();
  const remaining = [];
  const args = parseLaunchArguments(extra);
  for (let i = 0; i < args.length; i++) {
    const [flag, inline] = args[i].split(/=(.*)/s);
    const field = samplers.find((item) => item.flag === flag || item.alias === flag);
    if (!field) {
      remaining.push(args[i]);
      continue;
    }
    const value = inline ?? args[++i];
    if (!value || !Number.isFinite(Number(value))) throw new Error(`Enter a number after ${flag} in Additional arguments.`);
    values.set(field.flag, Number(value));
  }
  return {
    values,
    update(flag, value) {
      const next = new Map(values);
      if (flag) next.set(flag, value);
      else next.clear();
      return [...remaining, ...Array.from(next).flat()].map(quoteLaunchArgument).join(" ");
    },
  };
}
