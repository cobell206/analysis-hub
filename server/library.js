// The saved heat sink designs an agent reads ("saved:<name>", list_designs): the heat sink calculations in the
// user's projects (server/workspace.js). A name is unique within a project, not across them, so one that several
// projects have is named with its project: "saved:<project>/<name>".
const bad = (message) => Object.assign(new Error(message), { expose: true });

export function savedDesigns(workspace, user) {
  return {
    // [{ name, project, savedAt, metrics (as solved when saved), design (what to pass a tool) }], the last saved first
    list: async () => {
      const all = await workspace.calculations(user, 'heatsink'), key = (c) => c.name.toLowerCase();
      return all.map((c) => ({ name: c.name, project: c.project.name, savedAt: c.updatedAt, metrics: c.results || undefined,
        design: `saved:${all.filter((x) => key(x) === key(c)).length > 1 ? `${c.project.name}/` : ''}${c.name}` }));
    },
    // the design saved as `text`: a name, or project/name
    named: async (text) => {
      let found = await workspace.named(user, 'heatsink', text);
      const cut = text.indexOf('/');
      if (!found.length && cut > 0) found = await workspace.named(user, 'heatsink', text.slice(cut + 1), text.slice(0, cut));
      if (!found.length) throw bad(`No saved design named "${text}": list_designs has their names.`);
      if (found.length > 1) throw bad(`${found.length} projects have a design named "${text}": name the project too, "saved:<project>/${text}" (list_designs).`);
      return found[0].inputs;
    },
  };
}

// a server with no projects: nothing saved
export const NO_LIBRARY = { list: async () => [], named: async (text) => { throw bad(`No saved design named "${text}": list_designs has their names.`); } };

// The library from before there were projects (server/db.js's designs), moved once into a project of its own in the
// organization `org`. Returns how many it moved.
export async function moveOldLibrary(legacy, workspace, user, org) {
  const old = legacy.designs();
  if (!old.length) return 0;
  let project = null;
  for (let i = 1; !project; i++) {
    try { project = await workspace.createProject(user, org, { name: i === 1 ? 'Saved designs' : `Saved designs ${i}` }); } catch (e) { if (e.status !== 409) throw e; }
  }
  let n = 0;
  for (const d of old) {
    try { await workspace.createCalculation(user, project.id, { kind: 'heatsink', name: d.name, inputs: d.design, results: d.metrics }); n++; } catch (e) { console.error(`moving the saved design "${d.name}"`, e.message); }
  }
  legacy.designsMoved();
  return n;
}
