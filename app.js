import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Capacitor } from "@capacitor/core";
import {
  beginStravaConnect,
  deleteAccount,
  disconnectStrava,
  getAppState,
  getCurrentUser,
  getStravaStatus,
  invokeAssistant,
  isBackendConfigured,
  saveAppState,
  sendPasswordRecovery,
  sendVerification,
  signIn,
  signOut,
  signUp,
  syncStravaActivities,
  updatePassword,
  updateRecoveredPassword,
  verifyEmail
} from "./src/backend.js";
import { connectHealthStore, hasHealthPermissions, syncHealthStore } from "./src/health.js";
import { buildTrainingPlan } from "./src/training-plan.js";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const FOOD_CATALOG = [
  { name: "Scottish Porridge Oats", portion: "40 g", kcal: 150, protein: 5, carbs: 27, fat: 3, fibre: 4 },
  { name: "Banana", portion: "1 medium", kcal: 105, protein: 1, carbs: 27, fat: 0, fibre: 3 },
  { name: "Greek yoghurt with fruit", portion: "1 bowl", kcal: 210, protein: 18, carbs: 26, fat: 5, fibre: 3 },
  { name: "Toast with honey", portion: "2 slices", kcal: 230, protein: 7, carbs: 45, fat: 3, fibre: 4 },
  { name: "Chicken and rice", portion: "1 plate", kcal: 480, protein: 35, carbs: 58, fat: 10, fibre: 3 },
  { name: "Recovery smoothie", portion: "1 glass", kcal: 290, protein: 22, carbs: 42, fat: 5, fibre: 5 },
  { name: "Peanut butter toast", portion: "2 slices", kcal: 320, protein: 13, carbs: 35, fat: 15, fibre: 6 },
  { name: "Apple", portion: "1 medium", kcal: 95, protein: 0, carbs: 25, fat: 0, fibre: 4 }
];
const MISSIONS = [
  { name: "Easy run", note: "Build your base", sessionId: "easy" },
  { name: "Strength", note: "Support your running", sessionId: "strength" },
  { name: "Steady run", note: "Build a comfortable rhythm", sessionId: "tempo" },
  { name: "Long easy run", note: "Extend your time on feet", sessionId: "long" }
];

function isoDate(date) {
  const y = date.getFullYear(), m = String(date.getMonth() + 1).padStart(2, "0"), d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
function mondayOf(date) {
  const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  copy.setDate(copy.getDate() - ((copy.getDay() + 6) % 7));
  return copy;
}
function makeDefaultState() {
  return {
    schema: 4, screen: "welcome", authenticated: false, appReady: false,
    displayName: "", accountEmail: "", authMode: "Sign up", aiConsentAt: null,
    errorMessage: "",         integrations: { Strava: false, Health: false }, providerStatus: {}, healthEnabled: false,
    integrationScopes: {}, syncState: {}, weeks: [], activeWeek: 1, planTitle: "",
    planCompleted: false, trophies: [], runs: [],
    selectedSessionId: null, adaptations: {}, selectedReasons: [],
    availableHours: 4.5, availableDays: ["Mon", "Tue", "Fri"], planFeeling: "Energised",
    recovery: { sleepHours: 0, energy: 3, feeling: "Normal", updatedAt: isoDate(new Date()) },
    nutritionProfile: { age: 30, weightKg: 65, heightCm: 170, bmrFormula: "A", steps: 0 },
    macroTargets: { protein: 0, carbs: 0, fat: 0, fibre: 0 },
    foodEntries: [],
    selectedMeal: "Breakfast", foodSearch: "",
    conversations: [], activeConversationId: null, ghost: false, ghostMessages: [],
    notifications: { training: true, carbs: true, hydration: true, recovery: true, time: "08:00" },
    notificationLog: [], importStatus: "idle", importMessage: "", importError: "",
    period: "Week", selectedDate: isoDate(new Date()),
    toast: "", modal: null, pendingProvider: null, pendingAI: false, runIndex: 0
  };
}
let state = makeDefaultState();
let routeStack = [];
let toastTimer;
let persistQueue = Promise.resolve();
let persistTimer;
let authReadyPromise = Promise.resolve();
let pendingRecovery = null;
const app = document.querySelector("#app");
const modalRoot = document.querySelector("#modal-root");

function persist() {
  if (!state.authenticated || state.ghost || !isBackendConfigured) return;
  const userId=activeSessionUserId;
  clearTimeout(persistTimer);
  persistTimer=window.setTimeout(()=>enqueuePersist(userId),250);
}
function enqueuePersist(userId) {
  if(!userId) return;
  const payload=persistedState();
  persistQueue = persistQueue
    .catch(() => {})
    .then(() => saveAppState(payload,userId))
    .catch((error) => {
      state.errorMessage = `Could not save your changes: ${error.message}`;
      render();
    });
}
function flushPersist() {
  if(persistTimer) {
    clearTimeout(persistTimer);
    persistTimer=null;
    enqueuePersist(activeSessionUserId);
  }
  return persistQueue;
}
function persistedState() {
  const {
    appReady, authenticated, accountEmail, displayName, errorMessage, modal,
    toast, pendingProvider, pendingAI, importStatus, importMessage, importError,
    providerStatus, healthConnected, healthEnabled, ...stored
  } = state;
  return stored;
}
function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function fmtKm(km) { return Number(km || 0).toFixed(Number(km || 0) % 1 ? 1 : 0); }
function formatPace(durationSeconds, distanceKm) {
  const paceSeconds = Math.round(durationSeconds / distanceKm);
  return `${Math.floor(paceSeconds / 60)}:${String(paceSeconds % 60).padStart(2, "0")}`;
}
function parseLocalDate(value) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}
function dateLabel(value, options = { weekday: "short", month: "short", day: "numeric" }) {
  return parseLocalDate(value).toLocaleDateString(undefined, options);
}
function allSessions() { return state.weeks.flat(); }
function findSession(id) {
  const sessions = allSessions();
  return sessions.find(session => session.id === id) || sessions.find(session => session.templateId === id);
}
function activeWeekSessions() { return state.weeks[state.activeWeek - 1] || []; }
function weekStartDate(weekNumber) {
  const sessions=state.weeks[weekNumber-1]||[];
  if(!sessions.length) return mondayOf(new Date());
  const earliest=sessions.map(session=>parseLocalDate(session.originalDate)).sort((a,b)=>a-b)[0];
  return mondayOf(earliest);
}
function activeWeekDistance() {
  return activeWeekSessions().filter(s => s.type === "Run" && s.status !== "cancelled").reduce((n, s) => n + s.km, 0);
}
function go(screen) {
  if (screen !== state.screen) routeStack.push(state.screen);
  state.screen = screen;
  state.modal = null;
  render();
}
function back() {
  state.screen = routeStack.pop() || "home";
  state.modal = null;
  render();
}
function toast(message) {
  state.toast = message;
  render();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { state.toast = ""; render(); }, 2600);
}
function button(label, action, cls = "button", attrs = "") {
  return `<button class="${cls}" data-action="${action}" ${attrs}>${label}</button>`;
}
function section(title, right = "") { return `<div class="section-title"><h2>${title}</h2>${right}</div>`; }
function header(title = "Stride", action = "notifications", icon = "♧", backButton = false) {
  return `<div class="topline">${backButton ? `<button class="back-button" data-action="back">‹ Back</button>` : `<span class="brand">${title}</span>`}
    <div class="top-actions">${action ? `<button class="icon-button" aria-label="${action}" data-action="${action}">${icon}</button>` : ""}</div></div>`;
}
function bottomNav(active = "home") {
  return `<nav class="bottom-nav">${[["home","⌂","Home"],["plan","▦","Plan"],["assistant","✧","Assistant"],["profile","♙","Profile"]].map(([id,icon,label]) =>
    `<button class="nav-item ${active === id ? "active" : ""}" data-action="nav" data-screen="${id}"><span>${icon}</span>${label}</button>`).join("")}</nav>`;
}
function wrap(content, active = "home", showNav = true) {
  return `<main class="screen-scroll">${content}</main>${showNav ? bottomNav(active) : ""}`;
}
function metric(label, value, note = "") {
  return `<div class="metric"><span>${label}</span><strong>${value}</strong>${note ? `<small class="muted">${note}</small>` : ""}</div>`;
}
function progressBar(value, max = 100) {
  return `<div class="bar"><span style="width:${Math.max(0, Math.min(value / max * 100, 100))}%"></span></div>`;
}
function planStreak() {
  const weeks = state.weeks.map((sessions, index) => {
    const eligible = sessions.filter(s => s.status !== "cancelled");
    return { index, eligible, complete: eligible.length > 0 && eligible.every(s => s.status === "completed") };
  });
  let weekCount = 0;
  let latestWeek = Math.min(state.activeWeek - 1, weeks.length - 1);
  const active = weeks[latestWeek];
  if (active && !active.complete && (!active.eligible.length || !active.eligible.every(s => s.status === "completed" || s.status === "cancelled"))) latestWeek--;
  for (let i = latestWeek; i >= 0 && weeks[i].complete; i--) weekCount++;
  const completeDates = [...new Set(allSessions().filter(s => s.status === "completed").map(s => s.completedDate || s.scheduledDate))].sort();
  let dayCount = 0;
  const today = new Date();
  const todayISO = isoDate(today);
  const cursor = parseLocalDate(completeDates.includes(todayISO) ? todayISO : isoDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)));
  const set = new Set(completeDates);
  while (set.has(isoDate(cursor))) {
    dayCount++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return { weeks: weekCount, days: dayCount };
}
function bmrEstimate() {
  const p = state.nutritionProfile;
  const base = 10 * p.weightKg + 6.25 * p.heightCm - 5 * p.age;
  return Math.round(base + (p.bmrFormula === "A" ? 5 : -161));
}
function exerciseCalories(date = isoDate(new Date())) {
  return allSessions().filter(s => s.status === "completed" && s.completedDate === date).reduce((total, s) => {
    if (s.type === "Run") return total + Math.round(state.nutritionProfile.weightKg * s.km * 0.95);
    return total + Math.round(state.nutritionProfile.weightKg * (s.duration / 60) * 4);
  }, 0);
}
function dailyEnergyEstimate(date = isoDate(new Date())) {
  return bmrEstimate() + Math.round(state.nutritionProfile.steps * 0.04) + exerciseCalories(date);
}
function recoveryScore() {
  const feelingAdjust = { Energised: 12, Normal: 4, Tired: -9, Sore: -16 };
  const sleep = Math.max(0, Math.min(10, state.recovery.sleepHours));
  return Math.max(0, Math.min(100, Math.round(50 + (sleep - 7) * 5 + (state.recovery.energy - 3) * 7 + (feelingAdjust[state.recovery.feeling] || 0))));
}
function foodsToday() { return state.foodEntries.filter(entry => entry.date === isoDate(new Date())); }
function nutritionTotals() {
  return foodsToday().reduce((total, entry) => {
    for (const key of ["kcal", "protein", "carbs", "fat", "fibre"]) total[key] += Number(entry[key] || 0);
    return total;
  }, { kcal: 0, protein: 0, carbs: 0, fat: 0, fibre: 0 });
}
function weekCompleted(sessions) {
  const eligible = sessions.filter(s => s.status !== "cancelled");
  return eligible.length > 0 && eligible.every(s => s.status === "completed");
}
function awardPlanTrophy() {
  if (state.activeWeek !== state.weeks.length || !state.weeks.every(weekCompleted) || state.planCompleted) return false;
  state.planCompleted = true;
  state.trophies.push({ name: "Stride Finisher", awardedAt: isoDate(new Date()), plan: state.planTitle });
  return true;
}
function completeSession(sessionId) {
  const session = findSession(sessionId);
  if (!session || session.status === "cancelled" || session.status === "completed") return;
  session.status = "completed";
  session.completedDate = isoDate(new Date());
  if (session.type === "Run") {
    const durationSeconds = session.duration * 60;
    state.runs.unshift({
      id: `session-${session.id}-${session.weekNumber}-${Date.now()}`,
      name: session.name, source: "Stride plan", date: session.completedDate,
      distance: session.km, durationSeconds,
      pace: formatPace(durationSeconds, session.km),
      heartRate: null, type: session.type, sessionId: session.id, splits: []
    });
  }
  const trophy = awardPlanTrophy();
  persist();
  state.modal = null;
  render();
  toast(trophy ? "Session completed — your training plan trophy is ready!" : `${session.name} marked complete.`);
}
function planRows(sessions) {
  return sessions.map(session => {
    const status = session.status === "completed" ? "✓ Complete" : session.status === "cancelled" ? "Cancelled" : session.scheduledDate !== session.originalDate ? `Moved · ${dateLabel(session.scheduledDate,{weekday:"short"})}` : "Planned";
    return `<button class="plan-row ${session.status === "completed" ? "changed" : ""}" style="width:100%;text-align:left;color:var(--ink)" data-action="open-session" data-id="${session.id}">
      <span class="plan-day">${dateLabel(session.scheduledDate,{weekday:"short"})}</span><span>${esc(session.name)}<small class="muted" style="display:block">${session.type} · ${status}</small></span><strong>${session.km ? `${fmtKm(session.km)} km` : `${session.duration} min`}</strong>
    </button>`;
  }).join("");
}

