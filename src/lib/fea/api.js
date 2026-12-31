// The stress analysis endpoints (server/fea): STEP uploads, jobs, and the drawing surfaces of a part and of a solved
// load case, through the page's one way to the server (lib/api.js). Every call the Stress page makes is here.
import { api } from '../api.js';
import { readSurface } from './surface.js';

const ROOT = '/api/fea';
const partUrl = (id) => `/parts/${encodeURIComponent(id)}`;
const jobUrl = (id) => `/jobs/${encodeURIComponent(id)}`;

async function request(path, options, failure) {
  const res = await api(ROOT + path, options);
  if (res.ok) return res;
  const data = await res.json().catch(() => null);
  const detail = res.status < 500 && typeof data?.error === 'string' && data.error;
  throw Object.assign(new Error(detail || failure), { status: res.status });
}
const json = async (path, options, failure) => (await request(path, options, failure)).json();
const surface = async (path, failure) => readSurface(await (await request(path, undefined, failure)).arrayBuffer());
const post = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const upload = (name, body) => json(`/parts?name=${encodeURIComponent(name)}`,
  { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body }, 'STEP upload failed.');
export const uploadPart = (file) => upload(file.name, file);
// The sample is an ordinary STEP file kept with the app, uploaded as any other.
export async function samplePart() {
  const res = await fetch(new URL('../../assets/bracket.step', import.meta.url));
  if (!res.ok) throw new Error('Sample part unavailable.');
  return upload('Sample bracket.step', await res.blob());
}
export const getPart = (id) => json(partUrl(id), undefined, 'Part unavailable.');
export const getPartSurface = (id) => surface(`${partUrl(id)}/surface`, 'Part surface unavailable.');
export const startJob = (setup, calculation) => json('/jobs', post({ setup, calculation }), 'Run could not start.');
export const latestJob = () => json('/jobs/latest', { cache: 'no-store' }, 'Latest run unavailable.');
export const getJob = (id) => json(jobUrl(id), { cache: 'no-store' }, 'Run status unavailable.');
export const cancelJob = (id) => json(`${jobUrl(id)}/cancel`, { method: 'POST' }, 'Run could not be cancelled.');
export const attachJob = (id, calculation) => json(`${jobUrl(id)}/calculation`, post({ calculation }), 'Run could not be saved.');
export const getJobSurface = (id, index) => surface(`${jobUrl(id)}/surface?case=${index}`, 'Result files unavailable.');
