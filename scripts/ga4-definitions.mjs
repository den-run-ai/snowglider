#!/usr/bin/env node
// ga4-definitions.mjs
//
// GA4 reports can only read an event parameter that is registered on the property
// as a custom dimension or metric. Registration is not retroactive: events sent
// before it stay unreadable. This file holds the list the game needs, compares it
// with the property, and registers what is missing when asked.
//
//   npm run analytics:definitions -- --sa /private/key.json --ga-property <numeric-id>
//   npm run analytics:definitions -- --sa /private/key.json --ga-property <numeric-id> --apply
//
// Without --apply nothing is changed. Listing needs the Google Analytics Admin API
// enabled on the key's project and Viewer access to the property. --apply needs
// Editor access. The same list can be entered by hand in GA4 → Admin → Custom
// definitions; run this again afterwards to confirm it.
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

/** Event-scoped custom dimensions. `events` names where the parameter appears. */
export const CUSTOM_DIMENSIONS = [
  { parameterName: 'is_bot', displayName: 'Automated client',
    description: 'true when the browser reports automation. Sent with every event.', events: 'all' },
  { parameterName: 'app_build', displayName: 'App build',
    description: 'Build label of the deployed client. Sent with every event.', events: 'all' },
  { parameterName: 'difficulty', displayName: 'Difficulty',
    description: 'Course of the run: bunny, blue, black or expert.', events: 'run and page markers' },
  { parameterName: 'run_attempt', displayName: 'Run attempt',
    description: 'first, second or later playable run in this browser tab.', events: 'run events' },
  { parameterName: 'run_mode', displayName: 'Run mode',
    description: 'regular, practice or daily.', events: 'run events' },
  { parameterName: 'course', displayName: 'Course',
    description: 'classic, or long for the unranked long run to the lake.', events: 'run events' },
  { parameterName: 'challenge_entry', displayName: 'Challenge entry',
    description: 'none, daily or friend, fixed when the run became playable.', events: 'run events' },
  { parameterName: 'funnel_version', displayName: 'Funnel version',
    description: 'Version of the start, result and reset boundaries.', events: 'run and page markers' },
  { parameterName: 'sim_bucket', displayName: 'Run time bucket',
    description: 'Simulated seconds at a run marker: under_5, 5_to_20 or 20_plus.', events: 'run markers' },
  { parameterName: 'reason', displayName: 'Crash reason',
    description: 'Fixed crash message or scene rebuild failure category.', events: 'game_over, scene_rebuild_failed' },
  { parameterName: 'score_eligible', displayName: 'Score eligible',
    description: 'true when a finish could count on a ranked board.', events: 'complete_run' },
  { parameterName: 'timing_compromised', displayName: 'Timing compromised',
    description: 'true when dropped simulation time crossed the ranked limit.', events: 'run events' },
  { parameterName: 'practice', displayName: 'Practice run',
    description: 'true for practice and Daily Mountain runs.', events: 'run events' },
  { parameterName: 'physics_version', displayName: 'Physics version',
    description: 'Physics season of the run.', events: 'run events' },
  { parameterName: 'level', displayName: 'Frame rate health',
    description: 'Frame rate verdict of a health sample.', events: 'session_health, physics_anomaly' },
  { parameterName: 'error_type', displayName: 'Error type',
    description: 'Allowlisted error class name.', events: 'client_error, unhandled_rejection' },
  { parameterName: 'error_code', displayName: 'Error code',
    description: 'Allowlisted error code.', events: 'client_error, unhandled_rejection' },
  { parameterName: 'error_source', displayName: 'Error source',
    description: 'Where the error was caught.', events: 'client_error, unhandled_rejection' },
  { parameterName: 'stage', displayName: 'Share stage',
    description: 'Share action or startup phase (preload or after_play).', events: 'share_result, startup_failed' },
  { parameterName: 'category', displayName: 'Report category',
    description: 'Feedback form category or diagnostic note category.', events: 'feedback_submitted, diag_note' },
];

/** Event-scoped custom metrics. */
export const CUSTOM_METRICS = [
  { parameterName: 'time', displayName: 'Run time', measurementUnit: 'SECONDS',
    description: 'Simulated seconds at the result.', events: 'game_over, complete_run, new_high_score' },
  { parameterName: 'fps', displayName: 'Frame rate', measurementUnit: 'STANDARD',
    description: 'Average frames per second in a health sample.', events: 'session_health, physics_anomaly' },
];

const KINDS = [
  { key: 'dimensions', collection: 'customDimensions', wanted: CUSTOM_DIMENSIONS },
  { key: 'metrics', collection: 'customMetrics', wanted: CUSTOM_METRICS },
];

const ADMIN_API = 'https://analyticsadmin.googleapis.com/v1beta';
const READ_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
const EDIT_SCOPE = 'https://www.googleapis.com/auth/analytics.edit';

/** Parameter names the property can already report on, from the Data API metadata
 * (`customEvent:<name>`). Needs only the access the reporter already has. */
export function registeredFromMetadata(metadata) {
  const names = (list) => (Array.isArray(list) ? list : [])
    .map(item => /^customEvent:(.+)$/.exec(String(item?.apiName ?? ''))?.[1])
    .filter(Boolean);
  return { dimensions: names(metadata?.dimensions), metrics: names(metadata?.metrics) };
}