function homeScreen() {
  const next = allSessions().find(s => s.status === "planned" && s.scheduledDate >= isoDate(new Date()));
  const todayTotals = nutritionTotals();
  return wrap(`${header("Stride","notifications","♧")}
    <div class="eyebrow">YOUR RUNNING COMPANION</div><h1>Good to see you, ${esc(state.displayName || "runner")}</h1><p class="subhead">Every run has a story. Let’s find yours.</p>
    <section class="hero-card"><div class="row"><span class="eyebrow">NEXT RUN</span><span class="pill">Your plan</span></div>
      <h2>${next ? esc(next.name) : state.weeks.length ? "Recovery day" : "Start with a training plan"}</h2><p>${next ? `${dateLabel(next.scheduledDate)} · ${next.km ? `${fmtKm(next.km)} km` : `${next.duration} min`} · ${next.type}` : state.weeks.length ? "Your plan is up to date" : "Choose a goal and schedule that fit your week."}</p>
      ${button(state.weeks.length ? "View training plan →" : "Create a training plan →", "nav", "button light", `data-screen="plan"`)}
      <div class="hero-metrics"><div class="hero-metric"><span class="muted-light">THIS WEEK</span><strong>${activeWeekSessions().filter(s=>s.status==="completed").length} / ${activeWeekSessions().filter(s=>s.status!=="cancelled").length} sessions</strong></div>
      <div class="hero-metric"><span class="muted-light">PLAN STREAK</span><strong>${planStreak().weeks} weeks · ${planStreak().days} days</strong></div>
      <div class="hero-metric"><span class="muted-light">NUTRITION</span><strong>${todayTotals.kcal} / ${dailyEnergyEstimate()} kcal</strong></div></div>
    </section>
    ${section("Your running at a glance")}
    <div class="metric-grid">${metric("RECENT DISTANCE",`${state.runs.slice(0,7).reduce((n,r)=>n+r.distance,0).toFixed(1)} km`,"Last 7 recorded activities")}${metric("YOUR GOAL","10K","Target time 55:00")}</div>
    ${section("Recovery check-in",`<button class="text-button" data-action="nav" data-screen="recovery">Open zone →</button>`)}
    <button class="card soft row" style="width:100%;text-align:left;color:var(--ink)" data-action="nav" data-screen="recovery"><span class="round-icon">♥</span><span class="grow"><strong>Recovery estimate · ${recoveryScore()}</strong><br><small class="muted">${esc(state.recovery.feeling)} · Sleep ${state.recovery.sleepHours}h</small></span><span class="arrow">›</span></button>
    ${section("Tips for today",`<button class="text-button" data-action="nav" data-screen="nutrition">Nutrition →</button>`)}
    <div class="card"><strong>${todayTotals.carbs < 60 ? "Consider fueling with carbohydrates today" : "Keep the easy days easy"}</strong><p class="muted" style="margin:5px 0 0">Suggestions use logged food, estimated movement, planned training, and your check-in.</p></div>
    ${section("Recent runs",button("＋ Import run","nav","text-button",`data-screen="import"`))}
    ${state.runs.slice(0,3).map((run,i)=>`<button class="run-row" style="width:100%;text-align:left;color:var(--ink);margin-bottom:8px" data-action="run-detail" data-index="${i}"><span class="run-icon">↗</span><span class="grow"><strong>${esc(run.name)}</strong><small>${dateLabel(run.date)} · ${fmtKm(run.distance)} km · ${run.pace || "—"} /km</small></span><span class="arrow">›</span></button>`).join("") || `<div class="card muted">No runs yet. Import an activity to get started.</div>`}
    <div class="quick-grid"><button class="quick-tile" data-action="nav" data-screen="nutrition"><span>◉</span><strong>Log nutrition</strong></button><button class="quick-tile" data-action="nav" data-screen="weekly"><span>▦</span><strong>Weekly review</strong></button></div>`, "home");
}

function devicesScreen() {
  const strava = state.providerStatus?.strava;
  const healthConnected = Capacitor.isNativePlatform()&&state.healthEnabled;
  return wrap(`${header("Connect your devices",null,"",true)}<h1>Connect your data</h1><p class="subhead">Each connection is optional. Stride requests only the data described below.</p>
    <div class="device-row" style="margin-bottom:9px"><span class="run-icon">S</span><span class="grow"><strong>Strava</strong><small>Import your activity history from Strava after authorization.</small>${strava?.connected?`<small class="tag">✓ Connected${strava.lastSyncedAt?` · Last sync ${dateLabel(strava.lastSyncedAt.slice(0,10))}`:""}</small>`:""}</span>
    <button class="button ${strava?.connected?"light":""} small" data-action="${strava?.connected?"manage-provider":"connect-provider"}" data-provider="Strava">${strava?.connected?"Manage":"Connect"}</button></div>
    <div class="device-row" style="margin-bottom:9px"><span class="run-icon">H</span><span class="grow"><strong>Apple Health / Health Connect</strong><small>Read workouts and sleep. Zepp data is available only if you sync it to your device’s health store.</small>${healthConnected?`<small class="tag">✓ Connected · ${esc(state.syncState.health || "Permissions granted")}</small>`:""}</span>
    <button class="button ${healthConnected?"light":""} small" data-action="${healthConnected?"manage-provider":"connect-provider"}" data-provider="Health">${healthConnected?"Sync":"Connect"}</button></div>
    <div class="card soft"><b>Privacy & permission</b><p class="tiny muted" style="margin:6px 0 0">Stride reads health data only after you grant operating-system permission. Disconnecting removes Stride’s imported copy; it does not delete data from Strava, Apple Health, Health Connect, or Zepp.</p></div>
    ${button("Import a run file","nav","button outline primary",`data-screen="import"`)}
    <div style="height:8px"></div>${button("Skip for now","nav","button primary",`data-screen="home"`)}`, "profile");
}

function planSetupScreen() {
  const selectedDays = state.planDraft?.runDays || ["Tue", "Thu", "Sun"];
  return wrap(`${header("Build your plan",null,"",true)}<h1>Create your training plan</h1>
    <p class="subhead">Stride builds a progressive weekly schedule from your goal, recent running volume, and available days. It is general training guidance, not medical advice.</p>
    <form id="plan-form" class="card stack">
      <label>Goal<select name="goal" required><option>5K</option><option selected>10K</option><option>Half marathon</option></select></label>
      <label>Plan length<select name="weeks" required><option value="4">4 weeks</option><option value="6">6 weeks</option><option value="8" selected>8 weeks</option><option value="12">12 weeks</option></select></label>
      <label>Current weekly running distance (km)<input class="text-input" type="number" name="currentWeeklyKm" min="0" max="160" step="0.5" value="0" required><small class="muted">Enter 0 if you’re new to running. Your first plan starts conservatively.</small></label>
      <fieldset class="plan-days"><legend>Days available to run (choose 3 to 5)</legend><div class="day-strip">${DAYS.map(day=>`<label class="day-chip ${selectedDays.includes(day)?"selected":""}"><input type="checkbox" name="runDays" value="${day}" ${selectedDays.includes(day)?"checked":""}>${day}</label>`).join("")}</div></fieldset>
      <div class="card soft tiny">Plans include three runs and one strength/mobility session per week, with easy effort cues. Adjust or stop training if you feel unwell or injured.</div>
      <button class="button primary" type="submit">Build my plan</button>
    </form>`, "plan", false);
}

function planScreen() {
  if (!state.weeks.length) {
    return wrap(`${header("Stride",null,"")}<h1>Your training plan</h1><p class="subhead">Create a plan based on your goal, current running volume, and availability.</p>
      <div class="card soft"><b>No active plan yet</b><p class="muted">Your plan will be saved to your Stride account and can be adapted as your schedule changes.</p></div>
      ${button("Create a custom plan","nav","button primary",`data-screen="planSetup"`)}`, "plan");
  }
  const sessions = activeWeekSessions();
  const streak = planStreak();
  const completed = sessions.filter(s=>s.status==="completed").length;
  const eligible = sessions.filter(s=>s.status!=="cancelled").length;
  const missionList = MISSIONS.map((mission,index)=>{
    const matches=sessions.find(s=>s.templateId===mission.sessionId);
    const done=matches?.status==="completed";
    const priorDone=MISSIONS.slice(0,index).every(previous=>{
      const previousSession=sessions.find(s=>s.templateId===previous.sessionId);
      return previousSession?.status==="completed"||!previousSession;
    });
    const status=done?"COMPLETE":matches?.status==="cancelled"?"CANCELLED":priorDone?"TODAY":"LOCKED";
    return `<button class="mission" data-action="${status==="LOCKED"?"locked-mission":"mission-session"}" data-id="${matches?.id||""}" style="text-align:left"><span class="round-icon">${done?"✓":status==="TODAY"?"●":"○"}</span><span class="grow"><strong>${mission.name}</strong><br><small class="muted">${mission.note}</small></span><span class="tag">${status}</span></button>`;
  }).join("");
  return wrap(`${header("Stride",null,"")}<h1>Your running journey</h1>
    <div class="card row"><div><span class="eyebrow">PLAN STREAK</span><h2 style="margin:5px 0">${streak.weeks} weeks · ${streak.days} days</h2></div><div><span class="eyebrow">JOURNEY PROGRESS</span><h2 style="margin:5px 0">${Math.round((state.activeWeek-1 + (eligible?completed/eligible:0))/state.weeks.length*100)}%</h2></div></div>
    ${section(`Week ${state.activeWeek} · Roadmap`, `<div class="button-row" style="gap:4px">${button("‹","week-change","button light small",`data-delta="-1"`)}${button("›","week-change","button light small",`data-delta="1"`)}</div>`)}
    <p class="muted">Complete each mission to unlock the next level. Cancelled or rescheduled sessions alone do not break a streak.</p><div class="stack">${missionList}</div>
    ${section("This week")}<div class="card">${planRows(sessions)}<div class="divider"></div><div class="row"><b>Planned run distance</b><strong>${activeWeekDistance().toFixed(1)} km</strong></div><div class="row tiny muted"><span>Completed sessions</span><b>${completed} / ${eligible}</b></div></div>
    ${state.planCompleted?`<div class="card soft"><span class="pill">🏆 PLAN COMPLETE</span><h2 style="margin-top:8px">${esc(state.trophies[state.trophies.length-1]?.name||"Stride Finisher")}</h2><p class="muted">You completed ${esc(state.planTitle)}.</p></div>`:`<div class="card soft"><span class="eyebrow">NEXT MISSION</span><h3 style="margin-top:7px">${completed>=eligible?"Week complete — move to the next week":"Complete planned sessions to progress"}</h3>
      ${state.activeWeek<state.weeks.length?button("Next week →","week-change","button small",`data-delta="1"`):"<small class='muted'>Complete all non-cancelled sessions in the final week to earn your trophy.</small>"}</div>`}
    <div class="button-row">${button("Weekly review","nav","button outline small",`data-screen="weekly"`)}${button("Adapt my week","start-adapt","button small")}</div>
    <div style="height:8px"></div>${button("Create a different plan","nav","button outline primary",`data-screen="planSetup"`)}`, "plan");
}

