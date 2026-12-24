/** Details and controls of whatever is selected. */
import type { ComponentChildren } from 'preact';

import { displayUnit, getCatalogValue, toDisplayValue } from '../game';
import type {
  CatalogField,
  DefenceSpec,
  FanNumber,
  ScenarioDefence,
  ScenarioLauncher,
  ScenarioSite,
  StrikeOrder,
} from '../game';
import type { Store } from '../state/types';
import { TURN_STEP_DEG, canHit, fanText, speedText, turnedFacing } from './capabilities';
import { Segmented, Stepper } from './controls';
import { PANEL_SPEED_STEP_KMH, speedField, stepEntry, stepValue, typedEntry } from './editorValues';
import { fanStatus, secondsLeft } from './fans';
import { FiringLine } from './FiringLine';
import { formatHeight, formatNumber, formatPercent, formatTimeLeft } from './format';
import { useRunFrame } from './hooks';
import { Icon, ThreatIcon, UnitIcon } from './icons';
import { THREAT_NAMES, kindName, unitLabel } from './labels';
import { loadText, missilesLeft, standBoxes } from './stands';
import type { StandBox } from './stands';
import type { EditorTarget } from './UnitEditor';

export const COVERAGE_HEIGHTS: readonly { value: number; text: string }[] = [
  { value: 50, text: '50 m' },
  { value: 500, text: '500 m' },
  { value: 5000, text: '5 km' },
  { value: 20000, text: '20 km' },
];

function Frame({
  store,
  title,
  icon,
  side,
  children,
  actions,
  onCollapse,
}: {
  store: Store;
  title: string;
  icon: ComponentChildren;
  side: 'blue' | 'red';
  children: ComponentChildren;
  /** Buttons that stay in view under the scrolling part. */
  actions?: ComponentChildren;
  onCollapse: () => void;
}) {
  return (
    <section class={`sc-panel sc-inspector sc-${side}`} aria-label="Selection">
      <header class="sc-head">
        <button type="button" class="sc-btn sc-icon-btn" aria-label="Hide this panel" onClick={onCollapse}>
          <Icon name="forward" />
        </button>
        <span class="sc-head-icon">{icon}</span>
        <h2>{title}</h2>
        <button type="button" class="sc-btn sc-icon-btn" aria-label="Close" onClick={() => store.select(null)}>
          <Icon name="close" />
        </button>
      </header>
      <div class="sc-scroll sc-body">{children}</div>
      {actions && <footer class="sc-actions">{actions}</footer>}
    </section>
  );
}

