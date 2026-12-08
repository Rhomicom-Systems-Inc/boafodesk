import { ipcRenderer } from 'electron';

/**
 * Preload of the hidden speed-test page. It only passes on the MessagePort
 * main sends; the page has no other way to reach main, and nothing is exposed
 * on the window. The names match RUNNER_PORT_CHANNEL in packages/speed
 * runner-window.ts and RUNNER_PORT_MESSAGE in its runner/bridge.ts.
 */
const PORT_CHANNEL = 'speed-runner:port';
const PORT_MESSAGE = 'boafodesk-speed-runner-port';

ipcRenderer.once(PORT_CHANNEL, (event) => {
  const [port] = event.ports;
  if (port) window.postMessage(PORT_MESSAGE, '*', [port]);
});