function sessionScreen() {
  const session=findSession(state.selectedSessionId);
  if(!session) return wrap(`${header("Planned session",null,"",true)}<p>Session not found.</p>`, "plan");
  const isComplete=session.status==="completed", isCancelled=session.status==="cancelled";
  return wrap(`${header("Planned session",null,"",true)}<span class="tag">WEEK ${session.weekNumber} · ${session.type.toUpperCase()}</span>
    <p class="muted" style="margin-top:12px">${dateLabel(session.scheduledDate)} · ${esc(session.name)}</p>
    <section class="card"><h1>${esc(session.name)}</h1><p class="muted">Part of ${esc(state.planTitle)}.</p><div class="metric-grid">${metric("DISTANCE",session.km?`${fmtKm(session.km)} km`:"—")}${metric("DURATION",`${session.duration} min`)}${metric("TARGET PACE",session.km?"Comfortable effort":"Strength session")}${metric("STATUS",isComplete?"Completed":isCancelled?"Cancelled":"Planned")}</div></section>
    ${session.type==="Run"?`<div class="card soft"><span class="eyebrow">FUEL TIP</span><p style="margin:8px 0">Review run-specific carbohydrate and hydration guidance.</p>${button("View fueling guidance →","nav","text-button",`data-screen="fuel"`)}</div>`:""}
    ${isComplete?`<div class="card soft"><b>Session completed</b><p class="muted" style="margin:4px 0 0">This session contributes to your plan progress.</p></div>`:isCancelled?`<div class="card soft"><b>Cancelled sessions are streak-neutral</b><p class="muted" style="margin:4px 0 0">They are excluded from the week’s completion requirement.</p>${button("Restore session","restore-session","button outline small",`data-id="${session.id}"`)}</div>`:`${button("Mark session complete","complete-session","button primary",`data-id="${session.id}"`)}
      <div class="button-row" style="margin-top:8px">${button("Move session","move-session","button outline small",`data-id="${session.id}"`)}${button("Cancel session","cancel-session","button outline small",`data-id="${session.id}"`)}</div>`}
    <div class="card tiny muted">Moving a session keeps it in its original plan week and does not reset a streak. Completion is recorded only when you mark the workout done.</div>`, "plan");
}

function weeklyScreen() {
  const sessions=activeWeekSessions();
  if (!sessions.length) return wrap(`${header("Weekly review",null,"",true)}<h1>Weekly review</h1><p class="muted">Create a training plan before reviewing your week.</p>${button("Create a plan","nav","button primary",`data-screen="planSetup"`)}`, "plan", false);
  const weekStart=isoDate(weekStartDate(state.activeWeek));
  const weekEnd=parseLocalDate(weekStart);
  weekEnd.setDate(weekEnd.getDate()+7);
  const runs=state.runs.filter(run=>run.date>=weekStart&&run.date<isoDate(weekEnd));
  const distance=runs.reduce((n,r)=>n+r.distance,0);
  const completed=sessions.filter(s=>s.status==="completed").length;
  const total=sessions.filter(s=>s.status!=="cancelled").length;
  return wrap(`${header("Weekly review",null,"")}<div class="eyebrow">WEEK ${state.activeWeek} · PLAN REVIEW</div><h1>Weekly review</h1><p class="subhead">A quick look at your completed training and what’s planned next.</p>
    <div class="card metric-grid">${metric("SESSIONS",`${completed} / ${total}`)}${metric("RUN DISTANCE",`${distance.toFixed(1)} km`)}${metric("PLAN STREAK",`${planStreak().weeks} weeks`)}${metric("NEXT WEEK","Review plan")}</div>
    <div class="card"><h2>What went well</h2><p>${completed?`✓ Completed ${completed} planned session${completed===1?"":"s"} this week`:"• Your planned sessions are ready when you are."}</p><p style="margin:0">✓ Activities completed are recorded toward your plan progress.</p></div>
    <div class="card"><h2>What to adjust</h2><p>• Use your check-in and available time to adapt sessions if needed.</p><p style="margin:0">• Cancelled sessions are neutral; reschedule without penalty.</p></div>
    <div class="card soft"><h2>Next week preview</h2><p>${state.weeks[state.activeWeek]?.length?`• ${state.weeks[state.activeWeek].filter(s=>s.type==="Run").length} runs and strength sessions<br>• ${state.weeks[state.activeWeek].filter(s=>s.type==="Run").reduce((n,s)=>n+s.km,0).toFixed(1)} planned kilometres<br>• Review before applying any changes`:"This is the final plan week."}</p></div>
    ${button("Adapt my week →","start-adapt","button primary")}`, "plan");
}

function adaptedSessions() {
  const draft=activeWeekSessions().map(s=>({...s}));
  const tired=["Tired","Sore"].includes(state.recovery.feeling)||state.recovery.sleepHours<6||state.recovery.energy<=2||
    ["Tired","Sore","Fatigued"].includes(state.planFeeling)||state.selectedReasons.includes("Poor sleep")||state.selectedReasons.includes("Feeling sick or sore");
  const available=new Set(state.availableDays);
  const activeRuns=draft.filter(s=>s.type==="Run"&&s.status!=="cancelled");
  if(state.availableHours<3||tired) activeRuns.forEach((s,i)=>{ if(i>0&&s.km>0){s.km=Math.round(s.km*(tired?.75:.85)*10)/10;if(s.name==="Intervals"||s.name==="Tempo run")s.name="Easy run";} });
  const unavailable=activeRuns.filter(s=>!available.has(DAYS[(parseLocalDate(s.scheduledDate).getDay()+6)%7]));
  unavailable.forEach(s=>{const target=state.availableDays.find(day=>!activeRuns.some(other=>other.scheduledDate===weekDate(s.weekNumber,day)&&other.id!==s.id));if(target){s.scheduledDate=weekDate(s.weekNumber,target);} });
  return draft;
}
function weekDate(week,dayName) {
  const monday=weekStartDate(week);
  monday.setDate(monday.getDate()+DAYS.indexOf(dayName));
  return isoDate(monday);
}
function adaptOne() {
  const reasons=["Missed a run","Short on time","Poor sleep","Feeling sick or sore","Travelling","Something else"];
  return wrap(`${header("Adapt my week",null,"",true)}<span class="eyebrow">STEP 1 OF 3</span><div class="progress"><span style="width:33%"></span></div><h1>What happened?</h1><p class="subhead">Select all that apply.</p>
    ${reasons.map(reason=>`<button class="choice-row ${state.selectedReasons.includes(reason)?"selected":""}" data-action="toggle-reason" data-value="${reason}"><strong>${reason}</strong><span class="choice-dot"></span></button>`).join("")}
    ${button("Continue →","adapt-next","button primary")}`, "plan", false);
}
function adaptTwo() {
  return wrap(`${header("Adapt my week",null,"",true)}<span class="eyebrow">STEP 2 OF 3</span><div class="progress"><span style="width:66%"></span></div><h1>Tell us more</h1><p class="subhead">Set your availability and check in with how you feel.</p>
    <div class="card"><h2>Available time this week</h2><input class="slider" type="range" min="1" max="10" step=".5" value="${state.availableHours}" data-input="hours"><p class="muted"><strong>${state.availableHours} hours per week</strong></p>
      <h3>Free days</h3><div class="day-strip">${DAYS.map(d=>`<button class="day-chip ${state.availableDays.includes(d)?"selected":""}" data-action="toggle-day" data-value="${d}">${d}</button>`).join("")}</div></div>
    <div class="card"><h2>How are you feeling?</h2><div class="option-grid">${["Energised","Normal","Fatigued","Tense","Sore"].map(x=>`<button class="option-chip ${state.planFeeling===x?"selected":""}" data-action="set-plan-feeling" data-value="${x}">${x}</button>`).join("")}</div></div>
    <div class="card soft"><b>Recovery inputs</b><p style="margin:6px 0 0">Sleep ${state.recovery.sleepHours}h · Energy ${state.recovery.energy}/5 · Feeling ${state.recovery.feeling}. Use these check-ins as estimates, not medical advice.</p></div>
    ${button("Review updated week →","adapt-next","button primary")}`, "plan", false);
}
function adaptThree() {
  const before=activeWeekSessions(), after=adaptedSessions();
  return wrap(`${header("Adapt my week",null,"",true)}<span class="eyebrow">STEP 3 OF 3</span><div class="progress"><span style="width:100%"></span></div><h1>Review your updated week</h1><p class="subhead">Nothing changes until you confirm.</p>
    <div class="review-columns"><div class="card"><h2>Before</h2>${planRows(before)}</div><div class="card"><h2>After</h2>${planRows(after)}</div></div>
    <div class="card soft"><h2>Why this draft?</h2><p>Uses your selected reasons, free days, available hours, sleep, energy level, and feeling check-in.</p><small class="muted">Recommendations are estimates, not medical advice.</small></div>
    ${button("Apply updated plan","confirm-adapt","button primary")}<div style="height:8px"></div>${button("Keep original plan","keep-plan","button outline primary")}`, "plan", false);
}

function recoveryScreen() {
  const score=recoveryScore(), feelingOptions=["Energised","Normal","Tired","Sore"];
  return wrap(`${header("Recovery Zone",null,"")}<h1>Recovery Zone</h1><p class="subhead">Based on your sleep, daily energy, and how you feel.</p>
    <section class="hero-card"><span class="eyebrow">RECOVERY ESTIMATE</span><div class="row" style="align-items:center;margin-top:8px"><strong style="font-size:58px">${score}</strong><div><h2>${score>=75?"Ready for a session":score>=50?"Take a balanced approach":"Prioritise rest"}</h2><p style="margin:0">A personal estimate from your check-in, not a medical assessment.</p></div></div><div class="progress"><span style="width:${score}%;background:#83c9a6"></span></div></section>
    ${section("Your inputs")}<div class="card"><label>Sleep last night <b id="sleep-output">${state.recovery.sleepHours} hours</b><input class="slider" type="range" min="0" max="12" step=".1" value="${state.recovery.sleepHours}" data-input="sleep"></label>
      <label style="display:block;margin-top:14px">Daily energy <b id="energy-output">${state.recovery.energy}/5</b><input class="slider" type="range" min="1" max="5" step="1" value="${state.recovery.energy}" data-input="energy"></label>
      <p class="tiny muted" style="margin:6px 0 0">Sleep can be updated by an optional Apple Health or Health Connect sync.</p></div>
    ${section("How are you feeling?")}<div class="option-grid">${feelingOptions.map(x=>`<button class="option-chip ${state.recovery.feeling===x?"selected":""}" data-action="recovery-feeling" data-value="${x}">${x}</button>`).join("")}</div>
    <div class="card soft" style="margin-top:14px"><b>Suggested next step</b><p style="margin:6px 0 0">${state.recovery.feeling==="Sore"||score<45?"Consider resting or moving a session and seek qualified advice if symptoms concern you.":state.recovery.feeling==="Tired"||score<65?"Consider an easier effort, hydration, and an earlier night.":"Your check-in suggests you may be ready for the planned session."}</p></div>
    <p class="tiny muted">Recovery estimates are informational only; they do not diagnose injury or illness.</p>`, "assistant");
}

