import { useLocation } from 'preact-iso';
import { useLive, useNow } from '../api.js';
import { ago, isLate, primary, showReading } from '../format.js';

export function Meters() {
  const { meters, heard } = useLive();
  const { route } = useLocation();
  const now = useNow();
  return (
    <div class="flex flex-col gap-4">
      <h1 class="text-2xl font-semibold">
        Meters <span class="text-base font-normal opacity-60">{meters.length}</span>
      </h1>
      {meters.length === 0 ? (
        <div class="alert">
          No meters added yet.{' '}
          <a class="link" href="/listen">
            Pick one from the meters in range.
          </a>
        </div>
      ) : (
        <div class="overflow-x-auto bg-base-100 border border-base-300 rounded-box">
          <table class="table table-sm">
            <thead>
              <tr>
                <th>Name</th>
                <th>ID</th>
                <th>Manufacturer</th>
                <th>Driver</th>
                <th>Medium</th>
                <th>Value</th>
                <th>RSSI</th>
                <th>Last seen</th>
              </tr>
            </thead>
            <tbody>
              {meters.map((m) => {
                const h = heard[m.id];
                const late = h ? isLate(h.lastSeen, h.intervalS, now) : true;
                return (
                  <tr key={m.id} class="hover:bg-base-200 cursor-pointer" onClick={() => route(`/meters/${m.id}`)}>
                    <td class="font-medium">
                      <a href={`/meters/${m.id}`}>{m.name}</a>
                      {m.hasKey && <span class="badge badge-ghost badge-xs ml-2">key</span>}
                    </td>
                    <td class="font-mono">{m.id}</td>
                    <td>{h?.manufacturer ?? ''}</td>
                    <td>{m.driver}</td>
                    <td>{String(h?.decoded?.media ?? h?.typeName ?? '')}</td>
                    <td class="tabular-nums">{showReading(primary(h?.decoded))}</td>
                    <td class="tabular-nums">{h?.rssi ?? ''}</td>
                    <td class={late ? 'text-warning' : ''}>{h ? ago(h.lastSeen, now) : 'not heard'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
