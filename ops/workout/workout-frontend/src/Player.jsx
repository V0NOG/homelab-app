import React, { useEffect, useMemo, useRef, useState } from "react";
import dayjs from "dayjs";
import { Bell, ChevronLeft, ChevronRight, Clock3, Dumbbell, Pause, Play, Plus, RotateCcw, Sparkles, X } from "lucide-react";
import { api } from "./api";
import DatePicker from "./DatePicker.jsx";
import { Button } from "./components/ui/button";

const QUICK_STRETCHES = [
  ["Neck release", 45], ["Shoulder opener", 60], ["Hip flexor stretch", 60],
  ["Hamstring hold", 60], ["Calf stretch", 45],
];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const seconds = (value) => Math.max(0, Math.round(Number(value) || 0));
function duration(value) {
  const total = seconds(value);
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return min ? `${min}:${String(sec).padStart(2, "0")}` : `0:${String(sec).padStart(2, "0")}`;
}
function labelFor(type) {
  return type === "rest" ? "Recovery" : type === "stretch" ? "Mobility" : "Strength";
}
function toneFor(type) {
  return type === "rest" ? "border-sky-400/25 bg-sky-400/10 text-sky-200"
    : type === "stretch" ? "border-lime-400/25 bg-lime-400/10 text-lime-200"
    : "border-primary/25 bg-primary/10 text-primary";
}

function makeSession(plan) {
  const scheduled = (Array.isArray(plan) ? plan : []).filter((item) => item?.status !== "done" && item?.status !== "ahead");
  const blocks = [];
  scheduled.forEach((item, index) => {
    const template = item?.templateId || {};
    const target = Number(item?.target || template?.dailyTarget || template?.defaultSetSize || 0);
    blocks.push({
      id: item?._id || `exercise-${index}`,
      dailyId: item?._id,
      type: "exercise",
      title: template?.name || item?.name || "Workout block",
      detail: target ? `${target} ${template?.unit || "reps"}` : "Complete at your pace",
      durationSec: 60,
      target,
    });
    if (index < scheduled.length - 1) blocks.push({ id: `rest-${item?._id || index}`, type: "rest", title: "Reset and breathe", detail: "Get ready for the next movement", durationSec: 45 });
  });
  return blocks;
}

function ProgressRing({ remaining, total, type }) {
  const radius = 88;
  const circumference = 2 * Math.PI * radius;
  const percent = total ? clamp(remaining / total, 0, 1) : 0;
  const accent = type === "stretch" ? "#bef264" : type === "rest" ? "#7dd3fc" : "#8bb7ff";
  return (
    <div className="relative grid h-56 w-56 place-items-center sm:h-64 sm:w-64" aria-label={`${duration(remaining)} remaining`}>
      <svg className="absolute inset-0 h-full w-full -rotate-90" viewBox="0 0 200 200" aria-hidden="true">
        <circle cx="100" cy="100" r={radius} fill="none" stroke="rgba(255,255,255,.09)" strokeWidth="8" />
        <circle cx="100" cy="100" r={radius} fill="none" stroke={accent} strokeWidth="8" strokeLinecap="round" strokeDasharray={circumference} strokeDashoffset={circumference * (1 - percent)} className="transition-[stroke-dashoffset] duration-500" />
      </svg>
      <div className="text-center"><div className="text-5xl font-black tabular-nums tracking-tight sm:text-6xl">{duration(remaining)}</div><div className="mt-1 text-xs font-semibold uppercase tracking-[.18em] text-muted-foreground">remaining</div></div>
    </div>
  );
}

