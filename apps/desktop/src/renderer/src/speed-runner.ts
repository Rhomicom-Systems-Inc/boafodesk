import { startRunner, windowPortBridge } from '@boafodesk/speed/runner';

startRunner(windowPortBridge(window));