function nutritionScreen() {
  const totals=nutritionTotals(), target=dailyEnergyEstimate(), p=state.nutritionProfile;
  const entries=foodsToday();
  return wrap(`${header("Nutrition","go-profile","♙")}<h1>Nutrition</h1><p class="subhead">Fuel your training. See how today’s estimate is built.</p>
    <div class="card" style="margin-top:13px"><div class="row"><h2>Today’s intake</h2><b>${totals.kcal} / ${target} kcal</b></div><div class="metric-grid">
      <div class="calorie-ring"><strong>${totals.kcal}</strong><small>kcal</small><span>${Math.round(totals.kcal/target*100)}% of estimate</span></div>
      <div>${[["Protein",totals.protein,state.macroTargets.protein,"g"],["Carbs",totals.carbs,state.macroTargets.carbs,"g"],["Fat",totals.fat,state.macroTargets.fat,"g"],["Fibre",totals.fibre,state.macroTargets.fibre,"g"]].map(([label,value,max,unit])=>`<div class="inline-stat"><span>${label}</span><b>${value} / ${max} ${unit}</b></div>${progressBar(value,max)}`).join("")}</div></div>
      <p class="tiny muted" style="margin:12px 0 0">Targets are example profile settings; calorie expenditure is estimated, not measured.</p></div>
    <div class="card"><h2>Estimated daily energy expenditure</h2><div class="inline-stat"><span>Basal metabolic rate (estimate)</span><b>${bmrEstimate()} kcal</b></div><div class="inline-stat"><span>Movement (${p.steps.toLocaleString()} steps)</span><b>${Math.round(p.steps*.04)} kcal</b></div><div class="inline-stat"><span>Completed exercise</span><b>${exerciseCalories()} kcal</b></div><div class="divider"></div><strong>Estimated total: ${target} kcal</strong>
      <button class="text-button" data-action="toggle-energy-settings">Edit estimate inputs</button>${state.showEnergySettings?`      <div class="metric-grid"><label>Age<input class="text-input" type="number" min="13" max="100" value="${p.age}" data-input="profile-age"></label><label>Weight (kg)<input class="text-input" type="number" min="30" max="250" value="${p.weightKg}" data-input="profile-weight"></label><label>Height (cm)<input class="text-input" type="number" min="100" max="230" value="${p.heightCm}" data-input="profile-height"></label><label>Daily steps<input class="text-input" type="number" min="0" max="100000" value="${p.steps}" data-input="profile-steps"></label><label>BMR estimate method<select data-input="bmr-formula"><option value="A" ${p.bmrFormula==="A"?"selected":""}>Mifflin–St Jeor (+5)</option><option value="B" ${p.bmrFormula==="B"?"selected":""}>Mifflin–St Jeor (−161)</option></select></label><p class="tiny muted">Energy values are rough estimates based on your profile and entries; they are not measured.</p></div>`:""}</div>
    <div class="card"><h2>Fuel balance vs. training load</h2><strong style="font-size:27px;color:var(--green)">${totals.kcal-target>=0?"+":""}${totals.kcal-target} kcal</strong><p class="muted">Logged intake compared with today’s estimated expenditure.</p></div>
    <div class="card soft"><div class="row"><div><span class="eyebrow">FUEL FOR YOUR NEXT RUN</span><h3>${nextRun()?.name||"No upcoming run"}</h3><small class="muted">${nextRun()?`${fmtKm(nextRun().km)} km · ${dateLabel(nextRun().scheduledDate)}`:"Add a session to your plan."}</small></div>${button("View tips","nav","button small",`data-screen="fuel"`)}</div><p style="margin:10px 0 0">Carbohydrate and hydration reminders depend on your plan and preferences.</p></div>
    ${section("Today’s food log",button("＋ Add food","nav","text-button",`data-screen="addFood"`))}
    <div class="card">${entries.length?entries.map(entry=>`<div class="inline-stat"><span>${esc(entry.name)} · ${esc(entry.meal)} <small class="muted">${esc(entry.portion)}</small></span><b>${entry.kcal} kcal <button class="text-button" data-action="remove-food" data-id="${entry.id}">×</button></b></div>`).join(""):`<p class="muted">No foods logged today.</p>`}</div>`, "home");
}
function nextRun() {
  return allSessions().filter(s=>s.type==="Run"&&s.status==="planned"&&s.scheduledDate>=isoDate(new Date())).sort((a,b)=>a.scheduledDate.localeCompare(b.scheduledDate))[0];
}
function addFoodScreen() {
  const query=state.foodSearch.toLowerCase();
  const results=FOOD_CATALOG.filter(f=>f.name.toLowerCase().includes(query));
  return wrap(`<div class="topline"><button class="back-button" data-action="back">‹ Back</button><button class="text-button" data-action="nav" data-screen="nutrition">Cancel</button></div><h1>Add food</h1>
    <p class="subhead">Search the example food catalog or choose a recent item.</p><input class="search-input" placeholder="Search for a food or meal" value="${esc(state.foodSearch)}" data-input="food-search">
    <h2>Meal</h2><div class="tabs">${["Breakfast","Lunch","Dinner","Snacks"].map(m=>`<button class="${state.selectedMeal===m?"active":""}" data-action="set-meal" data-value="${m}">${m}</button>`).join("")}</div>
    ${section("Foods",`<small class="muted">${isoDate(new Date())}</small>`)}
    <div class="stack">${results.map(food=>`<div class="food-row"><span class="run-icon">◉</span><span class="grow"><strong>${esc(food.name)}</strong><small>${food.portion} · ${food.kcal} kcal</small></span><button class="icon-button" data-action="add-food" data-name="${esc(food.name)}">＋</button></div>`).join("")||`<div class="card muted">No matching foods.</div>`}</div>
    <p class="tiny muted" style="margin-top:12px">Food values are estimates. Barcode and photo scanning and a verified food database are not included in this alpha.</p>`, "home", false);
}
function fuelScreen() {
  const run=nextRun();
  return wrap(`${header("Run fuel",null,"",true)}<div class="eyebrow">STRIDE · FUEL FOR TRAINING</div><h1>Fuel for your run</h1>
    <p class="subhead">${run?`${run.name} · ${fmtKm(run.km)} km · ${dateLabel(run.scheduledDate)}`:"No upcoming planned run"}</p>
    <div class="card"><h2>Before your run</h2><p>Choose an easy-to-digest carbohydrate option and drink to thirst. Suggestions are general guidance.</p><button class="text-button" data-action="nav" data-screen="addFood">Log a meal or snack →</button></div>
    <div class="card"><h2>Hydration reminder</h2><p class="muted">Stride can remind you to hydrate. The reminder does not record water intake.</p></div>
    <div class="card"><h2>After your run</h2><p>Consider a balanced meal with carbohydrates and protein, then log it if you want it included in your diary.</p></div>
    ${button("Got it, I’m ready to run","fuel-done","button primary")}<p class="tiny muted" style="margin-top:10px">Fuel estimates are not medical or dietetic advice.</p>`, "home", false);
}

function importScreen() {
  return wrap(`${header("Import run",null,"",true)}<h1>Import a run</h1><p class="subhead">Import an activity file in FIT, GPX, or TCX format.</p>
    <div class="card"><strong>Supported formats: FIT, GPX, TCX</strong><input id="run-file" type="file" accept=".fit,.gpx,.tcx" hidden>
    ${button("Choose file","choose-file","button primary",`style="margin-top:14px"`)}<p class="tiny muted" style="margin:10px 0 0">The original file is processed on this device and is not uploaded. Imported run details, including route points when present, are saved to your Stride account.</p></div>
    ${state.importStatus==="loading"?`<div class="card"><h2>Reading activity</h2><p>${esc(state.importMessage)}</p><div class="progress"><span style="width:68%"></span></div></div>`:""}
    ${state.importStatus==="error"?`<div class="card"><h2>We couldn’t import this file</h2><p class="muted">${esc(state.importError)}</p>${button("Choose another file","choose-file","button primary")}</div>`:""}
    ${state.importStatus==="success"?`<div class="card soft"><b>Run imported</b><p style="margin:5px 0 0">${esc(state.importMessage)}</p></div>`:""}
    ${button("Back to Home","nav","button outline primary",`data-screen="home"`)}`, "home");
}
function haversine(a,b) {
  const rad=n=>n*Math.PI/180, earth=6371000;
  const dLat=rad(b.lat-a.lat),dLon=rad(b.lon-a.lon);
  const x=Math.sin(dLat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dLon/2)**2;
  return earth*2*Math.atan2(Math.sqrt(x),Math.sqrt(1-x));
}
function deriveRun(points, distanceMeters, startTime, endTime, name, source="Manual import") {
  let distance=distanceMeters||0;
  if(!distance&&points.length>1) for(let i=1;i<points.length;i++) distance+=haversine(points[i-1],points[i]);
  const durationSeconds=startTime&&endTime?Math.max(0,(endTime-startTime)/1000):0;
  if(!(distance>0)||!(durationSeconds>0)) throw new Error("The file must contain a measurable distance and duration.");
  const km=distance/1000;
  const route=points.filter(p=>Number.isFinite(p.lat)&&Number.isFinite(p.lon)).map(({lat,lon})=>({lat,lon}));
  const run={id:`run-${Date.now()}`,name:name||"Imported run",source,date:startTime?isoDate(new Date(startTime)):isoDate(new Date()),distance:km,durationSeconds,
    pace:formatPace(durationSeconds,km),heartRate:points.find(p=>p.hr)?.hr||null,type:"Run",splits:[],
    route:route.length?route:null};
  if(state.runs.some(old=>old.date===run.date&&Math.abs(old.distance-run.distance)<0.05)) throw new Error("This activity looks like a duplicate (same date and distance).");
  return run;
}
function parseGpx(text,name) {
  const xml=new DOMParser().parseFromString(text,"application/xml");
  if(xml.querySelector("parsererror")) throw new Error("The GPX file is malformed.");
  const pts=[...xml.querySelectorAll("trkpt")].map(node=>({lat:Number(node.getAttribute("lat")),lon:Number(node.getAttribute("lon")),time:Date.parse(node.querySelector("time")?.textContent||""),hr:Number(node.getElementsByTagNameNS("*","hr")[0]?.textContent)||null})).filter(p=>Number.isFinite(p.lat)&&Number.isFinite(p.lon));
  const times=pts.map(p=>p.time).filter(Number.isFinite);
  return deriveRun(pts,0,times.length?Math.min(...times):null,times.length?Math.max(...times):null,xml.querySelector("trk name")?.textContent||name);
}
function parseTcx(text,name) {
  const xml=new DOMParser().parseFromString(text,"application/xml");
  if(xml.querySelector("parsererror")) throw new Error("The TCX file is malformed.");
  const points=[...xml.getElementsByTagNameNS("*","Trackpoint")].map(node=>{
    const pos=node.getElementsByTagNameNS("*","Position")[0];
    return {lat:Number(pos?.getElementsByTagNameNS("*","LatitudeDegrees")[0]?.textContent),lon:Number(pos?.getElementsByTagNameNS("*","LongitudeDegrees")[0]?.textContent),
      time:Date.parse(node.getElementsByTagNameNS("*","Time")[0]?.textContent||""),hr:Number(node.getElementsByTagNameNS("*","Value")[0]?.textContent)||null,
      distance:Number(node.getElementsByTagNameNS("*","DistanceMeters")[0]?.textContent)||0};
  });
  const times=points.map(p=>p.time).filter(Number.isFinite),distances=points.map(p=>p.distance).filter(n=>n>0);
  return deriveRun(points,distances.length?Math.max(...distances):0,times.length?Math.min(...times):null,times.length?Math.max(...times):null,name);
}
function readFitValue(view,offset,size,baseType,littleEndian) {
  if(baseType===0||baseType===2||baseType===10) return size===1?view.getUint8(offset):view.getUint16(offset,littleEndian);
  if(baseType===1) return size===1?view.getInt8(offset):view.getInt16(offset,littleEndian);
  if(baseType===3) return size===2?view.getInt16(offset,littleEndian):view.getInt32(offset,littleEndian);
  if(baseType===4||baseType===11) return size===2?view.getUint16(offset,littleEndian):view.getUint32(offset,littleEndian);
  return null;
}
function parseFit(buffer,name) {
  const view=new DataView(buffer), header=view.getUint8(0), signature=String.fromCharCode(...new Uint8Array(buffer,8,4));
  if(![12,14].includes(header)||signature!==".FIT") throw new Error("This FIT file has an invalid header.");
  const dataEnd=header+view.getUint32(4,true);
  if(dataEnd>buffer.byteLength) throw new Error("The FIT file is incomplete.");
  const definitions=new Map(),records=[];let offset=header,lastTimestamp=null;
  while(offset<dataEnd) {
    const recordHeader=view.getUint8(offset++);
    if(recordHeader&0x80) throw new Error("This compressed FIT variant is not supported in this alpha. Try GPX or TCX export.");
    const local=recordHeader&0x0f;
    if(recordHeader&0x40) {
      const little= view.getUint8(offset++)===0;
      offset+=1;
      const global=little?view.getUint16(offset,true):view.getUint16(offset,false);offset+=2;
      const count=view.getUint8(offset++),fields=[];
      for(let i=0;i<count;i++){fields.push({number:view.getUint8(offset),size:view.getUint8(offset+1),base:view.getUint8(offset+2)&0x1f});offset+=3;}
      let developers=[];
      if(recordHeader&0x20){const n=view.getUint8(offset++);for(let i=0;i<n;i++){developers.push(view.getUint8(offset+1));offset+=3;}}
      definitions.set(local,{little,global,fields,developers});
      continue;
    }
    const definition=definitions.get(local);
    if(!definition) throw new Error("The FIT data record is missing its definition.");
    const values={};
    for(const field of definition.fields){const value=readFitValue(view,offset,field.size,field.base,definition.little);if(value!==null)values[field.number]=value;offset+=field.size;}
    for(const size of definition.developers) offset+=size;
    if(definition.global===20) {
      const timestamp=values[253];
      if(timestamp&&timestamp!==0xffffffff)lastTimestamp=new Date(Date.UTC(1989,11,31)+timestamp*1000);
      const lat=values[0],lon=values[1];
      records.push({lat:lat==null?null:lat*180/Math.pow(2,31),lon:lon==null?null:lon*180/Math.pow(2,31),
        time:lastTimestamp?.getTime(),distance:values[5]&&values[5]!==0xffffffff?values[5]/100:0,hr:values[3]||null});
    }
  }
  const points=records.filter(r=>r.lat!=null&&r.lon!=null);
  const times=records.map(r=>r.time).filter(Boolean),distances=records.map(r=>r.distance).filter(Boolean);
  return deriveRun(points,distances.length?Math.max(...distances):0,times.length?Math.min(...times):null,times.length?Math.max(...times):null,name);
}
async function importFile(file) {
  state.importStatus="loading";state.importMessage=file.name;state.importError="";render();
  try {
    let run;
    const extension=file.name.split(".").pop().toLowerCase();
    if(extension==="gpx") run=parseGpx(await file.text(),file.name.replace(/\.[^.]+$/,""));
    else if(extension==="tcx") run=parseTcx(await file.text(),file.name.replace(/\.[^.]+$/,""));
    else if(extension==="fit") run=parseFit(await file.arrayBuffer(),file.name.replace(/\.[^.]+$/,""));
    else throw new Error("Choose a FIT, GPX, or TCX activity file.");
    state.runs.unshift(run);state.importStatus="success";state.importMessage=`${run.name} · ${fmtKm(run.distance)} km · ${run.pace} /km`;
    persist();render();
  } catch(error) {
    state.importStatus="error";state.importError=error.message||"The file could not be read.";render();
  }
}

