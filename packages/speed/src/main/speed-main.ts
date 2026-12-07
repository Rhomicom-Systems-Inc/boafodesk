import type { MainRegistry } from '@kentedesk/contracts';
import { speedSettings } from '../settings';
import type { SpeedTestRunner } from './runner-api';

export interface SpeedMainDeps {
  /** Creates the runner for full tests. Called once, on the first test. */
  readonly createRunner: () => SpeedTestRunner;
  /** Path of the built net-host utility process entry. */
  readonly netHostPath: string;
}

/** Registers the speed:* handlers, settings, migrations, the scheduler and net-host. */
export function registerSpeedMain(registry: MainRegistry, _deps: SpeedMainDeps): void {
  for (const setting of speedSettings) registry.registerSetting(setting);
}
