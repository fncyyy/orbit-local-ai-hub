export function documentTitle(state: {
  connected: boolean;
  running: boolean;
  processRunning: boolean;
  sleeping?: boolean;
  model?: string | null;
  tokensPerSecond?: number | null;
  activeJob?: string | null;
}): string;