function runScreen(index=0) {
  const run=state.runs[index]; if(!run) return wrap(`${header("Run detail",null,"",true)}<p>Run not found.</p>`);
  const session=run.sessionId?findSession(run.sessionId):null;
  return wrap(`${header("Run detail",null,"",true)}<h1>${esc(run.name)}</h1><p class="muted">${dateLabel(run.date)} · ${esc(run.source)}</p>
    <div class="card map-placeholder"><div class="route-line"></div><span>${run.route?"Imported route":"Route unavailable in activity"}</span></div>
    ${section("Overview")}<div class="metric-grid">${metric("DURATION",`${Math.round(run.durationSeconds/60)} min`)}${metric("HEART RATE",run.heartRate?`${run.heartRate} bpm`:"Not available")}${metric("AVG PACE",`${run.pace} /km`)}${metric("DISTANCE",`${fmtKm(run.distance)} km`)}</div>
    <div class="card" style="margin-top:12px"><span class="pill">RUN SUMMARY</span><h2 style="margin-top:9px">Activity recorded</h2><p>You covered ${fmtKm(run.distance)} km in ${Math.round(run.durationSeconds/60)} minutes.</p><small class="muted">Stride does not automatically analyze imported activities.</small></div>
    ${session?`<div class="card soft"><b>Planned session completed</b><p class="muted" style="margin:5px 0 0">This run contributes to your weekly plan streak.</p></div>`:""}
    <div class="card"><p class="muted" style="margin:0">Pace charts and split details are not included in this alpha.</p></div>
    <div class="button-row">${button("Share","share-run","button small",`data-index="${index}"`)}${button("Chat to Assistant","nav","button small",`data-screen="assistant"`)}</div>`, "home");
}

function assistantScreen() {
  const messages=state.ghost?state.ghostMessages:currentConversation()?.messages||[];
  const prompts=[["Give me general 10K training advice","General guidance"],["How should I recover?","Share how you feel"],["Review my training","Share recent runs in chat"],["Help me plan this week","Tell me your schedule"]];
  return wrap(`<div class="topline"><button class="icon-button" data-action="nav" data-screen="history">☰</button><span class="brand">Stride Assistant</span><div class="top-actions"><button class="icon-button" data-action="new-chat">＋</button><button class="icon-button" data-action="nav" data-screen="profile">S</button></div></div>
    ${state.ghost?`<div class="card soft row"><b>Ghost Mode · anonymous</b>${button("Discard chat","discard-ghost","button outline small")}</div>`:""}
    <div class="assistant-hello"><span class="robot">✧</span><h1>How can I help you move today?</h1><p class="subhead">${state.ghost?"This conversation is not saved by Stride, but its messages are sent to OpenAI to generate replies.":"Ask about training or recovery. Your activity and recovery records are not automatically attached to chats."}</p></div>
    ${!state.aiConsentAt?`<div class="card soft"><b>Before you use Stride Assistant</b><p class="tiny">Your messages and the recent messages in this chat will be sent to OpenAI to generate a response. Stride stores regular conversations in your account; Ghost Mode does not save the chat. OpenAI’s processing is subject to its own terms and retention settings. Do not send sensitive medical or account information.</p>${button("I understand and want to continue","accept-ai-consent","button primary")}</div>`:
      messages.length?`<div class="messages">${messages.slice(-8).map(m=>`<div class="bubble ${m.role==="user"?"user":""}">${esc(m.text)}</div>`).join("")}${state.pendingAI?`<div class="bubble" role="status">Stride Assistant is thinking…</div>`:""}</div>`:`<div class="quick-grid">${prompts.map(([title,sub])=>`<button class="quick-tile" data-action="prompt" data-value="${title}"><span>✧</span><strong>${title}</strong><small class="muted">${sub}</small></button>`).join("")}</div>`}
    <div class="composer"><input id="chat-input" placeholder="${state.aiConsentAt?"Message Stride Assistant":"Accept the data-use notice to chat"}" aria-label="Message Stride Assistant" ${!state.aiConsentAt||state.pendingAI?"disabled":""}><button data-action="send-message" aria-label="Send message" ${!state.aiConsentAt||state.pendingAI?"disabled":""}>↑</button></div>
    <p class="tiny muted" style="text-align:center;margin:8px 0">Stride Assistant provides general information, not medical advice or a diagnosis.</p>
    ${state.ghost?"":`<button class="text-button" data-action="nav" data-screen="history">Chat history</button>`}`, "assistant");
}
function currentConversation() {
  return state.conversations.find(chat=>chat.id===state.activeConversationId)||null;
}
function saveConversation() {
  if(state.ghost) return;
  let chat=currentConversation();
  if(!chat){chat={id:`chat-${Date.now()}`,title:state.activeTitle||"New conversation",messages:[],pinned:false,updatedAt:Date.now()};state.conversations.unshift(chat);state.activeConversationId=chat.id;}
  chat.messages=state.messages||chat.messages;
  chat.updatedAt=Date.now();
}
async function sendMessage(text) {
  const prompt=text.trim();
  if(!prompt||state.pendingAI) return;
  if(!state.aiConsentAt){toast("Review and accept the assistant data-use notice first.");return;}
  let messages;
  if(state.ghost){
    state.ghostMessages.push({role:"user",text:prompt});
    messages=state.ghostMessages;
  } else {
    let chat=currentConversation();
    if(!chat){chat={id:`chat-${Date.now()}`,title:prompt.slice(0,38),messages:[],pinned:false,updatedAt:Date.now()};state.conversations.unshift(chat);state.activeConversationId=chat.id;}
    if(chat.messages.length===0) chat.title=prompt.slice(0,38);
    chat.messages.push({role:"user",text:prompt});
    chat.updatedAt=Date.now();
    messages=chat.messages;
    persist();
  }
  state.pendingAI=true;
  render();
  try {
    const result=await invokeAssistant(messages.slice(-8).map(message=>({role:message.role,content:message.text})));
    if(typeof result?.reply!=="string"||!result.reply.trim()) throw new Error("The assistant returned an empty response.");
    messages.push({role:"assistant",text:result.reply});
  } catch(error) {
    messages.push({role:"assistant",text:`I couldn't reach the coaching service: ${error.message}`});
  } finally {
    state.pendingAI=false;
    if(!state.ghost){saveConversation();persist();}
    render();
  }
}
function historyScreen() {
  const pinned=state.conversations.filter(c=>c.pinned),recent=state.conversations.filter(c=>!c.pinned).sort((a,b)=>b.updatedAt-a.updatedAt);
  const renderChat=chat=>`<div class="history-row" style="margin-bottom:8px"><button class="text-button grow" style="text-align:left" data-action="open-chat" data-id="${chat.id}">${esc(chat.title)}</button><button class="button light small" data-action="toggle-pin" data-id="${chat.id}">${chat.pinned?"Unpin":"Pin"}</button><button class="button outline small" data-action="delete-chat" data-id="${chat.id}">×</button></div>`;
  return wrap(`${header("Chat History",null,"",true)}<h1>Chat History</h1>${section("Pinned")}${pinned.map(renderChat).join("")||`<p class="muted">No pinned chats.</p>`}
    ${section("Recent")}${recent.map(renderChat).join("")||`<p class="muted">No saved chats.</p>`}
    <div class="card soft"><b>Ghost Mode</b><p class="tiny muted" style="margin:5px 0 10px">Stride does not save this chat. Messages are still sent to OpenAI to generate responses.</p>${button("Start Ghost Mode","start-ghost","button small")}</div>
    ${button("＋ New Chat","new-chat","button primary")}`, "assistant");
}

function profileScreen() {
  const today=isoDate(new Date());
  const rangeStart=new Date();
  if(state.period==="Week") rangeStart.setDate(rangeStart.getDate()-((rangeStart.getDay()+6)%7));
  else if(state.period==="Month") rangeStart.setDate(1);
  else rangeStart.setMonth(0,1);
  const stats=state.runs.filter(run=>run.date>=isoDate(rangeStart)&&run.date<=today);
  const total=stats.reduce((n,r)=>n+r.distance,0);
  const days=Array.from({length:7},(_,i)=>{const d=mondayOf(new Date());d.setDate(d.getDate()+i);return isoDate(d);});
  const sessionDates=new Set(allSessions().filter(s=>s.status==="completed").map(s=>s.completedDate||s.scheduledDate));
  return wrap(`${header("Stride",null,"")}<h1>Profile</h1><div class="row-start" style="margin:14px 0 17px"><span class="avatar">${esc((state.displayName||"S").slice(0,1).toUpperCase())}</span><div><h2 style="margin:0">${esc(state.displayName)}</h2><small class="muted">${esc(state.accountEmail)}</small></div></div>
    <div class="card"><div class="tabs">${["Week","Month","Year"].map(p=>`<button class="${state.period===p?"active":""}" data-action="period" data-value="${p}">${p}</button>`).join("")}</div><div class="metric-grid" style="margin-top:12px">${metric("RUNS",stats.length)}${metric("DISTANCE",`${total.toFixed(1)} km`)}${metric("PLAN STREAK",`${planStreak().weeks} weeks`)}</div></div>
    <div class="card"><h2>This week’s activity</h2><div class="calendar">${DAYS.map(d=>`<span class="weekday">${d}</span>`).join("")}${days.map(date=>`<button class="${sessionDates.has(date)?"has-run":""} ${state.selectedDate===date?"selected":""}" data-action="calendar-day" data-value="${date}" title="${date}">${parseLocalDate(date).getDate()}</button>`).join("")}</div></div>
    <div class="card"><div class="row"><h2>My Journey</h2><small class="muted">Distance from recorded runs</small></div><p>${total.toFixed(1)} km recorded</p><div class="progress"><span style="width:${Math.min(total/10*100,100)}%"></span></div></div>
    <div class="card"><h2>Training-plan trophies</h2>${state.trophies.length?state.trophies.map(t=>`<div class="tag">🏆 ${esc(t.name)} · ${dateLabel(t.awardedAt)}</div>`).join(""):`<p class="muted">${state.weeks.length?"Complete all non-cancelled sessions in your plan to earn a trophy.":"Create a plan to start your journey."}</p>`}</div>
    ${section("Preferences")}
    <div class="card stack">${[["Account settings","account"],["Notifications","notifications-settings"],["Nutrition profile","training"],["Connected data","devices"]].map(([label,dest])=>`<button class="settings-row" style="width:100%;text-align:left;color:var(--ink)" data-action="profile-destination" data-screen="${dest}"><span class="run-icon">›</span><span class="grow"><strong>${label}</strong></span><span class="arrow">›</span></button>`).join("")}</div>
    <div class="card tiny muted">Your Stride profile data is stored in your account. Imported provider tokens are never available to the browser app.</div>`, "profile");
}

