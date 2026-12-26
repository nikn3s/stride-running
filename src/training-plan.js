const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function isoDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function buildTrainingPlan({ goal, weeks, currentWeeklyKm, runDays, startDate = new Date() }) {
  if (!["5K", "10K", "Half marathon"].includes(goal)) throw new Error("Choose a supported race goal.");
  if (![4, 6, 8, 12].includes(Number(weeks))) throw new Error("Choose a plan length of 4, 6, 8, or 12 weeks.");
  if (!Number.isFinite(Number(currentWeeklyKm)) || Number(currentWeeklyKm) < 0 || Number(currentWeeklyKm) > 160) {
    throw new Error("Enter a current weekly running distance from 0 to 160 km.");
  }
  const selectedDays = [...new Set(runDays)].filter((day) => DAYS.includes(day));
  if (selectedDays.length < 3 || selectedDays.length > 5) throw new Error("Choose 3 to 5 days for running, leaving recovery days between sessions.");

  const nextMonday = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
  nextMonday.setDate(nextMonday.getDate() + ((8 - nextMonday.getDay()) % 7 || 7));
  const goalDistance = goal === "5K" ? 5 : goal === "10K" ? 10 : 21.1;
  const baseDistance = Number(currentWeeklyKm) || Math.max(3, Math.min(8, goalDistance * 0.3));
  const planWeeks = [];

  for (let weekIndex = 0; weekIndex < Number(weeks); weekIndex += 1) {
    const weekStart = new Date(nextMonday);
    weekStart.setDate(weekStart.getDate() + weekIndex * 7);
    const progress = weekIndex === Number(weeks) - 1 ? 0.8 : 1 + Math.min(weekIndex, 4) * 0.06;
    const weeklyDistance = Math.max(3, Math.min(baseDistance * progress, Math.max(baseDistance, goalDistance * 1.8)));
    const runDistances = [weeklyDistance * 0.28, weeklyDistance * 0.32, weeklyDistance * 0.4];
    const templates = [
      { templateId: "easy", type: "Run", name: "Easy run", distance: runDistances[0] },
      { templateId: "tempo", type: "Run", name: "Steady run", distance: runDistances[1] },
      { templateId: "long", type: "Run", name: "Long easy run", distance: runDistances[2] }
    ];
    const sessions = templates.map((template, index) => {
      const dayIndex = DAYS.indexOf(selectedDays[index % selectedDays.length]);
      const date = new Date(weekStart);
      date.setDate(date.getDate() + dayIndex);
      const distance = Math.round(template.distance * 10) / 10;
      const duration = Math.max(15, Math.round(distance * (goal === "Half marathon" ? 6.5 : 6)));
      return {
        ...template,
        id: `${weekIndex + 1}-${template.templateId}`,
        weekNumber: weekIndex + 1,
        scheduledDate: isoDate(date),
        originalDate: isoDate(date),
        km: distance,
        duration,
        status: "planned",
        mission: template.name
      };
    });
    const strengthDay = DAYS.find((day) => !selectedDays.includes(day)) || selectedDays[0];
    const strengthDate = new Date(weekStart);
    strengthDate.setDate(strengthDate.getDate() + DAYS.indexOf(strengthDay));
    sessions.push({
      templateId: "strength",
      type: "Strength",
      name: "Strength and mobility",
      mission: "Strength",
      id: `${weekIndex + 1}-strength`,
      weekNumber: weekIndex + 1,
      scheduledDate: isoDate(strengthDate),
      originalDate: isoDate(strengthDate),
      km: 0,
      duration: 30,
      status: "planned"
    });
    sessions.sort((left, right) => left.scheduledDate.localeCompare(right.scheduledDate));
    planWeeks.push(sessions);
  }

  return planWeeks;
}
