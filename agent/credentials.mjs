import { httpError } from "./http-error.mjs";

// A generated command is visible in the dashboard and may be copied or shared.
const credentialFlag = /^(?:--(?:api[-_]key|hf[-_]token|hugging[-_]face[-_]token|access[-_]token|token|password|secret|auth[-_]token)|-hft)(?:=|$)/i;
export function requirePublicArguments(args) {
  if (args.some((arg) => credentialFlag.test(arg)))
    throw httpError(400, "Keep credentials out of launch commands and presets. Use a private key file or an Orbit gateway key.");
}

export function displayArguments(args = []) {
  let maskNext = false;
  return args.map((arg) => {
    if (maskNext) {
      maskNext = false;
      return "[hidden]";
    }
    if (!credentialFlag.test(arg)) return arg;
    if (arg.includes("=")) return arg.slice(0, arg.indexOf("=") + 1) + "[hidden]";
    maskNext = true;
    return arg;
  });
}
