/**
 * Hardware probe for the settings → models card.
 *
 * The honest part is the `source` field: the core count really is detected from
 * the runtime, while GPU and RAM are fixed sample values in this build. The UI
 * shows which is which instead of presenting a mock as a measurement.
 */
export interface HardwareRow {
  labelKey: string;
  value: string;
  source: 'detected' | 'simulated';
}

export interface HardwareInfo {
  rows: HardwareRow[];
  /** Drives the "this machine can/cannot run a standard model" hint. */
  canRunStandard: boolean;
}

export function detectHardware(): HardwareInfo {
  const cores =
    typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 8;
  return {
    rows: [
      { labelKey: 'settings.hardware.cores', value: String(cores), source: 'detected' },
      { labelKey: 'settings.hardware.ram', value: '32 GB', source: 'simulated' },
      { labelKey: 'settings.hardware.gpu', value: 'Integrated GPU · 16 cores', source: 'simulated' },
      { labelKey: 'settings.hardware.vram', value: '16 GB shared', source: 'simulated' },
    ],
    canRunStandard: cores >= 8,
  };
}
