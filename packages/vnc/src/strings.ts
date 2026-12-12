import type { TranslationResources } from '@boafodesk/contracts';

export const vncStrings: TranslationResources = {
  tabTitle: 'VNC',
  newConnection: 'VNC: New connection',

  // Connect form
  connectionsLabel: 'Saved VNC connections',
  noProfiles: 'No VNC connections saved yet.',
  quickConnect: 'Quick connect',
  editorTitleNew: 'Save a connection',
  editorTitleEdit: 'Edit {{name}}',
  name: 'Name',
  host: 'Host',
  port: 'Port',
  route: 'Route',
  routeDirect: 'Direct (not encrypted)',
  routeSsh: 'Through SSH: {{name}}',
  password: 'Password',
  passwordSavedHint: 'A password is saved. Leave this empty to keep it.',
  passwordOptionalHint: 'Optional. Saved in the vault.',
  clearPassword: 'Remove saved password',
  passwordWillClear: 'The saved password will be removed when you save.',
  connect: 'Connect',
  connectTo: 'Connect to {{name}}',
  edit: 'Edit',
  editProfile: 'Edit {{name}}',
  delete: 'Delete',
  deleteProfile: 'Delete {{name}}',
  deleteConfirm: 'Delete "{{name}}"?',
  deleteDetail: 'Its saved password is deleted too.',
  saveConnection: 'Save connection',
  newProfile: 'New connection',
  cancel: 'Cancel',
  'error.host': 'Enter a host name or address without spaces.',
  'error.port': 'Enter a port from 1 to 65535.',
  'error.route': 'Choose how to reach the server.',
  'error.name': 'Enter a name for the connection.',
  profileNotFound: 'That saved connection no longer exists.',

  // Direct route warning
  directWarning: 'This connection is not encrypted',
  directWarningDetail:
    'VNC has no encryption and does not check the identity of the server. Anyone on the network between you and {{server}} can read the screen and what you type, and can pretend to be the server. Use a route through SSH when you can.',
  directWarningConnect: 'Connect anyway',

  // Connecting and the session
  connectingTo: 'Connecting to {{target}}',
  'state.connecting': 'Connecting...',
  'state.authenticating': 'Signing in...',
  'state.ready': 'Connected.',
  connectedTo: 'Connected to {{name}}',
  'closeReason.auth-failed': 'The server refused the password.',
  'closeReason.unsupported-auth':
    'The server asks for a kind of sign-in this app does not support. Only no password and a VNC password work.',
  'closeReason.not-vnc': 'The other end did not answer like a VNC server.',
  'closeReason.unreachable': 'The server could not be reached.',
  'closeReason.lost': 'The connection was lost.',
  'closeReason.closed': 'The connection was closed.',
  sessionGone: 'This connection is no longer open.',
  reconnect: 'Reconnect',
  otherConnection: 'Other connection',
  loadFailed: 'The VNC viewer could not be loaded: {{message}}',

  // Toolbar
  toolbarLabel: 'VNC controls',
  viewOnly: 'View only',
  control: 'Control',
  controlToggle: 'Control the remote desktop',
  scaleToFit: 'Scale to fit',
  sendCtrlAltDel: 'Send Ctrl+Alt+Del',
  sendClipboard: 'Send my clipboard',
  receiveClipboard: 'Receive its clipboard',
  disconnect: 'Disconnect',
  screenLabel: 'Remote desktop',

  // Password prompt
  promptTitle: 'Password for {{server}}',
  promptRetry: 'The server refused that password. Enter it again.',
  promptSave: 'Save password',
  promptSubmit: 'Sign in',

  clipboardTooLong: 'The text is too long to copy.',
  closeRiskConnected: 'The VNC connection {{title}} is open',
  clipboardFailed: 'The clipboard could not be used: {{message}}',
};
