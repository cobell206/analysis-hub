// The two CFD queues share one OpenFOAM slot, even when one of their runs fails.
let tail = Promise.resolve();

export function withCfdLock(work) {
  const next = tail.then(work);
  tail = next.catch(() => {});
  return next;
}