function notificationScreen() {
  const items=[["training","Daily training reminder","Reminder to complete a planned session"],["carbs","Carbohydrate reminders","Prompt to fuel around planned training"],["hydration","Hydration reminders","A reminder to hydrate"],["recovery","Recovery / move-session prompts","Suggest recovery or moving a session when you report feeling tired"]];
  const enabled=items.filter(([key])=>state.notifications[key]);
  return wrap(`${header("Notifications",null,"",true)}<h1>Notifications</h1><p class="subhead">Choose which training and fueling reminders to receive.</p>
    <div class="card"><label>Daily training reminder time<input class="text-input" type="time" value="${state.notifications.time}" data-input="notification-time"></label></div>
    ${items.map(([key,title,desc])=>`<div class="card row"><span class="grow"><b>${title}</b><small class="muted" style="display:block">${desc}</small></span><input type="checkbox" data-input="notification-${key}" ${state.notifications[key]?"checked":""} aria-label="${title}"></div>`).join("")}
    <div class="card soft"><b>Enabled reminder preview</b>${enabled.length?`<ul>${enabled.map(([,title,desc])=>`<li><strong>${title}:</strong> ${desc}</li>`).join("")}</ul>`:"<p class='muted' style='margin:5px 0 0'>No reminders enabled.</p>"}</div>
    <div class="card soft"><p class="tiny">Reminder preferences are saved to your Stride account. Background delivery depends on operating-system permissions and is not included in this alpha.</p></div>
    ${button("Send test reminder","test-notification","button primary")}`, "profile", false);
}
function trainingSettingsScreen() {
  const p=state.nutritionProfile;
  return wrap(`${header("Nutrition profile",null,"",true)}<h1>Nutrition profile</h1><p class="subhead">Profile details used to estimate your energy expenditure. These details are saved to your Stride account.</p>
    <div class="card stack"><label>Age<input class="text-input" type="number" min="13" max="100" value="${p.age}" data-input="profile-age"></label><label>Weight (kg)<input class="text-input" type="number" min="30" max="250" value="${p.weightKg}" data-input="profile-weight"></label><label>Height (cm)<input class="text-input" type="number" min="100" max="230" value="${p.heightCm}" data-input="profile-height"></label><label>Daily steps<input class="text-input" type="number" min="0" max="100000" value="${p.steps}" data-input="profile-steps"></label><label>BMR estimate method<select data-input="bmr-formula"><option value="A" ${p.bmrFormula==="A"?"selected":""}>Mifflin–St Jeor (+5)</option><option value="B" ${p.bmrFormula==="B"?"selected":""}>Mifflin–St Jeor (−161)</option></select></label></div>
    <div class="card tiny muted">Nutrition and energy values are estimates for general information and are not medical advice.</div>`, "profile", false);
}
function accountScreen() {
  return wrap(`${header("Account settings",null,"",true)}<h1>Account settings</h1><div class="card"><p><b>${esc(state.accountEmail)}</b></p><p class="muted">Your account is managed by Stride’s authentication provider.</p>${button("Send password reset email","password-reset","button outline primary")}${button("Sign out","sign-out","button outline primary")}</div>
    <div class="card"><h2>Delete your account</h2><p class="tiny muted">This permanently deletes your Stride account, stored profile and training data, conversations, and imported activity. It cannot be undone.</p>${button("Delete account and data","delete-account","button danger primary")}</div>`, "profile", false);
}
function welcomeScreen() {
  const setupMessage = isBackendConfigured ? "" : `<div class="card soft" role="alert"><b>Alpha setup required</b><p class="tiny">Configure VITE_APPWRITE_ENDPOINT, VITE_APPWRITE_PROJECT_ID, and VITE_APPWRITE_FUNCTION_URL for this deployment before creating an account.</p></div>`;
  const serviceMessage = state.errorMessage ? `<div class="card soft" role="alert">${esc(state.errorMessage)}</div>` : "";
  return wrap(`<div class="welcome"><div class="brand">≋ Stride</div><h1>Run with intention</h1><p class="subhead">Your running companion.</p>
    ${setupMessage}${serviceMessage}
    ${button("Sign up with email","auth-form","button light primary",`data-mode="Sign up"`)}
    ${button("Log in","auth-form","text-button",`data-mode="Log in"`)}
    <a class="tiny muted" href="/privacypolicy.html">Privacy notice</a></div>`, "home", false);
}
function authScreen() {
  const serviceMessage = state.errorMessage ? `<div class="card soft" role="alert">${esc(state.errorMessage)}</div>` : "";
  const isRecovery=state.authMode==="Update password";
  return wrap(`${header(state.authMode,null,"",true)}<h1>${state.authMode} with email</h1><p class="subhead">Use an email address and a password of at least 8 characters.</p>${serviceMessage}
    <form id="${isRecovery?"password-update-form":"auth-form"}" class="stack">${isRecovery?"":`<label>Email address<input class="text-input" type="email" name="email" autocomplete="email" required></label>`}<label>${isRecovery?"New password":"Password"}<input class="text-input" type="password" name="password" minlength="8" autocomplete="${state.authMode==="Sign up"||isRecovery?"new-password":"current-password"}" required></label><button class="button primary" type="submit">${isRecovery?"Save password":state.authMode}</button></form>
    ${state.authMode==="Log in"?button("Forgot password?","password-reset","text-button"):""}
    <div class="card tiny muted">Stride uses Appwrite account authentication. New accounts receive an email verification link.</div>`, "home", false);
}

function render() {
  if (!state.appReady) {
    app.innerHTML = `<main class="screen-scroll"><div class="welcome"><div class="brand">≋ Stride</div><h1>Loading your account</h1></div></main>`;
    renderModal();
    return;
  }
  if (!state.authenticated && !["welcome","auth"].includes(state.screen)) state.screen="welcome";
  const screens={home:homeScreen,devices:devicesScreen,plan:planScreen,session:sessionScreen,weekly:weeklyScreen,
    adapt1:adaptOne,adapt2:adaptTwo,adapt3:adaptThree,recovery:recoveryScreen,nutrition:nutritionScreen,
    addFood:addFoodScreen,fuel:fuelScreen,import:importScreen,run:()=>runScreen(state.runIndex||0),
    assistant:assistantScreen,history:historyScreen,profile:profileScreen,notifications:notificationScreen,
    training:trainingSettingsScreen,account:accountScreen,welcome:welcomeScreen,auth:authScreen,planSetup:planSetupScreen};
  app.innerHTML=`${state.errorMessage&&state.authenticated?`<div class="toast" role="alert">${esc(state.errorMessage)}</div>`:""}${(screens[state.screen]||homeScreen)()}`;
  renderModal();
  if(state.toast){const node=document.createElement("div");node.className="toast";node.setAttribute("role","status");node.textContent=state.toast;app.appendChild(node);}
}

let activeSessionUserId=null;
let sessionInitialized=false;
async function applySession(session) {
  const user=session||null;
  const userId=user?.$id||null;
  if(sessionInitialized&&activeSessionUserId===userId&&state.appReady) return;
  sessionInitialized=true;
  activeSessionUserId=userId;
  state=makeDefaultState();
  state.appReady=true;
  if(!user) {
    state.screen="welcome";
    render();
    return;
  }
  state.authenticated=true;
  state.accountEmail=user.email||"";
  state.displayName=user.name||user.email?.split("@")[0]||"runner";
  try {
    const saved=await getAppState();
    if(saved?.schema===4) state={...makeDefaultState(),...saved,authenticated:true,appReady:true,accountEmail:user.email||"",displayName:user.name||user.email?.split("@")[0]||"runner",screen:"home",ghost:false,ghostMessages:[],pendingAI:false};
    else await saveAppState(persistedState(),user.$id);
    if(Capacitor.isNativePlatform()&&localStorage.getItem(healthConnectionKey(user.$id))==="true") {
      state.healthEnabled=await hasHealthPermissions();
      if(!state.healthEnabled) {
        localStorage.removeItem(healthConnectionKey(user.$id));
        state.errorMessage="Health data permission is not enabled on this device. Reconnect from Connected data to review access.";
      }
    }
  } catch(error) {
    state.errorMessage=`Could not load your account data: ${error.message}`;
  }
  render();
  try {
    const connection=await getStravaStatus();
    state.providerStatus.strava=connection?.connection||null;
  } catch(error) {
    state.errorMessage=`Could not check Strava connection: ${error.message}`;
  }
  const params=new URLSearchParams(window.location.search);
  const stravaResult=params.get("strava");
  const stravaError=params.get("strava_error");
  if(stravaResult||stravaError) {
    window.history.replaceState({},document.title,window.location.pathname);
    if(stravaResult==="connected") state.toast="Strava connected. Choose Sync activities to import your runs.";
    if(stravaError) state.errorMessage=`Strava connection failed: ${stravaError}`;
  }
  render();
}

async function initializeAuth() {
  if(!isBackendConfigured) {
    state.appReady=true;
    state.errorMessage="Appwrite is not configured for this deployment.";
    render();
    return;
  }
  try {
    const callbackResult=await handleAuthCallback(new URLSearchParams(window.location.search));
    if(!pendingRecovery) await applySession(await getCurrentUser());
    if(callbackResult==="verified") {
      state.toast="Your email has been verified. You can now sign in.";
      render();
    }
  } catch(error) {
    state.appReady=true;
    state.errorMessage=`Could not initialize authentication: ${error.message}`;
    render();
  }
}

async function submitAuthForm(form) {
  const values=new FormData(form);
  const email=String(values.get("email")||"").trim();
  const password=String(values.get("password")||"");
  state.errorMessage="";
  if(state.authMode==="Update password") {
    if(pendingRecovery) {
      await updateRecoveredPassword(pendingRecovery.userId,pendingRecovery.secret,password);
      pendingRecovery=null;
      state=makeDefaultState();
      state.appReady=true;
      state.screen="welcome";
      state.toast="Your password has been updated. You can now sign in.";
    } else {
      await updatePassword(password);
      state.authMode="Log in";
      state.screen="home";
      toast("Your password has been updated.");
    }
    render();
    return;
  }
  if(state.authMode==="Sign up") {
    const user=await signUp(email,password,email.split("@")[0]);
    await signIn(email,password);
    try {
      await sendVerification(authRedirectUrl("verification"));
    } catch(error) {
      try {
        await signOut();
      } catch(signOutError) {
        throw new Error(`Your account was created, but its verification email could not be sent (${error.message}), and its session could not be cleared (${signOutError.message}).`);
      }
      throw new Error(`Your account was created, but its verification email could not be sent. Sign in again to continue or contact support. ${error.message}`);
    }
    await signOut();
    activeSessionUserId=null;
    sessionInitialized=false;
    state=makeDefaultState();
    state.appReady=true;
    state.screen="welcome";
    state.toast=`Check ${user.email} for a verification link before signing in.`;
    render();
    return;
  }
  await signIn(email,password);
  const user=await getCurrentUser();
  if(!user) throw new Error("Appwrite did not create an account session. Please try signing in again.");
  if(!user.emailVerification) {
    try {
      await sendVerification(authRedirectUrl("verification"));
    } finally {
      await signOut();
    }
    throw new Error("Verify your email before signing in. A new verification link has been sent.");
  }
  await applySession(user);
}
function authRedirectUrl(flow) {
  const nativeBase=import.meta.env.VITE_AUTH_NATIVE_REDIRECT_URL;
  const base=Capacitor.isNativePlatform()?nativeBase:`${window.location.origin}${window.location.pathname}`;
  if(Capacitor.isNativePlatform()&&!base) throw new Error("VITE_AUTH_NATIVE_REDIRECT_URL is required for native account emails.");
  const redirect=new URL(base);
  redirect.searchParams.set("flow",flow);
  return redirect.toString();
}
async function handleAuthCallback(params) {
  const flow=params.get("flow");
  const userId=params.get("userId");
  const secret=params.get("secret");
  if(!flow||!userId||!secret) return null;
  if(flow==="recovery") {
    pendingRecovery={userId,secret};
    state.appReady=true;
    state.authMode="Update password";
    state.screen="auth";
    window.history.replaceState({},document.title,window.location.pathname);
    render();
    return "recovery";
  }
  if(flow==="verification") {
    await verifyEmail(userId,secret);
    window.history.replaceState({},document.title,window.location.pathname);
    return "verified";
  }
  return null;
}
function modal(title,body,buttons) {
  state.modal={title,body,buttons};
  renderModal();
}
function renderModal() {
  if(!state.modal){modalRoot.innerHTML="";return;}
  const {title,body,buttons}=state.modal;
  modalRoot.innerHTML=`<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><button class="modal-close" data-action="close-modal">×</button><h2 id="modal-title">${title}</h2>${body}${buttons}</section></div>`;
}
function startConnect(provider) {
  if(provider==="Health") {
    modal("Connect your health store",`<p>Stride will ask Apple Health or Android Health Connect for read-only access to workouts and sleep. Zepp activities are included only if your Zepp app has synced them to that health store. You can deny or change these permissions in system settings.</p><p class="tiny muted">Stride imports up to the last 30 days. Imported activity is saved in your Stride account.</p>`,
      `${button("Review system permissions","confirm-connect","button primary",`data-provider="Health"`)}<button class="text-button" data-action="close-modal">Cancel</button>`);
    return;
  }
  state.pendingProvider=provider;
  modal("Connect Strava",`<p>Stride will request permission to read your activity history from Strava. You can review or revoke access on Strava at any time.</p><label class="choice-row"><input id="consent-runs" type="checkbox" checked> Import my Strava activities</label>`,
    `${button("Continue to Strava","confirm-connect","button primary",`data-provider="Strava"`)}<button class="text-button" data-action="close-modal">Cancel</button>`);
}

