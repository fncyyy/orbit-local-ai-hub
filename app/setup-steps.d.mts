export type SetupStep = { id: string; title: string; detail: string; done: boolean; page: string };
export const SETUP_DISMISS_KEY: string;
export function setupSteps(facts: {
  connected: boolean;
  modelCount: number;
  launched: boolean;
  gatewayKeys: number;
  evaluated: boolean;
}): SetupStep[];
