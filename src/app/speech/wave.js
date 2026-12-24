/**
 * Circular wave around the play/pause icon: ribbons of closed strands. The
 * ring stays put while read-aloud plays and an undulation travels along it.
 * The undulation settles to a plain ring while the voice is silent.
 */

const SVG_NS = "http://www.w3.org/2000/svg";
/** Matches the `.speak-viz` fade in speak-viz.css. */
const FADE_MS = 350;
const CENTER = 20;
const RADIUS = 12;
const POINTS = 72;
const STRANDS = 4;
/** Radians per second at which each point rises and falls. */
const BOB_SPEED = 2.5;
/** One swell circles clockwise every three seconds. */
const SWELL_SPEED = (Math.PI * 2) / 3;
/** `lobes` must be whole numbers so each loop closes on itself. */
const RIBBONS = [
  { lobes: 3, phase: 0 },
  { lobes: 4, phase: 2.1 },
  { lobes: 3, phase: 4.2 },
];

/**
 * Path data for one strand of a ribbon at `time` seconds.
 * `level` scales the undulation: 1 while speaking, 0 in a pause.
 */
export function speechWavePath({ lobes, phase }, strand, time, level = 1) {
  let d = "";
  for (let i = 0; i < POINTS; i += 1) {
    const angle = (i / POINTS) * Math.PI * 2;
    // The lobes are fixed in place, so the ring cannot appear to rotate.
    // Angles grow clockwise on screen: the swell and the lag between
    // neighbouring lobes both travel that way.
    const lobe = Math.sin(angle * lobes + phase + strand * 0.28);
    const swing = Math.sin(time * BOB_SPEED - angle);
    const crest = (1 + Math.cos(angle - time * SWELL_SPEED)) / 2;
    const amplitude = (0.8 + 5 * crest ** 3) * (1 - strand * 0.14);
    const radius = RADIUS + amplitude * lobe * swing * level;
    const x = CENTER + radius * Math.cos(angle);
    const y = CENTER + radius * Math.sin(angle);
    d += `${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  return `${d}Z`;
}

let frame = 0;
let stopTimer = 0;
let playing = false;
/** Seconds of playback drawn so far, so resuming does not jump. */
let elapsed = 0;
/** 1 while the voice is speaking, 0 in a pause; `level` eases toward it. */
let voiceTarget = 0;
let level = 0;
const LEVEL_EASE_PER_SEC = 9;

function strandPaths(svg) {
  const existing = svg.querySelectorAll("path");
  if (existing.length) return existing;
  for (let r = 0; r < RIBBONS.length; r += 1) {
    for (let s = 0; s < STRANDS; s += 1) {
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("stroke-opacity", String(1 - s * 0.22));
      svg.append(path);
    }
  }
  return svg.querySelectorAll("path");
}

function draw(paths) {
  paths.forEach((path, i) => {
    const ribbon = RIBBONS[Math.floor(i / STRANDS)];
    path.setAttribute("d", speechWavePath(ribbon, i % STRANDS, elapsed, level));
  });
}

function stopLoop() {
  cancelAnimationFrame(frame);
  frame = 0;
}

/**
 * Report whether the voice is speaking right now. The wave eases toward a
 * plain ring when this is false, and back when speech resumes.
 * @param {boolean} speaking
 */
export function setSpeechWaveVoice(speaking) {
  voiceTarget = speaking ? 1 : 0;
}

/**
 * Animate the wave while playing; keep it moving through the fade-out.
 * @param {Element | null | undefined} svg
 * @param {boolean} nextPlaying
 */
export function setSpeechWave(svg, nextPlaying) {
  if (!svg || nextPlaying === playing) return;
  playing = nextPlaying;
  window.clearTimeout(stopTimer);

  if (!playing) {
    stopTimer = window.setTimeout(stopLoop, FADE_MS);
    return;
  }

  const paths = strandPaths(svg);
  stopLoop();
  // Wait for the voice before undulating: playback can start before audio.
  voiceTarget = 0;
  level = 0;
  draw(paths);
  const reduceMotion = window.matchMedia?.(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  let last = performance.now();
  const tick = (now) => {
    // The first frame can be stamped before `last`; never step backwards.
    const dt = Math.max(0, now - last) / 1000;
    if (!reduceMotion) elapsed += dt;
    last = Math.max(last, now);
    const step = Math.min(1, dt * LEVEL_EASE_PER_SEC);
    level += (voiceTarget - level) * step;
    if (Math.abs(voiceTarget - level) < 0.01) level = voiceTarget;
    draw(paths);
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
}
