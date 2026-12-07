import { startRunner, type RunnerBridge } from '@kentedesk/speed/runner';

declare global {
  interface Window {
    readonly kentedeskSpeedRunner: RunnerBridge;
  }
}

startRunner(window.kentedeskSpeedRunner);
