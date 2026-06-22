import React, { useEffect, useMemo, useState } from "react";
import dayjs from "dayjs";
import { api } from "./api";
import DatePicker from "./DatePicker.jsx";
import { Button } from "./components/ui/button";
import WorkoutPlayer from "./components/workout-player/WorkoutPlayer.jsx";
import WorkoutFlowBuilder from "./components/workout-player/WorkoutFlowBuilder.jsx";
import PlayerSettingsPanel from "./components/workout-player/PlayerSettingsPanel.jsx";
import WorkoutAnimation from "./components/workout-player/WorkoutAnimation.jsx";
import {
  buildDailyWorkoutBlocks,
  defaultDailyPlayerSettings,
  normalizeSessionBlocks,
} from "./lib/sessionBlocks.js";

function duration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m ? `${m}m${r ? ` ${r}s` : ""}` : `${r}s`;
}

function titleFor(type) {
  return type === "stretch" ? "Stretch" : type === "rest" ? "Rest" : type === "warmup" ? "Warm up" : type === "cooldown" ? "Cool down" : "Exercise";
}

function toneFor(type) {
  return type === "stretch" ? "border-lime-500/35 bg-lime-500/10 text-lime-700 dark:text-lime-300"
    : type === "rest" ? "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300"
    : type === "warmup" || type === "cooldown" ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
    : "border-primary/35 bg-primary/10 text-primary";
}

function estimateCalories(flow, weightKg) {
  if (!weightKg) return null;
  const kcal = flow.reduce((sum, block) => {
    const hours = (Number(block.durationSec) || 0) / 3600;
    const text = `${block.type} ${block.name || ""}`.toLowerCase();
    const met = block.type === "rest" ? 1.2
      : block.type === "stretch" ? 2.3
      : block.type === "warmup" || block.type === "cooldown" ? 2.5
      : /run|jump|burpee|cardio/.test(text) ? 8
      : block.workoutKind === "gym" ? 6 : 7;
    return sum + met * weightKg * hours;
  }, 0);
  return Math.round(kcal);
}

const stretchRoutine = [
  ["Neck release", 45],
  ["Shoulder opener", 60],
  ["Hamstring hold", 60],
  ["Hip flexor stretch", 60],
  ["Calf stretch", 45],
];

