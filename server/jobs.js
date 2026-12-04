// Runs reviews in the background, independent of any one browser connection.
// Clients subscribe to a review's event stream; late subscribers get every event so far, then live ones.
import crypto from 'node:crypto';
import { analyzeMotion } from './analyze.js';

const jobs = new Map(); // id -> { events, listeners, controller, done }
const KEEP_FINISHED_MS = 10 * 60 * 1000;

/** provider and model: what to review with, from resolveProvider() */
export function startReview(motion, { provider, model, ownKey }) {
  const id = crypto.randomUUID();
  const job = { events: [], listeners: new Set(), controller: new AbortController(), done: false };
  jobs.set(id, job);

  const emit = (event) => {
    job.events.push(event);
    for (const listener of job.listeners) listener(event);
  };
  analyzeMotion(motion, emit, { id, provider, model, ownKey, signal: job.controller.signal })
    .catch((err) => emit({ analysisId: id, type: 'error', message: err.message }))
    .finally(() => {
      job.done = true;
      for (const listener of job.listeners) listener(null);
      job.listeners.clear();
      setTimeout(() => jobs.delete(id), KEEP_FINISHED_MS).unref();
    });
  return id;
}

/** @returns {boolean} false if the review is not running in this server process. */
export function subscribe(id, onEvent) {
  const job = jobs.get(id);
  if (!job) return false;
  for (const event of job.events) onEvent(event);
  if (job.done) {
    onEvent(null);
    return true;
  }
  job.listeners.add(onEvent);
  return () => job.listeners.delete(onEvent);
}

export function cancelReview(id) {
  const job = jobs.get(id);
  if (!job || job.done) return false;
  job.controller.abort();
  return true;
}
