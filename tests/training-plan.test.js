import test from "node:test";
import assert from "node:assert/strict";
import { buildTrainingPlan } from "../src/training-plan.js";

test("builds a complete plan with available run days and recovery spacing", () => {
  const plan = buildTrainingPlan({
    goal: "10K",
    weeks: 4,
    currentWeeklyKm: 16,
    runDays: ["Tue", "Thu", "Sun"],
    startDate: new Date(2026, 0, 1)
  });

  assert.equal(plan.length, 4);
  assert.ok(plan.every((week, index) => week.length === 4 && week.every((session) => session.weekNumber === index + 1)));
  assert.ok(plan[0].some((session) => session.templateId === "strength"));
  const runDays = plan[0].filter((session) => session.type === "Run").map((session) => new Date(`${session.scheduledDate}T00:00:00`).getDay());
  assert.deepEqual(runDays.sort(), [0, 2, 4]);
});

test("rejects unsupported goals, lengths, distances, and unsafe day counts", () => {
  const base = { goal: "10K", weeks: 8, currentWeeklyKm: 10, runDays: ["Tue", "Thu", "Sun"] };
  assert.throws(() => buildTrainingPlan({ ...base, goal: "Marathon" }), /supported race goal/);
  assert.throws(() => buildTrainingPlan({ ...base, weeks: 5 }), /plan length/);
  assert.throws(() => buildTrainingPlan({ ...base, currentWeeklyKm: 200 }), /weekly running distance/);
  assert.throws(() => buildTrainingPlan({ ...base, runDays: ["Mon", "Tue"] }), /3 to 5 days/);
  assert.throws(() => buildTrainingPlan({ ...base, runDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] }), /3 to 5 days/);
});