/** Compare the wanted list with the names registered on the property. */
export function planDefinitions(registered) {
  const plan = {};
  for (const { key, wanted } of KINDS) {
    const have = new Set(registered?.[key] ?? []);
    plan[key] = {
      present: wanted.filter(d => have.has(d.parameterName)).map(d => d.parameterName),
      missing: wanted.filter(d => !have.has(d.parameterName)),
    };
  }
  return plan;
}

function explain(status, body, apply) {
  const reason = body?.error?.details?.find(d => d?.reason)?.reason;
  const project = body?.error?.details?.find(d => d?.metadata?.consumer)?.metadata?.consumer;
  if (reason === 'SERVICE_DISABLED') {
    return `The Google Analytics Admin API is not enabled on ${project || "the key's project"}. ` +
      'Enable analyticsadmin.googleapis.com there, wait a few minutes and run this again.';
  }
  if (status === 401 || status === 403) {
    return apply
      ? 'The key cannot edit this GA4 property. Grant its client_email the Editor role in GA4 → Admin → Property access management.'
      : 'The key cannot read this GA4 property. Grant its client_email the Viewer role in GA4 → Admin → Property access management.';
  }
  const message = typeof body?.error?.message === 'string' ? body.error.message.slice(0, 300) : '';
  return `GA4 Admin API request failed (HTTP ${status})${message ? `: ${message}` : ''}`;
}

/** Event-scoped names registered on the property, read through the Admin API. */
export async function listRegistered(propertyId, token, fetchImpl = fetch) {
  const registered = {};
  for (const { key, collection } of KINDS) {
    const names = [];
    let pageToken = '';
    for (let page = 0; page < 20; page++) {
      const url = `${ADMIN_API}/properties/${propertyId}/${collection}?pageSize=200` +
        (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
      const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30_000) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(explain(res.status, body, false));
      for (const item of body[collection] ?? []) {
        if (item?.scope === 'EVENT' && typeof item.parameterName === 'string') names.push(item.parameterName);
      }
      pageToken = typeof body.nextPageToken === 'string' ? body.nextPageToken : '';
      if (!pageToken) break;
      if (page === 19) throw new Error('GA4 returned more custom definitions than this tool reads.');
    }
    registered[key] = names;
  }
  return registered;
}

/** Register every missing definition. Stops at the first failure and reports
 * what was created before it, so a second run continues from there. */
export async function registerMissing(propertyId, token, plan, fetchImpl = fetch) {
  const created = [];
  for (const { key, collection } of KINDS) {
    for (const item of plan[key].missing) {
      const body = { parameterName: item.parameterName, displayName: item.displayName,
        description: item.description, scope: 'EVENT' };
      if (key === 'metrics') body.measurementUnit = item.measurementUnit;
      const res = await fetchImpl(`${ADMIN_API}/properties/${propertyId}/${collection}`, {
        method: 'POST', body: JSON.stringify(body),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        const reason = explain(res.status, await res.json().catch(() => ({})), true);
        throw Object.assign(new Error(`${item.parameterName}: ${reason}`), { created });
      }
      created.push(item.parameterName);
    }
  }
  return created;
}

function describe(plan) {
  const lines = [];
  for (const { key, wanted } of KINDS) {
    lines.push(`${key}: ${plan[key].present.length} of ${wanted.length} registered`);
    for (const item of plan[key].missing) {
      lines.push(`  missing  ${item.parameterName.padEnd(20)} ${item.displayName} — ${item.description}` +
        (item.measurementUnit ? ` [${item.measurementUnit}]` : ''));
    }
  }
  return lines.join('\n');
}

async function main() {
  const flag = (name) => {
    const i = process.argv.indexOf(name);
    return i !== -1 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
  };
  const propertyId = flag('--ga-property') || process.env.GA4_PROPERTY_ID || '';
  if (!/^\d+$/.test(propertyId)) throw new Error('Pass the numeric GA4 property ID with --ga-property.');
  const apply = process.argv.includes('--apply');
  // The reporter owns key discovery and token signing. Load it only when this
  // file runs as a command, so importing the list stays free of credentials.
  const { findServiceAccount, loadServiceAccount, getAccessToken } = await import('./analytics-report.mjs');
  const sa = loadServiceAccount(findServiceAccount());
  const plan = planDefinitions(await listRegistered(propertyId, await getAccessToken(sa, READ_SCOPE)));
  console.log(describe(plan));
  const missing = plan.dimensions.missing.length + plan.metrics.missing.length;
  if (!missing) return console.log('\nEvery definition is registered.');
  if (!apply) return console.log(`\n${missing} missing. Run again with --apply to register them. Earlier events stay unreadable.`);
  const created = await registerMissing(propertyId, await getAccessToken(sa, EDIT_SCOPE), plan);
  console.log(`\nRegistered ${created.length}: ${created.join(', ')}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    if (error?.created?.length) console.error(`Registered before the failure: ${error.created.join(', ')}`);
    console.error(`\n  ✗ ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