function Facts({ rows }: { rows: readonly (readonly [string, ComponentChildren])[] }) {
  return (
    <dl class="sc-facts">
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function EditButtons({ store, id, extra }: { store: Store; id: string; extra?: ComponentChildren }) {
  return (
    <div class="sc-row">
      {extra}
      <button type="button" class="sc-btn" onClick={() => store.setTool({ type: 'move', id })}>
        Move
      </button>
      <button type="button" class="sc-btn sc-danger" onClick={() => void store.removeUnit(id)}>
        Delete
      </button>
    </div>
  );
}

interface Details {
  store: Store;
  onCollapse: () => void;
  /** Opens the unit editor on one kind. */
  onEditNumbers: (target: EditorTarget) => void;
}

function EditNumbers({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" class="sc-btn sc-edit-numbers" onClick={onClick}>
      <Icon name="edit" size={16} />
      Edit numbers
    </button>
  );
}

/** How fast this kind's rockets or missiles fly: the same number as in the unit editor. */
function SpeedSetting({
  store,
  field,
  onEdit,
}: {
  store: Store;
  field: CatalogField;
  onEdit: () => void;
}) {
  const value = toDisplayValue(field, getCatalogValue(store.catalog.value, field));
  const set = (next: number): void => store.setCatalogValue(field, next);
  return (
    <div class="sc-speed-setting">
      <div class="sc-field">
        <span>{field.label}</span>
        <span class="sc-dim">{displayUnit(field)}</span>
      </div>
      <Stepper
        label={field.label}
        value={value}
        onStep={(dir, times) =>
          set(stepEntry(field, getCatalogValue(store.catalog.peek(), field), dir, times, PANEL_SPEED_STEP_KMH))
        }
        onType={(text) => {
          const next = typedEntry(field, text);
          if (next !== null) set(next);
        }}
      />
      <div class="sc-speed-foot">
        <small>Applies to every unit of this kind.</small>
        <EditNumbers onClick={onEdit} />
      </div>
    </div>
  );
}

function SiteDetails({ store, onCollapse, onEditNumbers, site }: Details & { site: ScenarioSite }) {
  useRunFrame(store);
  const catalog = store.catalog.value;
  const live = store.sim.value?.sites.find((s) => s.id === site.id);
  const max = live?.maxHp ?? catalog.sites[site.kind].hp;
  return (
    <Frame
      store={store}
      side="blue"
      title={unitLabel(store.scenario.value, catalog, site.id)}
      icon={<UnitIcon kind={site.kind} />}
      onCollapse={onCollapse}
      actions={store.phase.value === 'plan' && <EditButtons store={store} id={site.id} />}
    >
      <Facts
        rows={[
          ['Kind', kindName(catalog, 'site', site.kind)],
          ['Hit points', live ? `${Math.ceil(live.hp)} / ${max}` : max],
        ]}
      />
      {live && !live.alive && <p class="sc-bad">Destroyed</p>}
      <EditNumbers onClick={() => onEditNumbers({ group: 'site', kind: site.kind })} />
    </Frame>
  );
}

/**
 * `left` is what a run says a gun has left. A battery's missiles stand above, not here.
 * `speedShown`: the interceptor speed already stands in a stepper above.
 */
function defenceFacts(
  spec: DefenceSpec,
  left: number | null,
  speedShown: boolean,
): (readonly [string, ComponentChildren])[] {
  const rows: (readonly [string, ComponentChildren])[] = [['Sensor range', `${formatNumber(spec.sensorKm)} km`]];
  const w = spec.weapon;
  if (w) {
    rows.push(
      ['Weapon range', `${formatNumber(w.rangeKm)} km`],
      ['Target height', `${formatNumber(w.minTargetKm)} to ${formatNumber(w.maxTargetKm)} km`],
    );
    if (w.type === 'gun') rows.push(['Bursts', left === null ? w.ammo : `${left} / ${w.ammo}`]);
    rows.push(
      ...(w.type === 'gun' || speedShown ? [] : ([['Interceptor speed', speedText(w.speed)]] as const)),
      ['Reload', `${formatNumber(w.reloadS)} s`],
      ['Channels', w.channels],
    );
  }
  rows.push(['Hit points', spec.hp], ['Cost', spec.cost]);
  return rows;
}

/**
 * One box for each launcher of a battery in a run: its missiles, and whether it can fire.
 * `boxes` is made afresh for every drawing, for the reason given at `RadarFan`.
 */
function LauncherBoxes({ boxes, left }: { boxes: readonly StandBox[]; left: number }) {
  return (
    <div class="sc-stands" role="group" aria-label="Launchers">
      <h3>{missilesLeft(left)}</h3>
      <ul>
        {boxes.map((box, i) => (
          <li key={i} class={`sc-${box.state}`} aria-label={box.label}>
            <b>{box.left}</b>
            <small>{boxes.length > 5 ? box.short : box.text}</small>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Every kind of threat with this battery's chance against it. */
function CanHitList({ weapon }: { weapon: NonNullable<DefenceSpec['weapon']> }) {
  return (
    <div class="sc-can-hit" role="group" aria-label="Can hit">
      <h3>Can hit</h3>
      <dl class="sc-pairs">
        {canHit(weapon).map((c) => (
          <div key={c.kind} class={c.hits ? '' : 'sc-no'}>
            <dt>{c.name}</dt>
            <dd>{c.text}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const FANS: readonly { value: FanNumber; text: string }[] = [
  { value: 1, text: 'Fan 1' },
  { value: 2, text: 'Fan 2' },
];

/**
 * The two fans of a radar that sees a fan: which one is chosen or on, the sector and facing of
 * that one and, while planning, the ways to point it. In a run `fan`, `switching` and `alive`
 * are the run's. They come as plain values: the run changes its units in place, and the same
 * object handed down again would not be drawn again.
 */
function RadarFan({
  store,
  unit,
  spec,
  fan,
  switching,
  switchS,
  alive,
  firing,
}: {
  store: Store;
  unit: ScenarioDefence;
  spec: DefenceSpec;
  fan: FanNumber;
  /** Null while planning. */
  switching: number | null;
  /** How long a change takes: in a run, what that run goes by. */
  switchS: number;
  alive: boolean;
  /** Stands right under the switch. */
  firing: ComponentChildren;
}) {
  const planning = store.phase.value === 'plan';
  const text = fanText(spec, { ...unit, fan });
  if (!text) return null;
  const changing = switching !== null && secondsLeft(switching) > 0;
  const turn = (byDeg: number): void => {
    // The unit as it is now: two quick taps turn it twice.
    const now = store.scenario.peek().defences.find((d) => d.id === unit.id);
    if (now) store.setFacing(unit.id, turnedFacing(now, byDeg));
  };
  return (
    <div class={`sc-radar-fan${changing ? ' sc-changing' : ''}`} role="group" aria-label="Radar fan">
      <h3>Radar fan</h3>
      {alive && (
        <>
          <Segmented label="Fan in use" value={fan} options={FANS} onPick={(next) => store.setFan(unit.id, next)} />
          {firing}
          <p class="sc-fan-status" role="status">
            {switching !== null
              ? fanStatus(fan, switching, switchS)
              : `On at the start. Changing takes ${switchS} s.`}
          </p>
        </>
      )}
      <dl class="sc-pairs">
        <div>
          <dt>Sector</dt>
          <dd>{text.sector}</dd>
        </div>
        <div>
          <dt>Facing</dt>
          <dd>{text.facing}</dd>
        </div>
      </dl>
      {planning && (
        <div class="sc-row">
          <button
            type="button"
            class="sc-btn"
            aria-label="Face..."
            onClick={() => store.setTool({ type: 'face', id: unit.id })}
          >
            Face...
          </button>
          <button
            type="button"
            class="sc-btn"
            aria-label={`Turn left ${TURN_STEP_DEG} degrees`}
            onClick={() => turn(-TURN_STEP_DEG)}
          >
            Left {TURN_STEP_DEG}{'\u00b0'}
          </button>
          <button
            type="button"
            class="sc-btn"
            aria-label={`Turn right ${TURN_STEP_DEG} degrees`}
            onClick={() => turn(TURN_STEP_DEG)}
          >
            Right {TURN_STEP_DEG}{'\u00b0'}
          </button>
        </div>
      )}
    </div>
  );
}

/** The coverage heights, and a way to switch the outline off again. 0 stands for off. */
const COVERAGE_CHOICES = [...COVERAGE_HEIGHTS, { value: 0, text: 'Hide' }];

function DefenceDetails({ store, onCollapse, onEditNumbers, unit }: Details & { unit: ScenarioDefence }) {
  useRunFrame(store);
  const catalog = store.catalog.value;
  const phase = store.phase.value;
  const spec = catalog.defences[unit.kind];
  const live = store.sim.value?.defences.find((d) => d.id === unit.id);
  const mode = live?.mode ?? unit.mode;
  const shown = store.coverage.value;
  const height = shown?.defenceId === unit.id ? shown.heightM : null;
  const weapon = spec.weapon;
  const firing = phase === 'run' && live && weapon && (
    <FiringLine store={store} id={unit.id} gun={weapon.type === 'gun'} mode={mode} fan={live.fan} />
  );
  // Under the fan switch; at the top for a unit that has none, or none any more.
  const underSwitch = fanText(spec, unit) !== null && (live?.alive ?? true);
  const radarFan = fanText(spec, unit) && (
    <RadarFan
      store={store}
      unit={unit}
      spec={spec}
      fan={live?.fan ?? unit.fan ?? 1}
      switching={live?.switching ?? null}
      switchS={live?.switchS ?? spec.fanSwitchS}
      alive={live?.alive ?? true}
      firing={firing}
    />
  );
  // Only while planning, and only for a battery that fires interceptors.
  const speed = phase === 'plan' ? speedField('defence', unit.kind) : null;
  const edit = (): void => onEditNumbers({ group: 'defence', kind: unit.kind });
  return (
    <Frame
      store={store}
      side="blue"
      title={unitLabel(store.scenario.value, catalog, unit.id)}
      icon={<UnitIcon kind={unit.kind} />}
      onCollapse={onCollapse}
      actions={phase === 'plan' && <EditButtons store={store} id={unit.id} />}
    >
      {/* In a run the boxes below say it, launcher by launcher. */}
      {phase === 'plan' && weapon?.type === 'missile' && <p class="sc-load">{loadText(weapon.launchers, weapon.ammo)}</p>}
      {live && !live.alive && <p class="sc-bad">Destroyed</p>}
      {!underSwitch && firing}
      {/* First: on a small phone the switch, and the buttons that point a fan, are then there without scrolling. */}
      {radarFan}
      {live?.alive && live.stands.length > 0 && <LauncherBoxes boxes={standBoxes(live.stands)} left={live.ammo} />}
      {weapon && <CanHitList weapon={weapon} />}
      {speed && <SpeedSetting store={store} field={speed} onEdit={edit} />}
      {weapon && phase !== 'report' && (
        <Segmented
          label="Fire control"
          value={mode}
          options={[
            { value: 'auto', text: 'Auto' },
            { value: 'hold', text: 'Hold fire' },
          ]}
          onPick={(next) => store.setDefenceMode(unit.id, next)}
        />
      )}
      <h3>Show coverage</h3>
      <Segmented
        label="Target height for coverage"
        value={height ?? 0}
        options={COVERAGE_CHOICES}
        onPick={(h) => (h === 0 ? store.hideCoverage() : void store.showCoverage(unit.id, h))}
      />
      {!speed && <EditNumbers onClick={edit} />}
      <Facts rows={defenceFacts(spec, weapon && live ? live.ammo : null, speed !== null)} />
    </Frame>
  );
}

const START_FIELD = { min: 0, max: 86_400, step: 5 };
const INTERVAL_FIELD = { min: 0, max: 3600, step: 1 };

function Order({
  store,
  launcher,
  order,
}: {
  store: Store;
  launcher: ScenarioLauncher;
  order: StrikeOrder;
}) {
  const catalog = store.catalog.value;
  const target = unitLabel(store.scenario.value, catalog, order.targetId);
  const countField = { min: 1, max: catalog.launchers[launcher.kind].maxPerOrder, step: 1 };
  const update = (patch: Parameters<Store['updateOrder']>[2]): void => {
    store.updateOrder(launcher.id, order.id, patch);
  };
  return (
    <li class="sc-order">
      <div class="sc-order-head">
        <span class="sc-ellipsis">{target}</span>
        <button
          type="button"
          class="sc-btn sc-icon-btn"
          aria-label={`Remove the strike on ${target}`}
          onClick={() => store.removeOrder(launcher.id, order.id)}
        >
          <Icon name="trash" />
        </button>
      </div>
      <div class="sc-field">
        <span>Count</span>
        <Stepper
          label="count"
          value={order.count}
          onStep={(dir) => update({ count: stepValue(countField, order.count, dir) })}
        />
      </div>
      <div class="sc-field">
        <span>Start</span>
        <Stepper
          label="start time"
          value={order.startTime}
          display={`${formatNumber(order.startTime, 0)} s`}
          onStep={(dir, times) => update({ startTime: stepValue(START_FIELD, order.startTime, dir, times) })}
        />
      </div>
      <div class="sc-field">
        <span>Interval</span>
        <Stepper
          label="interval"
          value={order.interval}
          display={`${formatNumber(order.interval, 1)} s`}
          onStep={(dir, times) => update({ interval: stepValue(INTERVAL_FIELD, order.interval, dir, times) })}
        />
      </div>
    </li>
  );
}

function LauncherDetails({ store, onCollapse, onEditNumbers, unit }: Details & { unit: ScenarioLauncher }) {
  useRunFrame(store);
  const catalog = store.catalog.value;
  const phase = store.phase.value;
  const spec = catalog.launchers[unit.kind];
  const live = store.sim.value?.launchers.find((l) => l.id === unit.id);
  const speed = phase === 'plan' ? speedField('launcher', unit.kind) : null;
  const edit = (): void => onEditNumbers({ group: 'launcher', kind: unit.kind });
  return (
    <Frame
      store={store}
      side="red"
      title={unitLabel(store.scenario.value, catalog, unit.id)}
      icon={<UnitIcon kind={unit.kind} />}
      onCollapse={onCollapse}
      actions={
        phase === 'plan' && (
          <EditButtons
            store={store}
            id={unit.id}
            extra={
              <button
                type="button"
                class="sc-btn sc-primary"
                onClick={() => store.setTool({ type: 'pickTarget', launcherId: unit.id })}
              >
                Add strike
              </button>
            }
          />
        )
      }
    >
      {speed && <SpeedSetting store={store} field={speed} onEdit={edit} />}
      <Facts
        rows={[
          // While planning the speed is the stepper above.
          ...(speed ? [] : ([['Speed', speedText(spec.speed)]] as const)),
          ['Reach', `${formatNumber(spec.minReachKm)} to ${formatNumber(spec.maxReachKm)} km`],
          ['Damage', formatNumber(spec.damage)],
        ]}
      />
      {phase === 'plan' && (
        <>
          <h3>Strikes</h3>
          {unit.orders.length === 0 && <p class="sc-dim">No strikes yet.</p>}
          <ul class="sc-orders">
            {unit.orders.map((o) => (
              <Order key={o.id} store={store} launcher={unit} order={o} />
            ))}
          </ul>
        </>
      )}
      <Facts
        rows={[
          ['Blast radius', `${formatNumber(spec.blastM)} m`],
          ...(live ? ([['Launched', `${live.launched} of ${live.launched + live.remaining}`]] as const) : []),
        ]}
      />
      {!speed && <EditNumbers onClick={edit} />}
    </Frame>
  );
}

function ThreatDetails({ store, onCollapse, id }: Details & { id: number }) {
  useRunFrame(store);
  const catalog = store.catalog.value;
  const threat = store.sim.value?.threats.find((t) => t.id === id);
  const following = store.cameraMode.value === 'follow';
  if (!threat) {
    return (
      <Frame store={store} side="red" title="Threat" icon={null} onCollapse={onCollapse}>
        <p class="sc-dim">Not in the air at this moment.</p>
      </Frame>
    );
  }
  return (
    <Frame
      store={store}
      side="red"
      title={THREAT_NAMES[threat.kind]}
      icon={<ThreatIcon kind={threat.kind} />}
      onCollapse={onCollapse}
      actions={
        <div class="sc-row">
          <button
            type="button"
            class={`sc-btn${threat.priority ? ' sc-on' : ''}`}
            aria-pressed={threat.priority}
            onClick={() => store.setPriority(id, !threat.priority)}
          >
            Priority
          </button>
          <button
            type="button"
            class={`sc-btn${following ? ' sc-on' : ''}`}
            aria-pressed={following}
            onClick={() => store.setCameraMode(following ? 'free' : 'follow')}
          >
            Follow
          </button>
        </div>
      }
    >
      <Facts
        rows={[
          ['Target', unitLabel(store.scenario.value, catalog, threat.targetId)],
          ['Time to impact', formatTimeLeft(threat.timeToImpact)],
          // Above the ground or sea, as the batteries measure it.
          ['Height', formatHeight(store.sim.value?.threatHeight(id) ?? 0)],
          ['Status', threat.seen ? 'Seen by Blue' : 'Not seen'],
          ['Interceptors on it', threat.assigned],
        ]}
      />
    </Frame>
  );
}

function InterceptorDetails({ store, onCollapse, id }: Details & { id: number }) {
  useRunFrame(store);
  const catalog = store.catalog.value;
  const run = store.sim.value;
  const it = run?.interceptors.find((i) => i.id === id);
  const following = store.cameraMode.value === 'follow';
  if (!it) {
    return (
      <Frame store={store} side="blue" title="Interceptor" icon={null} onCollapse={onCollapse}>
        <p class="sc-dim">Not in the air at this moment.</p>
      </Frame>
    );
  }
  // It outlives its threat by a moment.
  const gone = !run?.threats.some((t) => t.id === it.threatId);
  const several = (run?.defences.find((d) => d.id === it.defenceId)?.stands.length ?? 0) > 1;
  const from = unitLabel(store.scenario.value, catalog, it.defenceId) + (several ? `, launcher\u00a0${it.stand}` : '');
  return (
    <Frame
      store={store}
      side="blue"
      title="Interceptor"
      icon={<ThreatIcon kind="interceptor" />}
      onCollapse={onCollapse}
      actions={
        <div class="sc-row">
          <button
            type="button"
            class={`sc-btn${following ? ' sc-on' : ''}`}
            aria-pressed={following}
            onClick={() => store.setCameraMode(following ? 'free' : 'follow')}
          >
            Follow
          </button>
          <button
            type="button"
            class="sc-btn"
            disabled={gone}
            onClick={() => store.select({ type: 'threat', id: it.threatId })}
          >
            Show target
          </button>
        </div>
      }
    >
      <Facts
        rows={[
          ['From', from],
          ['Target', THREAT_NAMES[it.threatKind]],
          ['Time to go', formatTimeLeft(it.timeToTarget)],
          ['Speed', speedText(it.speed)],
          ['Height', formatHeight(it.pos.h)],
          ['Chance to hit', formatPercent(it.hitChance)],
        ]}
      />
    </Frame>
  );
}

/** The panel for the current selection, or null when there is nothing to show. */
export function Inspector({ store, onCollapse, onEditNumbers }: Details) {
  const selection = store.selection.value;
  const scenario = store.scenario.value;
  if (!selection) return null;
  const common = { store, onCollapse, onEditNumbers };
  if (selection.type === 'threat') return <ThreatDetails key={selection.id} {...common} id={Number(selection.id)} />;
  if (selection.type === 'interceptor') {
    return <InterceptorDetails key={selection.id} {...common} id={Number(selection.id)} />;
  }
  const id = String(selection.id);
  const site = scenario.sites.find((u) => u.id === id);
  if (site) return <SiteDetails key={id} {...common} site={site} />;
  const defence = scenario.defences.find((u) => u.id === id);
  if (defence) return <DefenceDetails key={id} {...common} unit={defence} />;
  const launcher = scenario.launchers.find((u) => u.id === id);
  if (launcher) return <LauncherDetails key={id} {...common} unit={launcher} />;
  return null;
}