export default function Player() {
  const [date, setDate] = useState(dayjs().format("YYYY-MM-DD"));
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [flow, setFlow] = useState([]);
  const [suggestedFlow, setSuggestedFlow] = useState([]);
  const [active, setActive] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [weightKg, setWeightKg] = useState(null);
  const [settings, setSettings] = useState(() => {
    try { return { ...defaultDailyPlayerSettings, ...JSON.parse(localStorage.getItem("playerPageSettings") || "{}") }; }
    catch { return { ...defaultDailyPlayerSettings }; }
  });

  async function loadDay(d = date) {
    setLoading(true);
    try {
      const [plan, metrics] = await Promise.all([api.getPlan(d), api.getMetrics(d).catch(() => null)]);
      const nextItems = Array.isArray(plan) ? plan : [];
      const suggested = buildDailyWorkoutBlocks(nextItems, settings);
      setItems(nextItems);
      setWeightKg(metrics?.weightKg || null);
      setSuggestedFlow(suggested);
      setFlow(suggested);
      setPreviewIndex(0);
    } finally { setLoading(false); }
  }

  useEffect(() => { loadDay(date); }, [date]); // eslint-disable-line react-hooks/exhaustive-deps

  function updateSettings(next) {
    setSettings(next);
    localStorage.setItem("playerPageSettings", JSON.stringify(next));
  }

  function generate(mode) {
    const nextSettings = { ...settings, workoutMode: mode };
    updateSettings(nextSettings);
    const next = buildDailyWorkoutBlocks(items, nextSettings);
    setSuggestedFlow(next);
    setFlow(next);
    setPreviewIndex(0);
  }

  function append(type) {
    const config = type === "stretch"
      ? { type, name: "New stretch", durationSec: 60, targetReps: null, completionMode: "timer" }
      : type === "rest"
        ? { type, name: "Recovery", durationSec: 45, targetReps: null, completionMode: "timer" }
        : { type: "exercise", name: "New exercise", durationSec: 60, targetReps: 10, completionMode: "manual" };
    const next = normalizeSessionBlocks([...flow, config]);
    setFlow(next);
    setPreviewIndex(next.length - 1);
  }

  function loadStretchRoutine() {
    const next = normalizeSessionBlocks(stretchRoutine.map(([name, durationSec]) => ({ type: "stretch", name, durationSec, targetReps: null, completionMode: "timer" })));
    setFlow(next);
    setPreviewIndex(0);
  }

  const totalSec = useMemo(() => flow.reduce((sum, block) => sum + (Number(block.durationSec) || 0), 0), [flow]);
  const stretches = useMemo(() => flow.filter((block) => block.type === "stretch").length, [flow]);
  const calories = useMemo(() => estimateCalories(flow, weightKg), [flow, weightKg]);
  const preview = flow[Math.min(previewIndex, Math.max(0, flow.length - 1))] || { type: "stretch", name: "Build your session", durationSec: 0 };

  if (active) {
    return (
      <div className="stack">
        <div className="flex items-center justify-between gap-3">
          <div><div className="small uppercase tracking-wide">Live session</div><div className="text-xl font-bold">{date}</div></div>
          <Button variant="outline" onClick={() => setActive(false)}>Edit flow</Button>
        </div>
        <WorkoutPlayer embedded items={items} blocks={flow} sessionSettings={settings} onClose={() => setActive(false)} onSaved={async () => { setActive(false); await loadDay(date); }} />
      </div>
    );
  }

  return (
    <div className="stack pb-6">
      <section className="relative overflow-hidden rounded-3xl border border-primary/20 bg-gradient-to-br from-primary/15 via-background to-lime-500/10 p-5 md:p-7">
        <div className="relative grid gap-6 lg:grid-cols-[minmax(0,1fr)_260px] lg:items-center">
          <div className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><div className="small uppercase tracking-[.16em]">Guided player</div><h1 className="mt-1 text-3xl font-extrabold tracking-tight md:text-4xl">Build less. Move more.</h1><p className="mt-2 max-w-xl text-sm text-muted-foreground">Compose your workout, recovery, and stretches in one touch-friendly flow.</p></div>
              <div className="w-full sm:w-56"><DatePicker value={date} onChange={setDate} /></div>
            </div>
            <div className="grid grid-cols-3 gap-2 sm:max-w-xl">
              <div className="rounded-2xl border border-border/70 bg-background/80 p-3"><div className="small">Blocks</div><div className="text-2xl font-bold">{flow.length}</div></div>
              <div className="rounded-2xl border border-border/70 bg-background/80 p-3"><div className="small">Time</div><div className="text-2xl font-bold">{duration(totalSec)}</div></div>
              <div className="rounded-2xl border border-border/70 bg-background/80 p-3"><div className="small">Stretches</div><div className="text-2xl font-bold">{stretches}</div></div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button className="h-12 px-6" onClick={() => setActive(true)} disabled={!flow.length}>{flow.length ? "Start session" : "Add a block first"}</Button>
              <Button variant="outline" onClick={loadStretchRoutine}>Quick stretch routine</Button>
              <Button variant="outline" onClick={() => generate("circuit")} disabled={!items.length}>Build workout circuit</Button>
            </div>
          </div>
          <div className="rounded-3xl border border-border/70 bg-background/70 p-4 shadow-sm"><WorkoutAnimation block={preview} /><div className="mt-3 flex items-center justify-between gap-3"><div className="min-w-0"><div className="font-semibold truncate">{preview.name}</div><div className="small">{titleFor(preview.type)} · {duration(preview.durationSec)}</div></div><span className={`shrink-0 rounded-full border px-2 py-1 text-xs font-semibold ${toneFor(preview.type)}`}>{titleFor(preview.type)}</span></div></div>
        </div>
      </section>

      <section className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-3">
          <div className="card space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3"><div><div className="font-semibold">Your flow</div><div className="small">Add blocks first, then open the builder to fine tune names and timings.</div></div><div className="small">{loading ? "Loading plan…" : `${items.length} scheduled workout${items.length === 1 ? "" : "s"}`}</div></div>
            <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => append("stretch")}>+ Stretch</Button><Button variant="outline" onClick={() => append("rest")}>+ Recovery</Button><Button variant="outline" onClick={() => append("exercise")}>+ Exercise</Button><Button variant="outline" onClick={() => setFlow(suggestedFlow)} disabled={!suggestedFlow.length}>Reset planned flow</Button><Button variant="outline" onClick={() => setFlow([])}>Clear</Button></div>
            {flow.length ? <div className="grid gap-2 sm:grid-cols-2">{flow.slice(0, 6).map((block, index) => <button key={`${block.order}-${index}`} onClick={() => setPreviewIndex(index)} className={`flex min-h-16 items-center gap-3 rounded-2xl border p-3 text-left transition hover:scale-[1.01] ${previewIndex === index ? "ring-2 ring-primary/40" : ""}`}><span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl border text-xs font-bold ${toneFor(block.type)}`}>{index + 1}</span><span className="min-w-0"><span className="block truncate font-medium">{block.name}</span><span className="small">{titleFor(block.type)} · {duration(block.durationSec)}</span></span></button>)}</div> : <div className="rounded-2xl border border-dashed border-border p-8 text-center"><div className="font-medium">Start with a stretch or a planned workout</div><div className="small mt-1">A stretch-only session can be saved without a scheduled workout.</div></div>}
            {flow.length > 6 && <div className="small text-muted-foreground">+ {flow.length - 6} more blocks in the builder.</div>}
          </div>
          <WorkoutFlowBuilder flow={flow} onChange={setFlow} onPreview={setPreviewIndex} selectedIndex={previewIndex} />
        </div>
        <div className="space-y-3"><PlayerSettingsPanel settings={settings} onChange={updateSettings} onGenerateCircuit={() => generate("circuit")} onGenerateSequential={() => generate("sequential")} onClear={() => setFlow([])} onReset={() => setFlow(suggestedFlow)} />{calories == null ? <div className="card small">Add body weight in Today metrics to estimate session energy.</div> : <div className="card"><div className="small">Estimated session energy</div><div className="text-3xl font-extrabold mt-1">{calories} <span className="text-base font-semibold">kcal</span></div></div>}<Button className="h-12 w-full sticky bottom-[calc(env(safe-area-inset-bottom)+72px)] sm:bottom-4" onClick={() => setActive(true)} disabled={!flow.length}>Start session</Button></div>
      </section>
    </div>
  );
}
