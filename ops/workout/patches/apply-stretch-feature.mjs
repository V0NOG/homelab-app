import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();

function read(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8');
}

function write(relative, value) {
  fs.writeFileSync(path.join(root, relative), value);
}

function replace(relative, from, to) {
  const source = read(relative);
  if (!source.includes(from)) throw new Error(`Expected source marker not found: ${relative}`);
  write(relative, source.replace(from, to));
}

function replaceAll(relative, from, to) {
  const source = read(relative);
  if (!source.includes(from)) throw new Error(`Expected source marker not found: ${relative}`);
  write(relative, source.split(from).join(to));
}

replaceAll('workout-backend/index.js',
  "['exercise', 'rest', 'warmup', 'cooldown']",
  "['exercise', 'rest', 'warmup', 'cooldown', 'stretch']"
);
replace('workout-backend/index.js',
  "function metForBlock(block, templateKind = 'calisthenics') {\n  if (block.type === 'warmup' || block.type === 'cooldown') return 2.5;",
  "function metForBlock(block, templateKind = 'calisthenics') {\n  if (block.type === 'stretch') return 2.3;\n  if (block.type === 'warmup' || block.type === 'cooldown') return 2.5;"
);

replace('workout-frontend/src/lib/sessionBlocks.js',
  'export const BLOCK_TYPES = ["exercise", "rest", "warmup", "cooldown"];',
  'export const BLOCK_TYPES = ["exercise", "rest", "warmup", "cooldown", "stretch"];'
);

replace('workout-frontend/src/components/workout-player/WorkoutPlayer.jsx',
  'import useWorkoutVoiceGuide from "./useWorkoutVoiceGuide.js";',
  'import useWorkoutVoiceGuide from "./useWorkoutVoiceGuide.js";\nimport useTimerNotifications from "./useTimerNotifications.js";'
);
replace('workout-frontend/src/components/workout-player/WorkoutPlayer.jsx',
  'return block?.type === "rest" || block?.type === "warmup" || block?.type === "cooldown";',
  'return block?.type === "rest" || block?.type === "warmup" || block?.type === "cooldown" || block?.type === "stretch";'
);
replace('workout-frontend/src/components/workout-player/WorkoutPlayer.jsx',
  '  const { cancelVoice } = useWorkoutVoiceGuide({\n    enabled: !!settings.voiceGuidanceEnabled,',
  '  const { cancelVoice } = useWorkoutVoiceGuide({\n    enabled: !!settings.voiceGuidanceEnabled,'
);
replace('workout-frontend/src/components/workout-player/WorkoutPlayer.jsx',
  '  });\n\n  const playerBody = (',
  '  });\n  const { supported: alertsSupported, enabled: alertsEnabled, requestPermission: requestTimerAlerts } = useTimerNotifications({\n    block,\n    blockIndex: current,\n    remainingSec: remaining,\n    running,\n    started: !!startedAt,\n    finished,\n  });\n\n  const playerBody = ('
);
replace('workout-frontend/src/components/workout-player/WorkoutPlayer.jsx',
  '                <Button variant="outline" onClick={() => { cancelVoice(); finish("cancelled"); }}>End session</Button>',
  '                <div className="flex flex-wrap justify-end gap-2">\n                  {alertsSupported && (\n                    <Button variant="outline" onClick={requestTimerAlerts}>\n                      {alertsEnabled ? "Timer alerts on" : "Enable timer alerts"}\n                    </Button>\n                  )}\n                  <Button variant="outline" onClick={() => { cancelVoice(); finish("cancelled"); }}>End session</Button>\n                </div>'
);

replace('workout-frontend/src/components/workout-player/WorkoutBlockTimer.jsx',
  '    block?.type === "warmup" || block?.type === "cooldown" ? "text-emerald-500" :',
  '    block?.type === "warmup" || block?.type === "cooldown" ? "text-emerald-500" :\n    block?.type === "stretch" ? "text-lime-500" :'
);

replace('workout-frontend/src/components/workout-player/useWorkoutVoiceGuide.js',
  'return block?.type === "rest" || block?.type === "warmup" || block?.type === "cooldown";',
  'return block?.type === "rest" || block?.type === "warmup" || block?.type === "cooldown" || block?.type === "stretch";'
);
replace('workout-frontend/src/components/workout-player/useWorkoutVoiceGuide.js',
  '  if (block.type === "cooldown") return `Cooldown starts now. ${durationText(block.durationSec)}.`;',
  '  if (block.type === "cooldown") return `Cooldown starts now. ${durationText(block.durationSec)}.`;\n  if (block.type === "stretch") return `Stretch starts now: ${block.name || "hold"}. ${durationText(block.durationSec)}.`;'
);

