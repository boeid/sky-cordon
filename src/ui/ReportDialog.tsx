/** The after-action report. */
import { useState } from 'preact/hooks';

import type { Store } from '../state/types';
import { Icon } from './icons';
import { THREAT_KINDS, THREAT_NAMES, unitLabel } from './labels';

/** How much of the end of a battle the report offers to show again. */
const REWIND_S = 30;

export function ReportDialog({ store }: { store: Store }) {
  const [hidden, setHidden] = useState(false);
  const report = store.report.value;
  if (!report) return null;
  if (hidden) {
    return (
      <button type="button" class="sc-btn sc-primary sc-show-report" onClick={() => setHidden(false)}>
        Show report
      </button>
    );
  }
  const scenario = store.scenario.value;
  const catalog = store.catalog.value;
  return (
    <div class="sc-backdrop">
      <section class="sc-dialog sc-panel" role="dialog" aria-label="Report">
        <header class="sc-head sc-report-head">
          <span class="sc-stars" aria-label={`${report.stars} of 3 stars`}>
            {[1, 2, 3].map((n) => (
              <span key={n} class={n <= report.stars ? 'sc-star-on' : 'sc-star-off'}>
                <Icon name="star" size={26} filled={n <= report.stars} />
              </span>
            ))}
          </span>
          <h2>Score {report.score}</h2>
          <button type="button" class="sc-btn" onClick={() => setHidden(true)}>
            View map
          </button>
        </header>
        <div class="sc-scroll sc-report-body">
          <div>
            <table class="sc-table">
              <thead>
                <tr>
                  <th scope="col">Threat</th>
                  <th scope="col">Launched</th>
                  <th scope="col">Destroyed</th>
                  <th scope="col">Got through</th>
                  <th scope="col">Crashed</th>
                </tr>
              </thead>
              <tbody>
                {THREAT_KINDS.map((kind) => {
                  const tally = report.threats[kind];
                  return (
                    <tr key={kind} class={tally.launched === 0 ? 'sc-dim' : ''}>
                      <th scope="row">{THREAT_NAMES[kind]}</th>
                      <td>{tally.launched}</td>
                      <td>{tally.destroyed}</td>
                      <td class={tally.impacted > 0 ? 'sc-red-text' : ''}>{tally.impacted}</td>
                      <td>{tally.crashed}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p>
              Interceptors fired {report.interceptors.fired}, hits {report.interceptors.hits}
            </p>
            {report.gun.bursts > 0 && (
              <p>
                Gun bursts {report.gun.bursts}, hits {report.gun.hits}
              </p>
            )}
          </div>
          <div>
            <h3>Sites</h3>
            <ul class="sc-sites">
              {report.sites.map((s) => (
                <li key={s.id}>
                  <span class="sc-ellipsis">{unitLabel(scenario, catalog, s.id)}</span>
                  <span>{s.hp <= 0 ? 'destroyed' : `${Math.ceil(s.hp)} / ${s.maxHp}`}</span>
                  <span class="sc-bar">
                    <i style={{ width: `${Math.max(0, Math.min(100, (100 * s.hp) / s.maxHp))}%` }} />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
        <footer class="sc-row sc-dialog-foot">
          <button type="button" class="sc-btn" onClick={() => store.endRun()}>
            Back to planning
          </button>
          <button type="button" class="sc-btn" onClick={() => store.rewind(REWIND_S)}>
            Rewind {REWIND_S} s
          </button>
          <button type="button" class="sc-btn sc-primary" onClick={() => void store.startRun()}>
            Run again
          </button>
        </footer>
      </section>
    </div>
  );
}
