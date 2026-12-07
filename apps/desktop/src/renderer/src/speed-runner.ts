import { startRunner, windowPortBridge } from '@kentedesk/speed/runner';

startRunner(windowPortBridge(window));
