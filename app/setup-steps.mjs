const phases = [
  ["engine", "Install the AI engine"],
  ["model", "Download and verify the model"],
  ["launch", "Choose settings for this computer"],
  ["verify", "Check the first reply"],
];

export function setupSteps(phase) {
  const active = phases.findIndex(([id]) => id === phase);
  return phases.map(([id, title], index) => ({ id, title, done: index < active, current: index === active }));
}
