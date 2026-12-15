export const TRIP_REASONS: Record<number, string> = {
  0: 'none',
  1: 'overcurrent',
  2: 'cross-domain vote',
  3: 'stop from Jetson',
  4: 'heartbeat lost',
};
export const reasonText = (rsn: number): string => TRIP_REASONS[rsn] ?? `unknown (${rsn})`;
