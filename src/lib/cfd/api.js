// The part CFD endpoints: raw CAD uploads, JSON plans and jobs, and binary geometry and field data, through the
// page's one way to the server (lib/api.js).
import { api } from '../api.js';

const ROOT = '/api/cfd';
const partUrl = (id) => `/parts/${encodeURIComponent(id)}`;
const jobUrl = (id) => `/part-jobs/${encodeURIComponent(id)}`;

async function request(path, options, failure) {
  const res = await api(ROOT + path, options);
  if (res.ok) return res;
  const data = await res.json().catch(() => null);
  const detail = res.status < 500 && typeof data?.error === 'string' && data.error.split(/\r?\n|\.(?= [A-Z])/, 1)[0];
  throw Object.assign(new Error(detail || failure), { status: res.status });
}

async function json(path, options, failure) {
  return (await request(path, options, failure)).json();
}

const post = (setup, calculation) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ setup, calculation }) });

export const uploadPart = (file) => json(`/parts?name=${encodeURIComponent(file.name)}`,
  { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file }, 'CAD upload failed.');
export const samplePart = () => json('/parts/sample', { method: 'POST' }, 'Sample part unavailable.');
export const getPart = (id) => json(partUrl(id), undefined, 'Part unavailable.');
export const getPartMesh = async (id, signal) => (await request(`${partUrl(id)}/mesh`, { signal }, 'Part mesh unavailable.')).arrayBuffer();
export const planPart = (setup, signal) => json('/plan', { ...post(setup), signal }, 'Mesh estimate unavailable.');
export const startPartJob = (setup, calculation) => json('/part-jobs', post(setup, calculation), 'Run could not start.');
export const attachPartJob = (id, calculation) => json(`${jobUrl(id)}/calculation`,
  { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ calculation }) }, 'Run could not be saved.');
export const latestPartJob = () => json('/part-jobs/latest', { cache: 'no-store' }, 'Latest run unavailable.');
export const getPartJob = (id) => json(jobUrl(id), { cache: 'no-store' }, 'Run status unavailable.');
export const cancelPartJob = (id) => json(`${jobUrl(id)}/cancel`, { method: 'POST' }, 'Run could not be cancelled.');

export async function getPartView(id, fidelity) {
  const base = `${jobUrl(id)}/view/${encodeURIComponent(fidelity)}`, failure = 'Result files unavailable.';
  const binary = async (file) => (await request(`${base}/${file}.bin`, undefined, failure)).arrayBuffer();
  const [data, surface, volume, streamlines] = await Promise.all([
    json(`${base}/view.json`, undefined, failure), binary('surface'), binary('volume'), binary('streamlines'),
  ]);
  return { json: data, surface, volume, streamlines };
}
