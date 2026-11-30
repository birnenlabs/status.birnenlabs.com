import {CustomCss, DefaultConfig, RefreshResult, ScheduledModuleInterface} from '../interface';

const DEFAULT_ACTIVE_COLOR = '#33ccff';
const DEFAULT_IDLE_THRESHOLD_W = 2;
// Text presentation selector (\uFE0E) ensures CSS color applies instead of color emoji rendering.
const LIGHTNING_ICON = '\u26A1\uFE0E';

const CONFIG: DefaultConfig = {
  version: 0,
  mergeStrategy: 'DEFAULT_WITH_STORED_EXCLUSIVE',
  help:
    'Displays power consumption from a Shelly Gen2+ smart plug using Shelly Cloud API v2. ' +
    'Server and Auth Key can be found in Shelly Smart Control -> User Settings -> Authorization Cloud Key. ' +
    'Device ID can be found in Device Settings -> Device Information.',
  helpTemplate: {
    server: 'Shelly Cloud server hostname, e.g. "shelly-248-eu.shelly.cloud".',
    authKey: 'Shelly Cloud Authorization Key.',
    deviceId: 'Shelly Device ID.',
    switchId: 'Channel / switch index (default: "0").',
    idleThresholdW:
      'Power threshold in watts below or equal to which the plug is treated as idle and shown as a lightning icon (default: "2").',
    activeColor: 'Text color for the active icon and power value (CSS color, default: "#33ccff").',
    label: 'Optional prefix displayed before the icon or power reading, e.g. "Charger".',
  },
  template: {
    server: 'shelly-248-eu.shelly.cloud',
    authKey: '',
    deviceId: '',
    switchId: '0',
    idleThresholdW: String(DEFAULT_IDLE_THRESHOLD_W),
    activeColor: DEFAULT_ACTIVE_COLOR,
    label: '',
  },
};

interface ShellySwitchStatus {
  output?: boolean;
  apower?: number;
  voltage?: number;
  current?: number;
  aenergy?: {
    total?: number;
  };
  temperature?: {
    tC?: number;
  };
}

interface ShellyDeviceStatus {
  [key: string]: ShellySwitchStatus | unknown;
}

interface ShellyDeviceResponse {
  id: string;
  online?: number | boolean;
  status?: ShellyDeviceStatus;
}

interface ShellyErrorResponse {
  error?: string;
}

/**
 * Implements ScheduledModuleInterface
 */
export class ShellyModule extends ScheduledModuleInterface {
  #server = '';
  #authKey = '';
  #deviceId = '';
  #switchId = '0';
  #idleThresholdW = DEFAULT_IDLE_THRESHOLD_W;
  #label = '';

  /**
   * Constructor
   */
  constructor() {
    super(1, ShellyModule.#createCss(DEFAULT_ACTIVE_COLOR));
  }

  /**
   * @return {Promise<RefreshResult>}
   */
  override refresh(): Promise<RefreshResult> {
    if (!this.#server || !this.#authKey || !this.#deviceId) {
      return Promise.reject(
        new Error('Shelly server, authKey or deviceId is not set. Please go to the settings page.'),
      );
    }

    const consoleLog = `ShellyModule.refresh() ${new Date().toLocaleTimeString([], {timeStyle: 'short'})}`;
    console.time(consoleLog);
    console.groupCollapsed(consoleLog);

    const url = `https://${this.#server}/v2/devices/api/get?auth_key=${encodeURIComponent(this.#authKey)}`;

    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ids: [this.#deviceId],
        select: ['status'],
      }),
    })
      .then((response) => {
        if (!response.ok) {
          throw new Error(`Shelly API error: HTTP ${response.status}`);
        }
        return response.json();
      })
      .then((jsonResponse: ShellyDeviceResponse[] | ShellyErrorResponse) => {
        if (!Array.isArray(jsonResponse)) {
          throw new Error(jsonResponse.error || 'Unexpected Shelly API response.');
        }

        const device = jsonResponse.find((d) => d.id === this.#deviceId) ?? jsonResponse[0];
        if (!device) {
          throw new Error(`Shelly device "${this.#deviceId}" not found.`);
        }

        return this.#deviceToRefreshResult(device);
      })
      .finally(() => console.groupEnd())
      .finally(() => console.timeEnd(consoleLog));
  }

  #deviceToRefreshResult(device: ShellyDeviceResponse): RefreshResult {
    if (device.online === 0 || device.online === false) {
      return {items: []};
    }

    const status = device.status;
    if (!status) {
      throw new Error(`No status returned for Shelly device "${this.#deviceId}".`);
    }

    const switchStatus = this.#extractSwitchStatus(status);
    if (!switchStatus || typeof switchStatus.apower !== 'number') {
      throw new Error(`Power data not found for switch:${this.#switchId}.`);
    }

    if (switchStatus.output === false) {
      return {items: []};
    }

    const prefix = this.#label ? `${this.#label} ` : '';
    const power = Math.round(switchStatus.apower * 10) / 10;
    const isIdle = switchStatus.apower <= this.#idleThresholdW;
    const extendedValue: string[] = [];

    if (isIdle) {
      extendedValue.push(`${power}W`);
    }
    if (typeof switchStatus.voltage === 'number') {
      extendedValue.push(`${switchStatus.voltage.toFixed(1)}V`);
    }
    if (typeof switchStatus.current === 'number') {
      extendedValue.push(`${switchStatus.current.toFixed(2)}A`);
    }
    if (typeof switchStatus.aenergy?.total === 'number') {
      extendedValue.push(`${(switchStatus.aenergy.total / 1000).toFixed(2)}kWh`);
    }
    if (typeof switchStatus.temperature?.tC === 'number') {
      extendedValue.push(`${switchStatus.temperature.tC.toFixed(1)}°C`);
    }

    return {
      items: [
        {
          value: isIdle ? `${prefix}${LIGHTNING_ICON}` : `${prefix}${power}W`,
          ...(extendedValue.length > 0 && {extendedValue}),
          classNames: ['active'],
        },
      ],
    };
  }

  #extractSwitchStatus(status: ShellyDeviceStatus): ShellySwitchStatus | undefined {
    const candidate = status[`switch:${this.#switchId}`] ?? status[`pm1:${this.#switchId}`];
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      return candidate as ShellySwitchStatus;
    }
    return undefined;
  }

  static #createCss(activeColor: string): CustomCss[] {
    return [
      {
        className: 'active',
        color: activeColor,
      },
    ];
  }

  override getDefaultConfig(): DefaultConfig {
    return CONFIG;
  }

  override setConfig(config: Record<string, string>): void {
    this.#server = (config['server'] || '')
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/\/+$/, '');
    this.#authKey = (config['authKey'] || '').trim();
    this.#deviceId = (config['deviceId'] || '').trim();
    this.#switchId = (config['switchId'] || '0').trim() || '0';
    const parsedThreshold = Number.parseFloat(config['idleThresholdW'] || '');
    this.#idleThresholdW = Number.isNaN(parsedThreshold) ? DEFAULT_IDLE_THRESHOLD_W : parsedThreshold;
    this.#label = (config['label'] || '').trim();
    this.css = ShellyModule.#createCss(config['activeColor'] || DEFAULT_ACTIVE_COLOR);
  }
}