function importActivities(incoming, source) {
  const mapped=incoming.map(activity=>({
    id: `${source.toLowerCase().replace(/\s+/g,"-")}-${activity.id}`,
    externalId: String(activity.id),
    name: activity.name || "Imported run",
    source,
    date: activity.date,
    distance: Number(activity.distance)||0,
    durationSeconds: Number(activity.durationSeconds)||0,
    pace: Number(activity.distance)>0?formatPace(Number(activity.durationSeconds)||0,Number(activity.distance)):"",
    heartRate: Number.isFinite(Number(activity.heartRate))?Number(activity.heartRate):null,
    type: "Run",
    splits: []
  })).filter(activity=>activity.distance>0&&activity.durationSeconds>0);
  const known=new Set(state.runs.map(run=>run.id));
  const fresh=mapped.filter(activity=>!known.has(activity.id));
  state.runs=[...fresh,...state.runs].sort((a,b)=>b.date.localeCompare(a.date));
  return fresh.length;
}

function applyHealthResult(result, message="Health data synced.") {
  localStorage.setItem(healthConnectionKey(activeSessionUserId),"true");
  const count=importActivities(result.workouts,"Health store");
  const previousDay=Date.now()-24*60*60*1000;
  const sleepMinutes=result.sleep
    .filter(sample=>Date.parse(sample.endDate||sample.startDate||"")>=previousDay)
    .reduce((sum,sample)=>sum+(Number(sample.value)||0),0);
  if(sleepMinutes>0) {
    state.recovery.sleepHours=Math.round(sleepMinutes/60*10)/10;
    state.recovery.updatedAt=isoDate(new Date());
  }
  state.healthEnabled=true;
  state.syncState.Health=`${count} new workout${count===1?"":"s"} imported`;
  persist();
  render();
  toast(`${message} ${count} new workout${count===1?"":"s"} imported.`);
}
function healthConnectionKey(userId) {
  return `stride-health:${Capacitor.getPlatform()}:${userId}`;
}

async function syncHealthProvider() {
  applyHealthResult(await syncHealthStore());
}

async function syncStravaProvider() {
  const result=await syncStravaActivities();
  const count=importActivities(result.activities||[],"Strava");
  state.providerStatus.strava=result.connection||state.providerStatus.strava;
  if(state.providerStatus.strava) state.providerStatus.strava.lastSyncedAt=new Date().toISOString();
  persist();
  render();
  toast(`Strava synced. ${count} new run${count===1?"":"s"} imported.`);
}

async function handleNativeAppUrl(rawUrl) {
  const callback=new URL(rawUrl);
  if(callback.protocol!=="stride:"||callback.hostname!=="auth") return;
  await authReadyPromise;
  if(callback.pathname==="/strava") {
    const result=callback.searchParams.get("strava");
    const error=callback.searchParams.get("strava_error");
    if(error) state.errorMessage=`Strava connection failed: ${error}`;
    else if(result==="connected") {
      try {
        const connection=await getStravaStatus();
        state.providerStatus.strava=connection?.connection||null;
        state.toast="Strava connected. Choose Sync activities to import your runs.";
      } catch(loadError) {
        state.errorMessage=`Strava connected, but its status could not be loaded: ${loadError.message}`;
      }
    }
    state.screen="devices";
    routeStack=[];
    render();
    return;
  }
  if(callback.pathname==="/callback") {
    try {
      const callbackResult=await handleAuthCallback(callback.searchParams);
      if(!pendingRecovery) await applySession(await getCurrentUser());
      if(callbackResult==="verified") state.toast="Your email has been verified. You can now sign in.";
    } catch(error) {
      state.errorMessage=`Could not complete the account email link: ${error.message}`;
    }
    render();
  }
}

function registerNativeLinkHandler() {
  if(!Capacitor.isNativePlatform()) return;
  App.addListener("appUrlOpen",({url})=>{void handleNativeAppUrl(url);})
    .catch(error=>{state.errorMessage=`Could not register the native sign-in return handler: ${error.message}`;render();});
  App.getLaunchUrl().then(launch=>{if(launch?.url) return handleNativeAppUrl(launch.url);})
    .catch(error=>{state.errorMessage=`Could not read the app launch URL: ${error.message}`;render();});
}

function action(actionName,el) {
  const value=el.dataset.value;
  switch(actionName) {
    case "nav": routeStack=[];state.screen=el.dataset.screen;state.modal=null;render();break;
    case "back": back();break;
    case "notifications": go("notifications");break;
    case "profile-destination":go(el.dataset.screen==="notifications-settings"?"notifications":el.dataset.screen);break;
    case "connect-provider":startConnect(el.dataset.provider);break;
    case "confirm-connect":{
      const provider=state.pendingProvider;
      if(el.dataset.provider==="Health") {
        state.modal=null;
        renderModal();
        connectHealthStore().then(result=>{
          applyHealthResult(result,"Health store connected and synced.");
        }).catch(error=>{state.errorMessage=error.message;render();toast(`Could not connect health data: ${error.message}`);});
        break;
      }
      if(provider){
        if(!document.querySelector("#consent-runs")?.checked){toast("Select activity import to continue.");break;}
        state.pendingProvider=null;state.modal=null;render();
        const nativeRedirect=import.meta.env.VITE_STRAVA_NATIVE_REDIRECT_URL;
        if(Capacitor.isNativePlatform()&&!nativeRedirect){state.errorMessage="VITE_STRAVA_NATIVE_REDIRECT_URL is required for native Strava sign-in.";render();break;}
        const redirectUrl=Capacitor.isNativePlatform()?nativeRedirect:`${window.location.origin}/`;
        beginStravaConnect(redirectUrl).then(async result=>{
          if(!result?.authorizeUrl) throw new Error("Strava did not return an authorization URL.");
          if(Capacitor.isNativePlatform()) await Browser.open({url:result.authorizeUrl});
          else window.location.assign(result.authorizeUrl);
        }).catch(error=>{state.errorMessage=error.message;render();toast(`Could not start Strava authorization: ${error.message}`);});
      }
      break;
    }
    case "manage-provider":{
      const provider=el.dataset.provider;
      if(provider==="Health") {
        modal("Health store connection",`<p>${esc(state.syncState.Health||"Connected on this device")}.</p><p>Zepp data is available only when it is present in Apple Health or Health Connect. Disconnecting removes imported health-store workouts from your Stride account.</p>`,
          `${button("Sync now","sync-provider","button light",`data-provider="Health"`)}${button("Disconnect","disconnect-provider","button outline",`data-provider="Health"`)}`);
      } else {
        modal("Strava connection",`<p>${state.providerStatus.strava?.lastSyncedAt?`Last synced ${dateLabel(state.providerStatus.strava.lastSyncedAt.slice(0,10))}.`:"Connected to Strava."} Stride imports your activities only when you request a sync.</p>`,
          `${button("Sync activities","sync-provider","button light",`data-provider="Strava"`)}${button("Disconnect","disconnect-provider","button outline",`data-provider="Strava"`)}`);
      }
      break;
    }
    case "sync-provider":{
      state.modal=null;renderModal();
      const work=el.dataset.provider==="Strava"?syncStravaProvider():syncHealthProvider();
      work.catch(error=>{state.errorMessage=error.message;render();toast(`Sync failed: ${error.message}`);});
      break;
    }
    case "disconnect-provider":{
      const provider=el.dataset.provider;
      modal(`Disconnect ${esc(provider)}?`,provider==="Strava"
        ?`<p>This revokes Stride’s Strava authorization and removes its stored activity copy. This does not delete activities in Strava.</p>`
        :`<p>This removes imported health-store workouts from your Stride account and stops syncing them. It does not change Apple Health or Health Connect permissions.</p>`,
        button("Confirm disconnect","confirm-disconnect","button danger",`data-provider="${provider}"`));break;
    }
    case "confirm-disconnect":{
      const provider=el.dataset.provider;
      state.modal=null;renderModal();
      const finish=()=>{
        state.runs=state.runs.filter(run=>run.source!==(provider==="Strava"?"Strava":"Health store"));
        if(provider==="Strava") state.providerStatus.strava=null;
        else {state.healthEnabled=false;localStorage.removeItem(healthConnectionKey(activeSessionUserId));state.recovery.sleepHours=0;delete state.syncState.Health;}
        persist();render();toast(`${provider==="Strava"?"Strava":"Health store"} disconnected.`);
      };
      if(provider==="Strava") disconnectStrava().then(result=>{
        finish();
        if(result.revocationWarning){state.errorMessage=result.revocationWarning;render();toast(result.revocationWarning);}
      }).catch(error=>{state.errorMessage=error.message;render();toast(`Could not disconnect Strava: ${error.message}`);});
      else finish();
      break;
    }
    case "open-session":state.selectedSessionId=el.dataset.id;go("session");break;
    case "mission-session":if(el.dataset.id){state.selectedSessionId=el.dataset.id;go("session");}else toast("This mission is not in this plan week.");break;
    case "locked-mission":toast("Complete the earlier mission to unlock this activity.");break;
    case "week-change":state.activeWeek=Math.max(1,Math.min(state.weeks.length,state.activeWeek+Number(el.dataset.delta)));persist();render();break;
    case "complete-session":completeSession(el.dataset.id||state.selectedSessionId);break;
    case "restore-session":{
      const session=findSession(el.dataset.id||state.selectedSessionId);
      if(session?.status==="cancelled"){session.status="planned";persist();state.modal=null;render();toast("Session restored. Move it if your schedule has changed.");}
      break;
    }
    case "move-session":{
      const session=findSession(el.dataset.id||state.selectedSessionId);if(!session)break;
      const options=DAYS.map(day=>`<option value="${weekDate(session.weekNumber,day)}" ${session.scheduledDate===weekDate(session.weekNumber,day)?"selected":""}>${day}</option>`).join("");
      modal("Move session",`<p>Moving a session does not break your streak. It remains in its assigned training week.</p><label>New day<select id="move-date">${options}</select></label>`,button("Confirm move","confirm-move","button primary",`data-id="${session.id}"`));break;
    }
    case "confirm-move":{
      const session=findSession(el.dataset.id);const date=document.querySelector("#move-date")?.value;
      if(session&&date){session.scheduledDate=date;persist();state.modal=null;render();toast("Session rescheduled; streak unchanged.");}break;
    }
    case "cancel-session":{
      const session=findSession(el.dataset.id||state.selectedSessionId);if(!session)break;
      modal("Cancel this session?",`<p>Cancelled sessions are neutral for your plan streak and excluded from the week’s completion count.</p>`,button("Confirm cancellation","confirm-cancel","button primary",`data-id="${session.id}"`));break;
    }
    case "confirm-cancel":{
      const session=findSession(el.dataset.id);if(session){session.status="cancelled";persist();state.modal=null;render();toast("Session cancelled. It will not count against your streak.");}break;
    }
    case "start-adapt":state.selectedReasons=[];go("adapt1");break;
    case "toggle-reason":state.selectedReasons=state.selectedReasons.includes(value)?state.selectedReasons.filter(x=>x!==value):[...state.selectedReasons,value];persist();render();break;
    case "adapt-next":if(state.screen==="adapt1"&&!state.selectedReasons.length){toast("Select at least one reason to continue.");break;}go(state.screen==="adapt1"?"adapt2":"adapt3");break;
    case "toggle-day":state.availableDays=state.availableDays.includes(value)?state.availableDays.filter(x=>x!==value):[...state.availableDays,value];persist();render();break;
    case "set-plan-feeling":state.planFeeling=value;persist();render();break;
    case "confirm-adapt":modal("Apply this updated week?",`<p>Your visible plan sessions will be updated. This action does not change streak records for cancelled or moved sessions.</p>`,button("Apply plan","apply-adapt","button primary"));break;
    case "apply-adapt":{
      const suggestions=adaptedSessions();state.weeks[state.activeWeek-1]=suggestions;persist();state.modal=null;state.screen="plan";routeStack=[];render();toast("Updated plan applied.");break;
    }
    case "keep-plan":state.modal=null;state.screen="plan";routeStack=[];render();toast("Original plan kept unchanged.");break;
    case "recovery-feeling":state.recovery.feeling=value;state.recovery.updatedAt=isoDate(new Date());persist();render();toast("Recovery check-in saved.");break;
    case "period":state.period=value;render();break;
    case "calendar-day":state.selectedDate=value;render();break;
    case "run-detail":state.runIndex=Number(el.dataset.index)||0;go("run");break;
    case "share-run":{
      const run=state.runs[Number(el.dataset.index)||0];const text=run?`${run.name}: ${fmtKm(run.distance)} km in ${Math.round(run.durationSeconds/60)} min`:"Stride run";
      if(navigator.share)navigator.share({title:"Stride run",text}).catch(error=>{if(error.name!=="AbortError")toast(`Could not share the run: ${error.message||"share failed"}`);});
      else if(navigator.clipboard)navigator.clipboard.writeText(text).then(()=>toast("Run summary copied.")).catch(error=>toast(`Could not copy the run summary: ${error.message||"clipboard unavailable"}`));
      else toast("Sharing is unavailable in this browser.");break;
    }
    case "toggle-energy-settings":state.showEnergySettings=!state.showEnergySettings;render();break;
    case "set-meal":state.selectedMeal=value;render();break;
    case "add-food":{
      const food=FOOD_CATALOG.find(f=>f.name===el.dataset.name);if(!food)break;state.pendingFood=food;
      modal(`Add ${esc(food.name)}?`,`<p>Select a portion for ${esc(state.selectedMeal)}.</p><select id="portion"><option value="1">${esc(food.portion)}</option><option value=".5">Half serving</option><option value="2">Double serving</option></select>`,button(`Add to ${esc(state.selectedMeal)}`,"confirm-food","button primary"));break;
    }
    case "confirm-food":{
      const food=state.pendingFood;if(!food)break;const mult=Number(document.querySelector("#portion")?.value||1);
      state.foodEntries.unshift({id:`food-${Date.now()}`,name:food.name,portion:mult===.5?"Half "+food.portion:mult===2?"Double "+food.portion:food.portion,meal:state.selectedMeal,date:isoDate(new Date()),...Object.fromEntries(["kcal","protein","carbs","fat","fibre"].map(k=>[k,Math.round(food[k]*mult)]))});
      state.pendingFood=null;state.modal=null;state.screen="nutrition";routeStack=[];persist();render();toast(`${food.name} added to ${state.selectedMeal}.`);break;
    }
    case "remove-food":state.foodEntries=state.foodEntries.filter(entry=>entry.id!==el.dataset.id);persist();render();toast("Food entry removed.");break;
    case "fuel-done":go("home");toast("Fuel guidance acknowledged; no intake was logged.");break;
    case "choose-file":document.querySelector("#run-file")?.click();break;
    case "prompt":state.activeConversationId=null;state.activeTitle=value;state.messages=[];state.screen="assistant";routeStack=[];render();sendMessage(value);break;
    case "new-chat":state.activeConversationId=null;state.messages=[];state.activeTitle="New conversation";state.screen="assistant";routeStack=[];render();break;
    case "send-message":sendMessage(document.querySelector("#chat-input")?.value||"");break;
    case "accept-ai-consent":state.aiConsentAt=new Date().toISOString();persist();render();break;
    case "open-chat":{
      const chat=state.conversations.find(c=>c.id===el.dataset.id);if(chat){state.activeConversationId=chat.id;state.messages=chat.messages;go("assistant");}break;
    }
    case "toggle-pin":{
      const chat=state.conversations.find(c=>c.id===el.dataset.id);if(chat){chat.pinned=!chat.pinned;persist();render();}break;
    }
    case "delete-chat":modal("Delete this conversation?","<p>This removes the conversation from your Stride account.</p>",button("Delete conversation","confirm-delete-chat","button danger",`data-id="${el.dataset.id}"`));break;
    case "confirm-delete-chat":state.conversations=state.conversations.filter(c=>c.id!==el.dataset.id);if(state.activeConversationId===el.dataset.id)state.activeConversationId=null;state.modal=null;persist();render();toast("Conversation deleted.");break;
    case "start-ghost":modal("Start Ghost Mode?",`<p>This chat will not be saved in your Stride account, but messages are sent to OpenAI to generate replies. Do not share sensitive medical or account information.</p>`,button("Start temporary chat","start-ghost-confirm","button primary"));break;
    case "start-ghost-confirm":state.ghost=true;state.ghostMessages=[];state.activeConversationId=null;state.modal=null;state.screen="assistant";routeStack=[];render();break;
    case "discard-ghost":state.ghostMessages=[];state.ghost=false;state.screen="history";routeStack=[];render();toast("Ghost chat discarded.");break;
    case "test-notification":sendTestNotification();break;
    case "profile-age":case "profile-weight":case "profile-height":case "profile-steps":case "bmr-formula":break;
    case "auth-form":state.authMode=el.dataset.mode;go("auth");break;
    case "password-reset":modal("Reset your password",`<p>Enter the email address on your Stride account. Appwrite will send a secure reset link.</p><form id="password-reset-form"><input class="text-input" type="email" name="email" value="${esc(state.accountEmail)}" autocomplete="email" required><button class="button primary" type="submit">Send reset email</button></form>`,"");break;
    case "delete-account":modal("Permanently delete your account?",`<p>This deletes your Stride account and the data stored in it. The action cannot be undone.</p>`,button("Delete account permanently","confirm-delete-account","button danger"));break;
    case "confirm-delete-account":clearTimeout(persistTimer);persistTimer=null;persistQueue.catch(()=>{}).then(()=>deleteAccount()).then(async result=>{
      const userId=activeSessionUserId;
      const warnings=[result.revocationWarning].filter(Boolean);
      try {
        await signOut();
      } catch(error) {
        warnings.push("Your account was deleted, but this device could not clear its sign-in session. Close and reopen Stride.");
      }
      try { if(userId) localStorage.removeItem(healthConnectionKey(userId)); }
      catch(error) { warnings.push(`Your account was deleted, but the local health-connection marker could not be cleared: ${error.message}`); }
      activeSessionUserId=null;sessionInitialized=false;state=makeDefaultState();state.appReady=true;state.screen="welcome";routeStack=[];
      if(warnings.length) state.errorMessage=warnings.join(" ");
      render();
      if(!warnings.length) toast("Your Stride account and its data have been deleted.");
    }).catch(error=>{state.errorMessage=`Could not delete the account: ${error.message}`;render();});break;
    case "sign-out":flushPersist().then(()=>signOut()).then(()=>{activeSessionUserId=null;sessionInitialized=false;state=makeDefaultState();state.appReady=true;state.screen="welcome";routeStack=[];render();}).catch(error=>{state.errorMessage=`Could not sign out: ${error.message}`;render();});break;
    case "close-modal":state.modal=null;renderModal();break;
  }
}
async function sendTestNotification() {
  const keys=["training","carbs","hydration","recovery"];
  const enabled=keys.filter(key=>state.notifications[key]);
  if(!enabled.length){toast("Enable a reminder before sending a test.");return;}
  const copy={
    training:"Check today’s planned training session.",
    carbs:"Review carbohydrate fueling around your training.",
    hydration:"Take a moment to hydrate.",
    recovery:"You reported feeling tired. Consider recovery or moving a session."
  };
  const message=enabled.map(key=>copy[key]).join(" ");
  if(!("Notification" in window)){toast("Test notifications are not supported on this device.");return;}
  try {
    const permission=await Notification.requestPermission();
    if(permission!=="granted"){toast("Browser notification permission was not granted.");return;}
    new Notification("Stride reminder",{body:message});
    state.notificationLog.unshift({message,date:new Date().toISOString()});
    persist();
  } catch(error) { toast(`Could not send the test notification: ${error.message||"permission request failed"}`); }
}

