function stable(value) {
  if (Array.isArray(value)) return JSON.stringify(value.map((item) => JSON.parse(stable(item))));
  if (value && typeof value === "object")
    return JSON.stringify(
      Object.fromEntries(
        Object.keys(value)
          .sort()
          .filter((key) => value[key] !== undefined)
          .map((key) => [key, JSON.parse(stable(value[key]))]),
      ),
    );
  return JSON.stringify(value ?? null);
}

export function compareBenchmarkRuns(left, right) {
  const warnings = [];
  if (left.suiteId !== right.suiteId)
    warnings.push("Different suites. Only exactly matching recorded prompts are paired.");
  const tests = (run) => run.suiteSnapshot?.tests;
  if (!tests(left) || !tests(right))
    warnings.push("Suite definitions were not fully recorded. Scoring-rule equivalence cannot be verified.");
  else if (stable(tests(left)) !== stable(tests(right)))
    warnings.push("Suite questions or scoring rules differ between these runs.");
  if (!left.generationPlan || !right.generationPlan)
    warnings.push("Full generation settings were not recorded for one or both runs.");
  else if (stable(left.generationPlan) !== stable(right.generationPlan))
    warnings.push("Generation settings differ (including token budgets or reasoning settings).");
  const cleanLaunch = (run) => {
    const launch = run.modelSnapshot?.launch;
    if (!launch) return null;
    const { updatedAt, displayCommand, args, modelPath, ...settings } = launch;
    void updatedAt;
    void displayCommand;
    void args;
    void modelPath;
    return settings;
  };
  if (!cleanLaunch(left) || !cleanLaunch(right))
    warnings.push("Launch settings were not recorded for one or both runs.");
  else if (stable(cleanLaunch(left)) !== stable(cleanLaunch(right)))
    warnings.push(
      "Launch configurations differ. This comparison includes configuration effects, not just model differences.",
    );
  if (left.status !== "completed" || right.status !== "completed")
    warnings.push("At least one run is incomplete. Missing answers are shown, not counted as zero.");
  const rightRemaining = right.results.map((answer, index) => ({ answer, index }));
  const rows = left.results.map((answer) => {
    const found =
      !answer.captureOmitted && answer.prompt
        ? rightRemaining.findIndex(
            (item) =>
              !item.answer.captureOmitted &&
              item.answer.prompt === answer.prompt &&
              item.answer.testId === answer.testId,
          )
        : -1;
    const paired = found >= 0 ? rightRemaining.splice(found, 1)[0].answer : null;
    return { prompt: answer.prompt, left: answer, right: paired };
  });
  for (const { answer } of rightRemaining) rows.push({ prompt: answer.prompt, left: null, right: answer });
  const paired = rows.filter((row) => row.left && row.right);
  const scored = paired.filter((row) => Number.isFinite(row.left.score) && Number.isFinite(row.right.score));
  const scoreDelta = scored.length
    ? scored.reduce((sum, row) => sum + row.right.score - row.left.score, 0) / scored.length
    : null;
  if (!paired.length)
    warnings.push("No identical recorded prompts could be paired. There is no comparable score delta.");
  if (rows.length !== paired.length)
    warnings.push("Some answers are unmatched or were not recorded; inspect them individually.");
  return { warnings, rows, pairedCount: paired.length, scoredCount: scored.length, scoreDelta };
}
