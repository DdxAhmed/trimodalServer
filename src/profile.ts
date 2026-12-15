export type FirmwareProfile = 'json' | 'aug4a';

/** standard gravity: aug4a reports acceleration in g */
export const G_TO_MS2 = 9.80665;
export const AUG4A_HEADER = 'time_ms,acc_x,acc_y,acc_z,hall,amps,rpm';

export interface ProfileInfo {
  name: FirmwareProfile;
  /** nominal sample rate of the firmware, null = whatever the device sends */
  expected_rate_hz: number | null;
  /** false: the firmware understands no stop/reset/heartbeat from the Jetson */
  commands_supported: boolean;
  /** false: lock/rsn are not in the stream */
  relay_reported: boolean;
  /** channels this firmware never sends */
  missing_channels: string[];
  /** native unit of acc_* on the wire */
  acc_unit: 'm/s^2' | 'g';
}

export function profileInfo(name: FirmwareProfile): ProfileInfo {
  return name === 'aug4a'
    ? { name, expected_rate_hz: 500, commands_supported: false, relay_reported: false, missing_channels: ['mic', 'temp', 'lock', 'rsn'], acc_unit: 'g' }
    : { name, expected_rate_hz: null, commands_supported: true, relay_reported: true, missing_channels: [], acc_unit: 'm/s^2' };
}