app.addEventListener("click",event=>{
  const target=event.target.closest("[data-action]");if(!target)return;
  event.preventDefault();action(target.dataset.action,target);
});
modalRoot.addEventListener("click",event=>{
  const target=event.target.closest(".modal [data-action]");
  if(target){event.preventDefault();action(target.dataset.action,target);return;}
  if(event.target.classList.contains("modal-backdrop")){state.modal=null;renderModal();}
});
app.addEventListener("input",event=>{
  const input=event.target;
  if(input.dataset.input==="hours"){state.availableHours=Number(input.value);const label=input.parentElement.querySelector("p strong");if(label)label.textContent=`${state.availableHours} hours per week`;persist();}
  else if(input.dataset.input==="sleep"){state.recovery.sleepHours=Number(input.value);state.recovery.updatedAt=isoDate(new Date());document.querySelector("#sleep-output").textContent=`${state.recovery.sleepHours} hours`;document.querySelector(".hero-card strong").textContent=recoveryScore();persist();}
  else if(input.dataset.input==="energy"){state.recovery.energy=Number(input.value);state.recovery.updatedAt=isoDate(new Date());document.querySelector("#energy-output").textContent=`${state.recovery.energy}/5`;document.querySelector(".hero-card strong").textContent=recoveryScore();persist();}
  else if(input.dataset.input==="food-search"){state.foodSearch=input.value;const cursor=input.selectionStart;render();const next=document.querySelector(".search-input");next?.focus();next?.setSelectionRange(cursor,cursor);}
});
app.addEventListener("change",event=>{
  const input=event.target;
  if(input.id==="run-file"){const file=input.files?.[0];if(file)importFile(file);return;}
  if(input.dataset.input==="notification-time"){state.notifications.time=input.value;persist();return;}
  if(input.dataset.input?.startsWith("notification-")){const key=input.dataset.input.replace("notification-","");state.notifications[key]=input.checked;persist();render();return;}
  const field=input.dataset.input;
  if(["profile-age","profile-weight","profile-height","profile-steps"].includes(field)&&!input.checkValidity()){toast("Enter a value within the allowed range.");return;}
  if(field==="profile-age")state.nutritionProfile.age=Number(input.value);
  if(field==="profile-weight")state.nutritionProfile.weightKg=Number(input.value);
  if(field==="profile-height")state.nutritionProfile.heightCm=Number(input.value);
  if(field==="profile-steps")state.nutritionProfile.steps=Number(input.value);
  if(field==="bmr-formula")state.nutritionProfile.bmrFormula=input.value;
  if(["profile-age","profile-weight","profile-height","profile-steps","bmr-formula"].includes(field)){persist();render();}
});
document.addEventListener("submit",async event=>{
  const form=event.target;
  if(!(form instanceof HTMLFormElement)) return;
  if(form.id==="auth-form") {
    event.preventDefault();
    state.errorMessage="";
    try { await submitAuthForm(form); }
    catch(error) { state.errorMessage=error.message;render(); }
    return;
  }
  if(form.id==="password-update-form") {
    event.preventDefault();
    state.authMode="Update password";
    state.errorMessage="";
    try { await submitAuthForm(form); }
    catch(error) { state.errorMessage=error.message;render(); }
    return;
  }
  if(form.id==="plan-form") {
    event.preventDefault();
    state.errorMessage="";
    try {
      const values=new FormData(form);
      const goal=String(values.get("goal"));
      const weeks=Number(values.get("weeks"));
      const currentWeeklyKm=Number(values.get("currentWeeklyKm"));
      const runDays=values.getAll("runDays").map(String);
      state.weeks=buildTrainingPlan({goal,weeks,currentWeeklyKm,runDays});
      state.planSettings={goal,weeks,currentWeeklyKm,runDays};
      state.planTitle=`${goal} ${weeks}-week training plan`;
      state.activeWeek=1;
      state.planCompleted=false;
      state.trophies=[];
      state.screen="plan";
      routeStack=[];
      persist();
      render();
      toast("Your training plan is ready.");
    } catch(error) {
      state.errorMessage=error.message;
      render();
    }
    return;
  }
  if(form.id==="password-reset-form") {
    event.preventDefault();
    try {
      const email=String(new FormData(form).get("email")||"").trim();
      await sendPasswordRecovery(email,authRedirectUrl("recovery"));
      state.modal=null;
      render();
      toast("If that email belongs to an account, a password reset link is on its way.");
    } catch(error) {
      state.errorMessage=`Could not send the password reset email: ${error.message}`;
      render();
    }
  }
});
window.addEventListener("pagehide",()=>{
  if(state.ghost){state.ghostMessages=[];state.ghost=false;state.activeConversationId=null;state.screen="history";routeStack=[];render();}
});

render();
authReadyPromise=initializeAuth();
registerNativeLinkHandler();
