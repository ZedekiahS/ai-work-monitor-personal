// Where a pet stays and how it moves. Its ground is the upper edge of the
// taskbar, or the bottom of a screen that has none, and goes on over the
// screens to the left and right. Higher up, a pet stays in the air.
const stepMs = 16;
/** Screens of different scale do not always meet to the pixel. */
const seam = 3;

/** Which third of a screen a pet is in. In the lowest one it stands on the ground. */
function levelAt({ top, floor }, feet, height) {
  const part = (feet - height / 2 - top) / (floor - top);
  return feet >= floor || part >= 2 / 3 ? "ground" : part >= 1 / 3 ? "middle" : "high";
}
function neighbour(display, displays, side) {
  const { x, y, width, height } = display.bounds;
  const shared = ({ bounds: b }) => Math.min(y + height, b.y + b.height) - Math.max(y, b.y);
  return displays
    .filter((other) => other !== display && shared(other) > 0 &&
      Math.abs(side > 0 ? other.bounds.x - (x + width) : other.bounds.x + other.bounds.width - x) <= seam)
    .sort((a, b) => shared(b) - shared(a))[0];
}
/** The ground that can be reached from a screen, one stretch per screen, left to right. */
function groundFrom(display, displays, cross) {
  const line = [display];
  if (cross)
    for (const side of [-1, 1])
      for (let next = display; (next = neighbour(next, displays, side)) && !line.includes(next);)
        if (side > 0) line.push(next);
        else line.unshift(next);
  return line.map(({ workArea: area }) => ({
    from: area.x, to: area.x + area.width, top: area.y, floor: area.y + area.height,
  }));
}
/** The stretch under a point; a taskbar at the side of a screen belongs to the nearer one. */
function stretchAt(ground, x) {
  const away = (stretch) => Math.max(stretch.from - x, x - stretch.to, 0);
  return ground.reduce((best, stretch) => (away(stretch) < away(best) ? stretch : best));
}

/**
 * Somewhere else to go: usually a few steps away, now and then the next screen.
 * Null when there is no room, or only where the other pet stands.
 */
function pickGoal({ x, width, ground, friend }, random = Math.random) {
  const least = ground[0].from + width / 2,
    most = ground.at(-1).to - width / 2;
  const here = ground.indexOf(stretchAt(ground, x));
  const beside = [ground[here - 1], ground[here + 1]].filter(Boolean);
  for (let tries = 0; tries < 12; tries++) {
    let goal;
    if (beside.length && random() < 0.3) {
      const next = beside[Math.floor(random() * beside.length)];
      goal = next.from + width / 2 + random() * (next.to - next.from - width);
    } else goal = x + (random() < 0.5 ? -1 : 1) * (100 + random() * 350);
    if (goal < least || goal > most || Math.abs(goal - x) < 60) continue;
    if (friend && Math.abs(goal - friend.x) < (width + friend.width) / 2) continue;
    return Math.round(goal);
  }
  return null;
}

/** The place next to the other pet, on the side this one comes from. Null when it is there already or has no room. */
function besideFriend({ x, width, ground, friend }) {
  const goal = Math.round(friend.x + (x < friend.x ? -1 : 1) * (width + friend.width) * 0.38);
  const room = goal >= ground[0].from + width / 2 && goal <= ground.at(-1).to - width / 2;
  return room && Math.abs(goal - x) >= 60 ? goal : null;
}
/**
 * A pet in the air keeps its place, and only now and then flies over to the next
 * screen, where it stays as high as it was if that is still up in the air there.
 */
function pickTrip({ x, feet, width, height, ground }, random = Math.random) {
  const here = ground.indexOf(stretchAt(ground, x));
  const beside = [ground[here - 1], ground[here + 1]].filter(Boolean);
  if (!beside.length || random() >= 0.15) return null;
  const next = beside[Math.floor(random() * beside.length)];
  const high = Math.max(next.top + height, Math.min(feet, next.floor));
  return {
    goal: Math.round(next.from + width / 2 + random() * (next.to - next.from - width)),
    goalFeet: levelAt(next, high, height) === "ground" ? next.floor : high,
  };
}

/** Calls `step` with the seconds passed until it returns true. Returns a way to stop it early. */
function run(step, end) {
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now(),
      // After the computer slept, go on from here instead of leaping ahead.
      seconds = Math.min(0.1, Math.max(0, now - last) / 1000);
    last = now;
    if (!step(seconds)) return;
    clearInterval(timer);
    end();
  }, stepMs);
  return () => clearInterval(timer);
}
/** On foot to `goal`, with a hop where one screen's ground is higher or lower than the next. */
function walk({ x, goal, ground, speed, place, end }) {
  const way = Math.sign(goal - x);
  let { floor } = stretchAt(ground, x),
    hop = null;
  return run((seconds) => {
    x = way > 0 ? Math.min(goal, x + speed * seconds) : Math.max(goal, x - speed * seconds);
    const next = stretchAt(ground, x).floor;
    if (next !== floor) {
      hop = { from: hop ? hop.feet : floor, done: 0, time: Math.min(0.9, 0.4 + Math.abs(next - floor) / 2500) };
      floor = next;
    }
    if (hop) {
      hop.done = Math.min(1, hop.done + seconds / hop.time);
      hop.feet = hop.from + (floor - hop.from) * hop.done - 36 * 4 * hop.done * (1 - hop.done);
      if (hop.done === 1) hop = null;
    }
    place(x, hop ? hop.feet : floor);
    return x === goal && !hop;
  }, end);
}
/** Through the air to `goal`, passing from screen to screen where both of them can show the pet. */
function fly({ x, feet, height, goal, goalFeet, ground, speed, place, end }) {
  const way = Math.sign(goal - x) || 1,
    points = [];
  const last = ground.indexOf(stretchAt(ground, goal));
  for (let i = ground.indexOf(stretchAt(ground, x)); i !== last; i += way) {
    const a = ground[i], b = ground[i + way];
    const lowest = Math.min(a.floor, b.floor), highest = Math.max(a.top, b.top) + height;
    const from = points.at(-1)?.feet ?? feet;
    points.push({ x: way > 0 ? (a.to + b.from) / 2 : (a.from + b.to) / 2, feet: Math.min(lowest, Math.max(highest, from)) });
  }
  points.push({ x: goal, feet: goalFeet });
  let from = { x, feet },
    done = 0;
  return run((seconds) => {
    const to = points[0];
    done = Math.min(1, done + (seconds * speed) / Math.max(1, Math.hypot(to.x - from.x, to.feet - from.feet)));
    place(from.x + (to.x - from.x) * done, from.feet + (to.feet - from.feet) * done * done * (3 - 2 * done));
    if (done < 1) return false;
    from = points.shift();
    done = 0;
    return !points.length;
  }, end);
}
/** Down to the ground, with one small bounce. */
function fall({ x, feet, floor, place, end }) {
  const gravity = 2600;
  let speed = 0,
    bounced = false;
  return run((seconds) => {
    speed += gravity * seconds;
    feet += speed * seconds;
    if (feet < floor) {
      place(x, feet);
      return false;
    }
    feet = floor;
    place(x, feet);
    if (bounced || speed < 500) return true;
    bounced = true;
    speed *= -0.2;
    return false;
  }, end);
}
module.exports = { levelAt, groundFrom, pickGoal, besideFriend, pickTrip, walk, fly, fall };
