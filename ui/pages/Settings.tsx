import { useEffect, useState } from 'preact/hooks';
import { type SettingsResponse, api, loginWithToken, useLive } from '../api.js';
import { useBusy } from '../components/forms.js';

const TABS = ['MQTT', 'Receiver', 'Home Assistant', 'Frontend', 'About'] as const;
type Tab = (typeof TABS)[number];

interface Form {
  serial: { port: string };
  mqtt: { server: string; user: string; password: string; base_topic: string };
  homeassistant: { enabled: boolean; discovery_topic: string };
  frontend: { port: number; auth_token: string };
}

function toForm(s: SettingsResponse['settings']): Form {
  return {
    serial: { ...s.serial },
    mqtt: { server: s.mqtt.server, user: s.mqtt.user ?? '', password: '', base_topic: s.mqtt.base_topic },
    homeassistant: { ...s.homeassistant },
    frontend: { port: s.frontend.port, auth_token: '' },
  };
}

export function Settings() {
  const { status } = useLive();
  const [loaded, setLoaded] = useState<SettingsResponse | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [clearAuthToken, setClearAuthToken] = useState(false);
  const [tab, setTab] = useState<Tab>('MQTT');
  const [notice, setNotice] = useState('');
  const { busy, error, run } = useBusy();

  const load = () =>
    api<SettingsResponse>('settings').then((r) => {
      setLoaded(r);
      setForm(toForm(r.settings));
      setClearAuthToken(false);
    });
  useEffect(() => void load(), []);
  if (!loaded || !form) return <span class="loading loading-spinner" />;

  const set = <S extends keyof Form>(section: S, key: keyof Form[S], value: unknown) =>
    setForm({ ...form, [section]: { ...form[section], [key]: value } });

  // A text input bound to form[section][key]; disabled when an env var sets it.
  const text = <S extends keyof Form>(
    section: S,
    key: keyof Form[S] & string,
    label: string,
    help?: string,
    type: 'text' | 'password' | 'number' = 'text',
    extraDisabled = false,
  ) => {
    const env = loaded.overrides.includes(`${section}.${key}`);
    return (
      <>
        <legend class="fieldset-legend">{label}</legend>
        <input
          class="input w-full"
          type={type as 'text'} // Preact types each input type separately
          value={String(form[section][key] ?? '')}
          disabled={env || extraDisabled}
          onInput={(e) => set(section, key, type === 'number' ? Number(e.currentTarget.value) : e.currentTarget.value)}
        />
        {env ? (
          <p class="label">Set by WMBUS2MQTT_{`${section}_${key}`.toUpperCase()}</p>
        ) : (
          help && <p class="label whitespace-normal">{help}</p>
        )}
      </>
    );
  };

  const save = () =>
    run(async () => {
      const nextToken = clearAuthToken ? '' : form.frontend.auth_token || undefined;
      const body = {
        ...form,
        // Empty secret fields keep the stored values unless explicitly cleared.
        mqtt: { ...form.mqtt, password: form.mqtt.password || undefined },
        frontend: { ...form.frontend, auth_token: nextToken },
      };
      const result = await api<{ restartRequired: boolean }>('settings', { method: 'PUT', body });
      if (nextToken !== undefined) loginWithToken(nextToken);
      setNotice(
        result.restartRequired
          ? 'Saved. Restart the container for the new frontend port to take effect.'
          : 'Saved and applied.',
      );
      await load();
    });

  return (
    <div class="flex flex-col gap-4">
      <h1 class="text-2xl font-semibold">Settings</h1>
      <div role="tablist" class="tabs tabs-border">
        {TABS.map((t) => (
          <button key={t} role="tab" class={`tab ${tab === t ? 'tab-active' : ''}`} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      <div class="bg-base-100 border border-base-300 rounded-box p-4 max-w-2xl">
        {tab === 'MQTT' && (
          <fieldset class="fieldset">
            {text('mqtt', 'server', 'Server', 'e.g. mqtt://mosquitto:1883 or mqtts://broker:8883')}
            {text('mqtt', 'user', 'User', 'Leave empty for an anonymous connection')}
            {text(
              'mqtt',
              'password',
              'Password',
              loaded.settings.mqtt.hasPassword ? 'A password is stored. Leave empty to keep it.' : undefined,
              'password',
            )}
            {text('mqtt', 'base_topic', 'Base topic', 'Old retained topics are not deleted when this changes')}
          </fieldset>
        )}
        {tab === 'Receiver' && (
          <fieldset class="fieldset">
            {text('serial', 'port', 'Serial port', 'Inside the container, usually /dev/ttyACM0 (mapped in docker-compose)')}
          </fieldset>
        )}
        {tab === 'Home Assistant' && (
          <fieldset class="fieldset">
            <label class="label gap-2 text-base-content">
              <input
                type="checkbox"
                class="toggle"
                checked={form.homeassistant.enabled}
                disabled={loaded.overrides.includes('homeassistant.enabled')}
                onChange={(e) => set('homeassistant', 'enabled', e.currentTarget.checked)}
              />
              Publish MQTT discovery for Home Assistant
            </label>
            {text('homeassistant', 'discovery_topic', 'Discovery topic', 'Must match the discovery prefix in Home Assistant')}
          </fieldset>
        )}
        {tab === 'Frontend' && (
          <fieldset class="fieldset">
            {text('frontend', 'port', 'Port', 'Takes effect after a container restart', 'number')}
            {text(
              'frontend',
              'auth_token',
              'Auth token',
              loaded.settings.frontend.hasAuthToken
                ? 'A token is stored. Leave empty to keep it.'
                : 'Require this token to open the web UI and call /api/*',
              'password',
              clearAuthToken,
            )}
            {loaded.settings.frontend.hasAuthToken && !loaded.overrides.includes('frontend.auth_token') && (
              <label class="label gap-2">
                <input
                  type="checkbox"
                  class="checkbox checkbox-sm"
                  checked={clearAuthToken}
                  onChange={(e) => setClearAuthToken(e.currentTarget.checked)}
                />
                Remove the auth token
              </label>
            )}
          </fieldset>
        )}
        {tab === 'About' && status && (
          <table class="table table-sm">
            <tbody>
              <tr>
                <th class="font-normal opacity-60 w-48">wmbus2mqtt</th>
                <td>{status.version}</td>
              </tr>
              <tr>
                <th class="font-normal opacity-60">Receiver firmware</th>
                <td>
                  {status.adapter.hello
                    ? `${status.adapter.hello.fw}, ${status.adapter.hello.radio} version ${status.adapter.hello.version}, ${(status.adapter.hello.freq_hz / 1e6).toFixed(2)} MHz`
                    : 'not connected'}
                </td>
              </tr>
              <tr>
                <th class="font-normal opacity-60">wmbusmeters</th>
                <td>{status.wmbusmeters ?? 'unknown'}</td>
              </tr>
              <tr>
                <th class="font-normal opacity-60">Data directory</th>
                <td>
                  <code>{status.dataDir}</code>
                </td>
              </tr>
            </tbody>
          </table>
        )}
        {tab !== 'About' && (
          <>
            {error && <div class="alert alert-error mt-3">{error}</div>}
            {notice && !error && <div class="alert alert-success mt-3">{notice}</div>}
            <button class="btn btn-primary mt-4" onClick={save} disabled={busy}>
              Save
            </button>
          </>
        )}
      </div>
    </div>
  );
}
