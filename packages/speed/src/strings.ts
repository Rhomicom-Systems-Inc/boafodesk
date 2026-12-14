import type { TranslationResources } from '@boafodesk/contracts';

export const speedStrings: TranslationResources = {
  tabTitle: 'Speed',
  openDashboard: 'Speed: Open speed dashboard',

  // Settings titles (used by packages/speed/src/settings.ts)
  settingProvider: 'Speed test provider',
  settingLibreSpeedUrl: 'LibreSpeed server URL',
  settingScheduleMinutes: 'Minutes between scheduled speed tests',
  settingSkipOnBattery: 'Skip scheduled tests on battery',
  settingSkipOnMetered: 'Skip scheduled tests on metered networks',
  settingDashboardOnStartup: 'Open the speed dashboard at startup',
  settingRecordPublicIp: 'Record the public IP address of each test',

  // Providers
  'provider.cloudflare': 'Cloudflare',
  'provider.mlab': 'M-Lab',
  'provider.librespeed': 'LibreSpeed',
  providerLabel: 'Provider',
  providerNeedsUrl: 'LibreSpeed needs a server URL. Set one under Settings below.',
  providerUnavailable: '{{provider}} is not available right now.',
  providerUnavailableOption: '{{provider}} (not available)',
  providerNeedsUrlOption: '{{provider}} (needs a server URL)',

  // Header and scheduler
  runTest: 'Run test',
  cancelTest: 'Cancel test',
  scheduleOff: 'Schedule off',
  scheduleNext: 'Next test: {{time}}',
  scheduleLast: 'Last scheduled test: {{time}}',
  scheduleSkipped: 'Skipped at {{time}}: {{reason}}',
  scheduleLabel: 'Schedule status',
  'skip.battery': 'running on battery',
  'skip.metered': 'metered network',
  'skip.no-consent': 'privacy notice not accepted',
  'skip.unavailable': 'provider not available',
  'skip.busy': 'another test was running',
  'skip.offline': 'offline',

  // Test card
  testCardLabel: 'Speed test',
  lastResultLabel: 'Last result',
  testIdle: 'No test has run yet.',
  'phase.starting': 'Starting',
  'phase.latency': 'Measuring latency',
  'phase.download': 'Measuring download',
  'phase.upload': 'Measuring upload',
  'phase.done': 'Done',
  'phase.error': 'Failed',
  'phase.cancelled': 'Cancelled',
  progressLabel: 'Test progress',
  download: 'Download',
  upload: 'Upload',
  latency: 'Latency',
  jitter: 'Jitter',
  publicIp: 'Public IP',
  recordPublicIp: 'Record public IP',
  recordPublicIpHint:
    'Keeps the address the provider saw with each result on this computer, including scheduled tests. It shows in history exports.',
  testFailed: 'The test failed: {{message}}',
  startFailed:
    'The test could not start. Another test may be running, or the provider is not available.',
  loadFailed: 'Could not load speed data.',
  notMeasured: 'n/a',

  // Live chart
  liveHeading: 'Live traffic',
  liveChartLabel: 'Live throughput of this computer over the last 5 minutes',
  liveSummary: 'Now: receiving {{down}}, sending {{up}}.',
  liveSummaryEmpty: 'No live samples yet.',
  seriesReceive: 'Receive',
  seriesSend: 'Send',

  // History
  historyHeading: 'History',
  historyChartLabel: 'Speed test history for the selected range',
  historySummary:
    '{{count}} tests. Latest: download {{down}}, upload {{up}}, latency {{latency}}. Average: download {{avgDown}}, upload {{avgUp}}, latency {{avgLatency}}.',
  historyEmpty: 'No speed tests in this range yet. Run a test to start the history.',
  rangeLabel: 'Time range',
  'range.24h': '24 hours',
  'range.7d': '7 days',
  'range.30d': '30 days',
  'range.1y': '1 year',
  networkFilterLabel: 'Network',
  allNetworks: 'All networks',
  currentSuffix: '{{name}} (current)',
  exportCsv: 'Export CSV',
  exportSaved: 'Saved to {{path}}',
  exportFailed: 'Could not export the history.',
  axisMbps: 'Mbps',
  axisMs: 'ms',

  // Network kinds
  'kind.wifi': 'Wi-Fi',
  'kind.ethernet': 'Ethernet',
  'kind.cellular': 'Cellular',
  'kind.other': 'Other network',
  'kind.unknown': 'Unknown network',

  // Network panel
  networkPanelHeading: 'Network',
  networkPanelHint: 'Choose a network above to rename it, set its metered mode, or merge it.',
  networkName: 'Name',
  networkSave: 'Save name',
  networkReset: 'Reset name',
  networkNameEmpty: 'Enter a name, or use Reset name to show the detected label.',
  networkRenameFailed: 'Could not save the name.',
  meteredLabel: 'Metered mode',
  'metered.auto': 'Auto',
  'metered.yes': 'Metered',
  'metered.no': 'Not metered',
  meteredDetected: 'Auto detected: {{value}}.',
  'detected.yes': 'metered',
  'detected.no': 'not metered',
  'detected.unknown': 'unknown',
  meteredFailed: 'Could not change the metered mode.',
  mergeLabel: 'Merge into',
  mergeButton: 'Merge',
  mergeNone: 'No other network to merge into.',
  mergeChoose: 'Choose a network',
  mergeTitle: 'Merge {{from}} into {{into}}?',
  mergeDetail:
    'Every result of {{from}} moves to {{into}}, and {{from}} is removed. This cannot be undone.',
  mergeConfirm: 'Merge',
  mergeFailed: 'Could not merge the networks.',
  cancel: 'Cancel',

  // Settings section
  settingsHeading: 'Settings',
  settingsFailed: 'Could not save the setting.',
  libreSpeedUrlPlaceholder: 'https://librespeed.example/backend',
  libreSpeedUrlSave: 'Save',
  libreSpeedUrlInvalid: 'Enter a URL that starts with http:// or https://, or leave it empty.',
  scheduleLabelSetting: 'Scheduled tests',
  'schedule.off': 'Off',
  'schedule.minutes': 'Every {{count}} minutes',
  'schedule.hour': 'Every hour',
  'schedule.hours': 'Every {{count}} hours',
  'schedule.day': 'Every day',
  'schedule.custom': 'Every {{count}} minutes (custom)',

  // Privacy notice
  consentTitle: 'Before testing with {{provider}}',
  'consent.cloudflare':
    'Cloudflare runs the test on its own servers. It sees your IP address and the test traffic, and it may keep server logs. Boafodesk does not send Cloudflare your results.',
  'consent.mlab':
    'M-Lab runs the test on its own servers. It publishes every test, including your IP address, as open data.',
  'consent.librespeed':
    'LibreSpeed tests go to the server you set. Whoever runs that server sees your IP address and the test traffic.',
  consentAccept: 'Accept and continue',
  consentDecline: 'Use another provider',
};
