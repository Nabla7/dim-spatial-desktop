# Inspecting learning experiments

Open **Stats → Experiments** and add the absolute folder of a DimOS autoresearch Session (`session.json`, `candidates/`, `library/`). Registered folders are remembered in Desktop's app data. This does not start an evaluator, change an experiment, or publish commands.

The view shows the declared metric and direction, budget, frozen candidate, best measured development candidate, separate development/heldout measurements, hypotheses and notes. Select a trial to inspect its evidence and output folder. Unmeasured exploration remains unmeasured. Infrastructure errors that the framework leaves pending are not invented as failed scores. Published results do not establish deployment readiness.

EXPORT on this tab saves the selected experiment's candidate measurements, notes and evidence paths as JSON. It does not copy recordings or models. Runtime snapshot freezing applies to the other Stats tabs; it does not freeze or change an experiment.

The server reads the existing Session format from the official autoresearch feature; it needs no Python process or framework checkout. It deliberately omits executor settings and never interprets command arguments. Reads are bounded, entries cannot symlink outside their session folder, and the experiment files are read-only. App-private routes are declared in `dimos.yaml`.

Validation: Deno parser/registration tests, TypeScript check, app manifest/start checks, Nix package build (six closure paths), and visual inspection in the desktop browser. Native pointer automation was unavailable during visual inspection; the panel's own selection callback was invoked through DevTools. XR controller/hand interaction was not exercised. Existing canvas widgets and control paths are reused unchanged.
