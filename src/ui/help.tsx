export function HelpText() {
  return (
    <div class="sc-help">
      <p>
        <b>Look around.</b> Drag to turn the globe, pinch to zoom, drag with two fingers to tilt. With a mouse: drag,
        wheel, and Ctrl-drag.
      </p>
      <p>
        <b>Plan.</b> Put down sites to protect and Blue defences from the left panel. The sites are cities, airfields,
        power stations, harbours and oil refineries. Put down Red launchers and give each one strikes with "Add strike",
        or use "Generate attack". "Quick start here" does it all. A launcher with several strikes sends its missiles one
        after another.
      </p>
      <p>
        <b>Enemy weapons.</b> Above the difficulty buttons, choose which weapons a new attack uses, for example only
        ballistic missiles. Tap more kinds to add them, or "All".
      </p>
      <p>
        <b>Keep your plan.</b> The plan stays on this device when you close the game. "Save" at the top keeps a copy
        under a name. An unsaved plan that is replaced is kept as "Previous plan". "Generate attack" keeps your sites
        and defences, so you can use them again.
      </p>
      <p>
        <b>Panels.</b> A panel you make small with its arrow stays small until you tap its button.
      </p>
      <p>
        <b>Radar fans.</b> The long-range and high-altitude batteries have two radar fans and use one at a time. A
        battery fires only into the fan that is on, and the fans never turn by themselves. While planning, tap the
        battery, choose "Fan 1" or "Fan 2" and point it with "Face..." or the turn buttons; the chosen one is on when
        the run starts. In a run, tap the battery's button on the right, or use its panel, to change fans. That takes
        10 s (a number in the unit editor), and meanwhile it sees nothing and does not fire.
      </p>
      <p>
        <b>Launchers.</b> Every missile battery has four launchers around its radar, with four missiles on each. They
        fire and reload one by one, so a battery can shoot at several threats at once. Zoom in to see them on the map.
        In a run the battery's panel shows how many missiles each has left. The numbers are in the unit editor.
      </p>
      <p>
        <b>Working together.</b> Missile batteries share out the threats: no two go for the same one, unless you give
        it priority, and then two do. The most urgent threat goes to the battery best placed for it. One whose
        launchers all reload, or that has its hands full, leaves its threats to any other that can reach them. When one steps in for a
        battery that has its hands full, the list of events says so. "Can hit" in a panel says what a battery can shoot at.
        During a run a battery's panel also says why it is not firing, for example that a missile is too high.
      </p>
      <p>
        <b>Run.</b> Press RUN. Speed time up to 240x, skip to the next launch, or "Skip to the action" to jump to the
        next interceptor, gun burst or impact. Tap a threat to follow it or give it priority. A defence can be told to
        hold fire. A blue row above the red one shows your interceptors in the air, soonest first: tap one to follow it
        or see its target.
      </p>
      <p>
        <b>Rewind.</b> "10 s" next to pause goes back ten seconds. Tap the clock for the timeline: drag it to any
        moment of the run, then press play. The report can rewind 30 s to show the end again.
      </p>
      <p>
        <b>Speeds.</b> While planning, tap a Red launcher to set its "Speed", or a Blue missile battery to set its
        "Interceptor speed". It applies to every unit of that kind. "Edit numbers" opens all its other values.
      </p>
      <p>
        <b>See.</b> Hills and the curve of the Earth hide low flyers. "Show coverage" on a defence shows where it can
        see.
      </p>
      <p>
        <b>Report.</b> Three stars if no site is damaged, two if none is destroyed, one if any survives.
      </p>
    </div>
  );
}
