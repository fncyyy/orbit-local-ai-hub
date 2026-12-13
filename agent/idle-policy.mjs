import { httpError } from "./http-error.mjs";
const FLAG = "--sleep-idle-seconds";

export function validateIdleSeconds(value) {
  if (!Number.isInteger(value) || (value !== 0 && (value < 30 || value > 86400)))
    throw httpError(400, "Idle sleep must be disabled (0), or between 30 and 86400 seconds");
  return value;
}

export function launchIdleSeconds(value) {
  const args = value?.args ?? [];
  let found = 0;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === FLAG) found = Number(args[++index]);
    else if (args[index].startsWith(`${FLAG}=`)) found = Number(args[index].slice(FLAG.length + 1));
  }
  return found > 0 && Number.isFinite(found) ? found : 0;
}

export function withIdlePolicy(value, seconds) {
  if (seconds === undefined) return value;
  validateIdleSeconds(seconds);
  const strip = (args) => {
    const result = [];
    for (let index = 0; index < args.length; index++) {
      if (args[index] === FLAG) {
        index++;
        continue;
      }
      if (args[index].startsWith(`${FLAG}=`)) continue;
      result.push(args[index]);
    }
    return result;
  };
  const flag = seconds ? [FLAG, String(seconds)] : [];
  return { ...value, extraArgs: [...strip(value.extraArgs ?? []), ...flag], args: [...strip(value.args ?? []), ...flag] };
}

/** /slots and even some older /metrics builds wake/reset sleep. Poll props only when asleep. */
export function mayPollSlots({ props, active, sleepEnabled }) {
  return props?.is_sleeping !== true && (!sleepEnabled || active === true);
}
