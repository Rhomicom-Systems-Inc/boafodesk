/**
 * Entry point of the scan-host utility process, which runs the probes of a
 * scan (ping, TCP connects, name queries) off the main process. Main starts
 * it with utilityProcess.fork when a scan starts and stops it when idle.
 */
export {};
