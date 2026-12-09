import type { SettingsAccess, SpeedProviderId, SpeedProviderInfo } from '@boafodesk/contracts';
import { button, el, field, setOptions, uniqueId, type Translate } from './dom';

export const SCHEDULE_CHOICES = [0, 15, 30, 60, 120, 240, 360, 720, 1440] as const;
const PROVIDERS: readonly SpeedProviderId[] = ['cloudflare', 'mlab', 'librespeed'];
const URL_PATTERN = /^https?:\/\/[^\s/?#]+/i;

export interface SettingsPanelDeps {
  readonly settings: SettingsAccess;
  readonly t: Translate;
  /** Providers as last reported by main. */
  readonly providers: () => readonly SpeedProviderInfo[];
  /** Shows the privacy notice if needed. Resolves true when the provider may be used. */
  readonly ensureConsent: (provider: SpeedProviderId) => Promise<boolean>;
  /** Called after the LibreSpeed URL changed, because availability depends on it. */
  readonly onUrlChanged: () => void;
}

export function scheduleLabel(minutes: number, t: Translate): string {
  if (minutes === 0) return t('schedule.off');
  if (minutes === 1440) return t('schedule.day');
  if (minutes === 60) return t('schedule.hour');
  if (minutes > 60 && minutes % 60 === 0) return t('schedule.hours', { count: minutes / 60 });
  return t('schedule.minutes', { count: minutes });
}

/** The speed settings, shown in the tab because the app has no settings tab yet. */
export class SettingsPanel {
  readonly element: HTMLElement;
  private readonly provider = el('select', {});
  private readonly url = el('input', {
    type: 'text',
    class: 'kd-input',
    inputmode: 'url',
    autocomplete: 'off',
  });
  private readonly urlSave: HTMLButtonElement;
  private readonly schedule = el('select', {});
  private readonly battery = el('input', { type: 'checkbox' });
  private readonly metered = el('input', { type: 'checkbox' });
  private readonly startup = el('input', { type: 'checkbox' });
  private readonly message: HTMLElement;
  private readonly unsubscribe: (() => void)[] = [];

  constructor(private readonly deps: SettingsPanelDeps) {
    const { t, settings } = deps;
    const headingId = uniqueId('kd-speed-settings-heading');
    const urlId = uniqueId('kd-speed-field');
    const messageId = uniqueId('kd-speed-settings-message');
    this.url.id = urlId;
    this.url.placeholder = t('libreSpeedUrlPlaceholder');
    this.url.setAttribute('aria-describedby', messageId);
    this.urlSave = button(t('libreSpeedUrlSave'), () => void this.changeUrl());
    this.message = el('div', { id: messageId, role: 'alert' });
    this.element = el(
      'section',
      { class: 'kd-speed-section kd-card', 'aria-labelledby': headingId },
      el('h3', { id: headingId }, t('settingsHeading')),
      el(
        'div',
        { class: 'kd-speed-form' },
        field(t('settingProvider'), this.provider),
        el(
          'div',
          { class: 'kd-field kd-speed-field' },
          el('label', { for: urlId }, t('settingLibreSpeedUrl')),
          el('div', { class: 'kd-speed-url-row' }, this.url, this.urlSave),
        ),
        field(t('settingScheduleMinutes'), this.schedule),
      ),
      el(
        'div',
        { class: 'kd-speed-checks' },
        field(t('settingSkipOnBattery'), this.battery),
        field(t('settingSkipOnMetered'), this.metered),
        field(t('settingDashboardOnStartup'), this.startup),
      ),
      this.message,
    );
    this.provider.addEventListener('change', () => void this.changeProvider());
    this.url.addEventListener('change', () => void this.changeUrl());
    this.url.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') void this.changeUrl();
    });
    this.schedule.addEventListener('change', () => {
      void this.save('speed.scheduleMinutes', Number(this.schedule.value));
    });
    this.bindCheckbox(this.battery, 'speed.skipOnBattery');
    this.bindCheckbox(this.metered, 'speed.skipOnMetered');
    this.bindCheckbox(this.startup, 'speed.dashboardOnStartup');
    this.refresh();
    for (const key of [
      'speed.provider',
      'speed.libreSpeedUrl',
      'speed.scheduleMinutes',
      'speed.skipOnBattery',
      'speed.skipOnMetered',
      'speed.dashboardOnStartup',
    ]) {
      this.unsubscribe.push(settings.onChange(key, () => this.refresh()));
    }
  }

  /** Redraws the provider options, e.g. after availability changed. */
  refresh(): void {
    const { t, settings, providers } = this.deps;
    const info = providers();
    setOptions(
      this.provider,
      PROVIDERS.map((id) => {
        const available = info.find((item) => item.id === id)?.available !== false;
        const name = t(`provider.${id}`);
        return {
          value: id,
          label: available
            ? name
            : t(id === 'librespeed' ? 'providerNeedsUrlOption' : 'providerUnavailableOption', {
                provider: name,
              }),
          disabled: !available,
        };
      }),
      settings.get<string>('speed.provider'),
    );
    if (document.activeElement !== this.url)
      this.url.value = settings.get<string>('speed.libreSpeedUrl');
    const minutes = settings.get<number>('speed.scheduleMinutes');
    const choices: number[] = [...SCHEDULE_CHOICES];
    if (!choices.includes(minutes)) choices.push(minutes);
    setOptions(
      this.schedule,
      choices.map((value) => ({
        value: String(value),
        label: SCHEDULE_CHOICES.includes(value as (typeof SCHEDULE_CHOICES)[number])
          ? scheduleLabel(value, t)
          : t('schedule.custom', { count: value }),
      })),
      String(minutes),
    );
    this.battery.checked = settings.get<boolean>('speed.skipOnBattery');
    this.metered.checked = settings.get<boolean>('speed.skipOnMetered');
    this.startup.checked = settings.get<boolean>('speed.dashboardOnStartup');
  }

  dispose(): void {
    for (const stop of this.unsubscribe.splice(0)) stop();
  }

  private bindCheckbox(box: HTMLInputElement, key: string): void {
    box.addEventListener('change', () => {
      void this.save(key, box.checked);
    });
  }

  private showError(text: string | null): void {
    this.message.replaceChildren(
      ...(text === null ? [] : [el('p', { class: 'kd-speed-error' }, text)]),
    );
  }

  private async save(key: string, value: unknown): Promise<boolean> {
    try {
      await this.deps.settings.set(key, value);
      this.showError(null);
      return true;
    } catch {
      this.showError(this.deps.t('settingsFailed'));
      this.refresh();
      return false;
    }
  }

  private async changeProvider(): Promise<void> {
    const chosen = this.provider.value as SpeedProviderId;
    if (!(await this.deps.ensureConsent(chosen))) {
      this.refresh();
      return;
    }
    await this.save('speed.provider', chosen);
  }

  private async changeUrl(): Promise<void> {
    const value = this.url.value.trim();
    if (value !== '' && !URL_PATTERN.test(value)) {
      this.showError(this.deps.t('libreSpeedUrlInvalid'));
      this.url.setAttribute('aria-invalid', 'true');
      return;
    }
    this.url.removeAttribute('aria-invalid');
    if (await this.save('speed.libreSpeedUrl', value)) this.deps.onUrlChanged();
  }
}
