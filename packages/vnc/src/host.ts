/**
 * The VNC bridge: runs inside the remote-host process as a
 * RemoteHostExtension. It signs in to VNC servers, filters what the tab sends
 * and passes the RFB stream over a MessagePort. Messages: ./shared/host-protocol.
 */
export { createVncBridge } from './host/bridge';
export * from './shared/host-protocol';