function SessionPlayer({ blocks, onClose, onFinish }) {
  const [index, setIndex] = useState(0);
  const [running, setRunning] = useState(false);
  const [remaining, setRemaining] = useState(() => seconds(blocks[0]?.durationSec));
  const [notice, setNotice] = useState(false);
  const [saving, setSaving] = useState(false);
  const audioContext = useRef(null);
  const block = blocks[index];
  const isTimed = block?.type !== "exercise";
  const total = seconds(block?.durationSec);

  const goTo = (nextIndex) => {
    const safe = clamp(nextIndex, 0, Math.max(0, blocks.length - 1));
    setIndex(safe);
    setRemaining(seconds(blocks[safe]?.durationSec));
    setRunning(false);
  };
  const chime = () => {
    try {
      const context = audioContext.current || new AudioContext();
      audioContext.current = context;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 740;
      gain.gain.setValueAtTime(0.06, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.25);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(); oscillator.stop(context.currentTime + 0.25);
      navigator.vibrate?.([80, 45, 100]);
    } catch { /* audio is optional */ }
  };

  useEffect(() => {
    if (!running || !isTimed || remaining <= 0) return;
    const timer = window.setTimeout(() => setRemaining((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [running, isTimed, remaining]);

  useEffect(() => {
    if (!isTimed || remaining !== 0) return;
    setRunning(false);
    chime();
    if (notice && "Notification" in window && Notification.permission === "granted") new Notification("OctaRep", { body: `${block.title} complete. Ready for the next step?` });
  // The completion effect should run once for each new block, not when a callback identity changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remaining, isTimed, index]);

  async function completeExercise() {
    if (!block) return;
    setSaving(true);
    try {
      if (block.dailyId && block.target) await api.completeSet(block.dailyId, block.target);
      chime();
      if (index === blocks.length - 1) onFinish(); else goTo(index + 1);
    } finally { setSaving(false); }
  }
  async function enableAlerts() {
    if (!("Notification" in window)) return;
    setNotice((await Notification.requestPermission()) === "granted");
  }
  if (!block) return null;

  return (
    <section className="fixed inset-0 z-50 overflow-y-auto bg-[#071529] text-slate-50" role="dialog" aria-modal="true" aria-label="Workout player">
      <div className="mx-auto flex min-h-full max-w-3xl flex-col px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))] sm:px-8">
        <header className="flex items-center justify-between gap-3"><div><div className="text-xs font-bold uppercase tracking-[.2em] text-slate-400">Live session</div><div className="mt-1 text-sm text-slate-300">Step {index + 1} of {blocks.length}</div></div><button onClick={onClose} className="grid h-11 w-11 place-items-center rounded-full border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10" aria-label="Exit player"><X size={20} /></button></header>
        <main className="flex flex-1 flex-col items-center justify-center py-8 text-center sm:py-12">
          <span className={`rounded-full border px-3 py-1 text-xs font-bold uppercase tracking-[.16em] ${toneFor(block.type)}`}>{labelFor(block.type)}</span>
          <h1 className="mt-5 max-w-xl text-3xl font-black tracking-tight sm:text-5xl">{block.title}</h1>
          <p className="mt-3 max-w-md text-sm leading-6 text-slate-400">{block.detail}</p>
          <ProgressRing remaining={isTimed ? remaining : total} total={total} type={block.type} />
          {isTimed && remaining === 0 ? <div className="rounded-2xl border border-lime-300/25 bg-lime-300/10 px-4 py-3 text-sm font-semibold text-lime-100">Timer complete. Move on when you are ready.</div> : null}
          {block.type === "exercise" ? <Button className="mt-6 h-14 min-w-60 rounded-2xl text-base" onClick={completeExercise} disabled={saving}>{saving ? "Saving…" : "Complete exercise"}</Button> : <Button className="mt-6 h-14 min-w-60 rounded-2xl text-base" onClick={() => setRunning((value) => !value)}>{running ? <><Pause size={18} /> Pause timer</> : <><Play size={18} fill="currentColor" /> {remaining === 0 ? "Start again" : "Start timer"}</>}</Button>}
          {isTimed && <button className="mt-4 text-sm font-medium text-slate-400 underline-offset-4 hover:text-slate-200 hover:underline" onClick={() => { setRemaining(total); setRunning(false); }}>Reset timer</button>}
        </main>
        <footer className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 border-t border-white/10 pt-4"><Button variant="outline" className="border-white/15 bg-white/5 text-slate-100 hover:bg-white/10 hover:text-white" onClick={() => goTo(index - 1)} disabled={!index}><ChevronLeft size={18} /> Back</Button><button className="grid h-11 w-11 place-items-center rounded-full border border-white/10 text-slate-300 hover:bg-white/10" onClick={enableAlerts} aria-label="Enable timer alerts"><Bell size={18} /></button><Button className="justify-self-end" onClick={() => index === blocks.length - 1 ? onFinish() : goTo(index + 1)}>{index === blocks.length - 1 ? "Finish" : "Next"}<ChevronRight size={18} /></Button></footer>
      </div>
    </section>
  );
}

export default function Player() {
  const [date, setDate] = useState(dayjs().format("YYYY-MM-DD"));
  const [plan, setPlan] = useState([]);
  const [blocks, setBlocks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [playing, setPlaying] = useState(false);

  async function load(selectedDate = date) {
    setLoading(true);
    try {
      const next = await api.getPlan(selectedDate);
      setPlan(Array.isArray(next) ? next : []);
      setBlocks(makeSession(next));
    } finally { setLoading(false); }
  }
  useEffect(() => { load(date); }, [date]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = useMemo(() => blocks.reduce((sum, block) => sum + seconds(block.durationSec), 0), [blocks]);
  const work = blocks.filter((block) => block.type === "exercise").length;
  const addBlocks = (entries) => setBlocks((current) => [...current, ...entries.map(([title, durationSec], index) => ({ id: `${title}-${Date.now()}-${index}`, type: "stretch", title, detail: "Breathe slowly and keep the position comfortable.", durationSec }))]);

  return (
    <div className="stack pb-6">
      {playing && <SessionPlayer blocks={blocks} onClose={() => setPlaying(false)} onFinish={async () => { setPlaying(false); await load(date); }} />}
      <section className="overflow-hidden rounded-3xl border border-primary/20 bg-[radial-gradient(circle_at_80%_20%,rgba(147,197,253,.2),transparent_26%),linear-gradient(135deg,rgba(10,26,54,.95),rgba(11,25,47,.72))] p-5 text-slate-50 shadow-2xl sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4"><div><div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[.19em] text-blue-200"><Sparkles size={14} /> Guided player</div><h1 className="mt-3 text-3xl font-black tracking-tight sm:text-4xl">Train with less friction.</h1><p className="mt-2 max-w-xl text-sm leading-6 text-slate-300">Your planned exercises, recovery and mobility in one calm, full-screen flow.</p></div><div className="w-full sm:w-56"><DatePicker value={date} onChange={setDate} /></div></div>
        <div className="mt-7 grid grid-cols-3 gap-2 sm:max-w-lg"><div className="rounded-2xl border border-white/10 bg-white/10 p-3"><div className="text-xs text-slate-300">Steps</div><div className="mt-1 text-2xl font-black">{blocks.length}</div></div><div className="rounded-2xl border border-white/10 bg-white/10 p-3"><div className="text-xs text-slate-300">Exercises</div><div className="mt-1 text-2xl font-black">{work}</div></div><div className="rounded-2xl border border-white/10 bg-white/10 p-3"><div className="text-xs text-slate-300">Time</div><div className="mt-1 text-2xl font-black">{duration(total)}</div></div></div>
        <div className="mt-6 flex flex-wrap gap-2"><Button className="h-12 rounded-xl px-5" onClick={() => setPlaying(true)} disabled={!blocks.length}><Play size={18} fill="currentColor" /> Start session</Button><Button variant="outline" className="h-12 rounded-xl border-white/20 bg-white/5 text-white hover:bg-white/10 hover:text-white" onClick={() => load(date)}><RotateCcw size={17} /> Reset to plan</Button></div>
      </section>
      <section className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="card overflow-hidden"><div className="flex items-center justify-between gap-3 border-b border-border p-4 sm:p-5"><div><h2 className="font-bold">Session queue</h2><p className="small mt-1">Tap Start when this looks right.</p></div><span className="small">{loading ? "Loading…" : `${blocks.length} steps`}</span></div>
          {blocks.length ? <ol className="divide-y divide-border">{blocks.map((block, index) => <li key={block.id} className="flex items-center gap-3 p-4 sm:px-5"><div className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl border text-xs font-bold ${toneFor(block.type)}`}>{index + 1}</div><div className="min-w-0 flex-1"><div className="truncate font-semibold">{block.title}</div><div className="small mt-0.5">{labelFor(block.type)} · {block.type === "exercise" ? block.detail : duration(block.durationSec)}</div></div>{block.type === "exercise" ? <Dumbbell className="text-muted-foreground" size={18} /> : <Clock3 className="text-muted-foreground" size={18} />}</li>)}</ol> : <div className="p-8 text-center"><div className="font-semibold">Nothing planned yet</div><p className="small mt-2">Add a mobility routine below, or schedule exercises in Today.</p></div>}</div>
        <aside className="space-y-4"><div className="card p-4 sm:p-5"><h2 className="font-bold">Quick mobility</h2><p className="small mt-1">Add a focused stretch sequence to the end of this session.</p><Button variant="outline" className="mt-4 w-full" onClick={() => addBlocks(QUICK_STRETCHES)}><Plus size={17} /> Add 5-minute flow</Button><Button variant="outline" className="mt-2 w-full" onClick={() => addBlocks([["Easy recovery", 60]])}><Plus size={17} /> Add recovery minute</Button></div><div className="rounded-2xl border border-lime-400/20 bg-lime-400/10 p-4 text-sm text-lime-950 dark:text-lime-100"><div className="font-bold">Built for a phone</div><p className="mt-1 leading-5 opacity-80">The live player has large controls, safe-area spacing, timer alerts and a screen that stays focused on the current step.</p></div></aside>
      </section>
    </div>
  );
}
