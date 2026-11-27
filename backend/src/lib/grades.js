import { z } from 'zod';
import { config } from '../config.js';

const DEFAULT_BANDS = [
  { grade: 'A+', min: 75 },
  { grade: 'A', min: 70 },
  { grade: 'B', min: 60 },
  { grade: 'C', min: 50 },
  { grade: 'D', min: 40 },
  { grade: 'F', min: 0 },
];

export function gradeBands() {
  if (!config.gradeBands) return DEFAULT_BANDS;
  try {
    const parsed = JSON.parse(config.gradeBands);
    if (!Array.isArray(parsed) || parsed.length < 2) return DEFAULT_BANDS;
    const valid = parsed
      .map((b) => ({ grade: String(b.grade), min: Number(b.min) }))
      .filter((b) => b.grade && Number.isFinite(b.min));
    if (valid.length < 2 || !valid.some((b) => b.min === 0)) return DEFAULT_BANDS;
    return valid.sort((a, b) => b.min - a.min);
  } catch {
    return DEFAULT_BANDS;
  }
}

export function gradeFor(percentage) {
  if (percentage === null || percentage === undefined) return null;
  const value = Number(percentage);
  if (!Number.isFinite(value)) return null;
  return gradeBands().find((band) => value >= band.min)?.grade || 'F';
}
