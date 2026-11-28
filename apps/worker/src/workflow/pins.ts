export interface ActionPin {
  /** Full commit SHA the action is pinned to. */
  sha: string;
  /** The release the SHA belongs to, written next to it so humans and dependency tools can read it. */
  version: string;
}

/**
 * The one table of third-party actions that generated pipelines use, pinned by commit SHA
 * so that a moved tag cannot change what runs in someone's repo.
 */
export const actionPins: Readonly<Record<string, ActionPin>> = {
  "actions/checkout": { sha: "3d3c42e5aac5ba805825da76410c181273ba90b1", version: "v7.0.1" },
  "oven-sh/setup-bun": { sha: "0c5077e51419868618aeaa5fe8019c62421857d6", version: "v2.2.0" },
  "actions/setup-node": { sha: "949feb2413d6458794dcd2491c4babbbce0c15c1", version: "v7.1.0" },
  "actions/upload-artifact": { sha: "cf430e030ddbb5b0abf93d22962f4752f3646cd9", version: "v7.0.2" },
  "actions/download-artifact": {
    sha: "9000827ccba6bdab643e8b6fd33ac0654aef8333",
    version: "v8.0.2"
  }
};

/** Looks up an action's pin. An unpinned action is a bug in the generator, so it throws. */
export const pinFor = (action: string): ActionPin => {
  const pin = actionPins[action];
  if (!pin) {
    throw new Error(`The action "${action}" has no entry in the pins table`);
  }
  return pin;
};
