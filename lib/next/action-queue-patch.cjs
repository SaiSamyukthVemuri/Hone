const TARGET = /next[\\/]dist[\\/](?:esm[\\/])?client[\\/]components[\\/]app-router-instance\.js$/;

// Constraint: both edits are Next 16's own fix on 15.5; delete this folder when Next is upgraded to 16.
const EDITS = [
  {
    name: "a call made during a navigation joins the live queue",
    find: /newAction\.next = actionQueue\.pending\.next;\n/g,
    replace: "newAction.next = actionQueue.pending.next;\n        if (actionQueue.last === actionQueue.pending) actionQueue.last = newAction;\n",
  },
  {
    name: "a failed call that a navigation replaced does not advance the queue",
    find: /\(err\)=>\{\n\s*runRemainingActions\(actionQueue, setState\);\n/g,
    replace: "(err)=>{\n            if (!action.discarded) runRemainingActions(actionQueue, setState);\n",
  },
];

function patchActionQueue(source) {
  return EDITS.reduce((code, { name, find, replace }) => {
    const found = code.match(find)?.length ?? 0;
    if (found !== 1) {
      throw new Error(`Next.js action queue patch: "${name}" matched ${found} places instead of 1. Next.js changed; check whether it now has the fix, then update or remove lib/next.`);
    }
    return code.replace(find, replace);
  }, source);
}

function loader(source) {
  return patchActionQueue(String(source));
}

function withActionQueuePatch(config, { isServer }) {
  if (!isServer) config.module.rules.push({ test: TARGET, enforce: "pre", use: [{ loader: __filename }] });
  return config;
}

module.exports = loader;
module.exports.TARGET = TARGET;
module.exports.patchActionQueue = patchActionQueue;
module.exports.withActionQueuePatch = withActionQueuePatch;
