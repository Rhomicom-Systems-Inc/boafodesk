import type * as config from '../config';

/**
 * The parser functions main uses, passed in rather than imported where they
 * are used, so tests can run the same code with a stand-in parser.
 */
export type SshParser = Pick<
  typeof config,
  | 'resolveHost'
  | 'importProfiles'
  | 'parseKnownHosts'
  | 'fingerprint'
  | 'formatKnownHostsLine'
  | 'removeKnownHost'
>;