replace('workout-frontend/src/components/workout-player/WorkoutFlowBuilder.jsx',
  '      type === "cooldown" ? "Cool down" :\n      "Exercise",',
  '      type === "cooldown" ? "Cool down" :\n      type === "stretch" ? "Stretch" :\n      "Exercise",'
);
replace('workout-frontend/src/components/workout-player/WorkoutFlowBuilder.jsx',
  '    durationSec: type === "exercise" ? 60 : type === "rest" ? 45 : 180,',
  '    durationSec: type === "exercise" ? 60 : type === "rest" ? 45 : type === "stretch" ? 60 : 180,'
);
replace('workout-frontend/src/components/workout-player/WorkoutFlowBuilder.jsx',
  '        <Button variant="outline" onClick={() => add("cooldown")}>Add cooldown</Button>',
  '        <Button variant="outline" onClick={() => add("cooldown")}>Add cooldown</Button>\n        <Button variant="outline" onClick={() => add("stretch")}>Add stretch</Button>'
);

replace('workout-frontend/src/components/workout-player/WorkoutTile.jsx',
  'const TYPE_OPTIONS = ["exercise", "rest", "warmup", "cooldown"];',
  'const TYPE_OPTIONS = ["exercise", "rest", "warmup", "cooldown", "stretch"];'
);
replace('workout-frontend/src/components/workout-player/WorkoutTile.jsx',
  '    tile.type === "warmup" ? "Warmup" : "Cooldown";',
  '    tile.type === "warmup" ? "Warmup" :\n    tile.type === "stretch" ? "Stretch" : "Cooldown";'
);
replace('workout-frontend/src/components/workout-player/WorkoutTile.jsx',
  '    tile.type === "warmup" ? "↗" : "↘";',
  '    tile.type === "warmup" ? "↗" :\n    tile.type === "stretch" ? "↔" : "↘";'
);

replace('workout-frontend/src/Templates.jsx',
  '        { type, name: type === "rest" ? "Rest" : template.name || "Exercise", durationSec: type === "rest" ? 45 : 60, targetReps: type === "exercise" ? template.defaultSetSize || 10 : null },',
  '        { type, name: type === "rest" ? "Rest" : type === "stretch" ? "Stretch" : template.name || "Exercise", durationSec: type === "rest" ? 45 : 60, targetReps: type === "exercise" ? template.defaultSetSize || 10 : null },'
);
replace('workout-frontend/src/Templates.jsx',
  '            <Button variant="outline" onClick={() => addBlock("cooldown")}>Add cooldown</Button>',
  '            <Button variant="outline" onClick={() => addBlock("cooldown")}>Add cooldown</Button>\n            <Button variant="outline" onClick={() => addBlock("stretch")}>Add stretch</Button>'
);

replace('workout-frontend/src/Player.jsx',
  '    else if (block.type === "warmup" || block.type === "cooldown") met = 2.5;',
  '    else if (block.type === "stretch") met = 2.3;\n    else if (block.type === "warmup" || block.type === "cooldown") met = 2.5;'
);

write('workout-frontend/src/components/workout-player/useTimerNotifications.js', `import { useEffect, useRef, useState } from "react";

function supported() {
  return typeof window !== "undefined" && "Notification" in window;
}

function durationText(seconds) {
  const sec = Math.max(0, Math.round(Number(seconds) || 0));
  if (sec >= 60 && sec % 60 === 0) return String(sec / 60) + " minute" + (sec === 60 ? "" : "s");
  return String(sec) + " seconds";
}

export default function useTimerNotifications({ block, blockIndex, remainingSec, running, started, finished }) {
  const [enabled, setEnabled] = useState(() => supported() && window.Notification.permission === "granted");
  const announced = useRef("");
  const completed = useRef("");

  function notify(title, body, tag) {
    if (!supported() || window.Notification.permission !== "granted") return;
    new window.Notification(title, { body, tag, renotify: true });
  }

  async function requestPermission() {
    if (!supported()) return false;
    const permission = await window.Notification.requestPermission();
    const next = permission === "granted";
    setEnabled(next);
    return next;
  }

  useEffect(() => {
    if (!enabled || !started || finished || !running || block?.type !== "stretch") return;
    const key = String(blockIndex) + ":" + (block.name || "stretch");
    if (announced.current === key) return;
    announced.current = key;
    notify("Stretch: " + (block.name || "Hold"), durationText(block.durationSec) + " started.", "stretch-start-" + key);
  }, [enabled, started, finished, running, block, blockIndex]);

  useEffect(() => {
    if (!enabled || !started || finished || !running || !block) return;
    if (Math.round(Number(remainingSec) || 0) !== 0) return;
    const key = String(blockIndex) + ":" + (block.name || block.type);
    if (completed.current === key) return;
    completed.current = key;
    const label = block.type === "stretch" ? "Stretch complete: " + (block.name || "Hold") : (block.name || block.type) + " complete";
    notify(label, "Move to the next step when you are ready.", "timer-complete-" + key);
  }, [enabled, started, finished, running, block, blockIndex, remainingSec]);

  return { supported: supported(), enabled, requestPermission };
}
`);

console.log('Stretch feature applied.');
