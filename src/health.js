import { Capacitor } from "@capacitor/core";
import { Health } from "@capgo/capacitor-health";

const HEALTH_READ_TYPES = ["workouts", "sleep"];

function requireNativePlatform() {
  if (!Capacitor.isNativePlatform()) {
    throw new Error("Apple Health and Health Connect are available in the installed iOS or Android app, not in a web browser.");
  }
}

export async function hasHealthPermissions() {
  requireNativePlatform();
  const availability = await Health.isAvailable();
  if (!availability.available) return false;
  const permissions = await Health.checkAuthorization({ read: HEALTH_READ_TYPES, write: [] });
  return Boolean(permissions.readAuthorized?.includes("workouts"));
}

export async function connectHealthStore() {
  requireNativePlatform();
  const availability = await Health.isAvailable();
  if (!availability.available) {
    throw new Error(availability.reason || "Health data is not available on this device.");
  }
  const permissions = await Health.requestAuthorization({ read: HEALTH_READ_TYPES, write: [] });
  if (permissions.readDenied?.includes("workouts")) {
    throw new Error("Workout permission was not granted. You can enable it later in system settings.");
  }
  if (!permissions.readAuthorized?.includes("workouts")) {
    throw new Error("Workout read access is not available. Check Apple Health or Health Connect permissions and try again.");
  }
  return syncHealthStore();
}

export async function syncHealthStore() {
  requireNativePlatform();
  const availability = await Health.isAvailable();
  if (!availability.available) {
    throw new Error(availability.reason || "Health data is not available on this device.");
  }
  const permissions = await Health.checkAuthorization({ read: HEALTH_READ_TYPES, write: [] });
  if (!permissions.readAuthorized?.includes("workouts")) {
    throw new Error("Workout read access is not enabled for Stride. Reconnect your health store to review permissions.");
  }

  const endDate = new Date();
  const startDate = new Date(endDate.getTime() - 30 * 24 * 60 * 60 * 1000);
  const { workouts = [] } = await Health.queryWorkouts({
    workoutType: "running",
    startDate: startDate.toISOString(),
    endDate: endDate.toISOString(),
    limit: 100
  });
  const { samples: sleepSamples = [] } = await Health.readSamples({
    dataType: "sleep",
    startDate: startDate.toISOString(),
    endDate: endDate.toISOString(),
    limit: 200
  });

  return {
    workouts: workouts.map((workout) => ({
      id: String(workout.platformId || `${workout.startDate}-${workout.workoutType}`),
      name: workout.workoutType || "Run",
      date: workout.startDate?.slice(0, 10) || endDate.toISOString().slice(0, 10),
      distance: Number(workout.totalDistance || 0) / 1000,
      durationSeconds: Math.max(0, Math.round(Number(workout.duration) || 0)),
      heartRate: null,
      source: "Health store"
    })).filter((workout) => Number.isFinite(workout.distance) && workout.distance > 0),
    sleep: sleepSamples
  };
}
