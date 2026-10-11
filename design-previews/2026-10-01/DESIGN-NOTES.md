# Orbit design studies — 1 October 2026

Three disposable visual studies. No production imports, API calls, telemetry,
service controls, deployment, or changes to the existing app. All numbers are
illustrative and remain fixed. UI interactions change only this preview's state.

Start: `npm run dev --prefix design-previews/2026-10-01`
Open: http://127.0.0.1:4178
Direct concepts: `?concept=relay`, `?concept=workbench`, `?concept=session`.

## Plan

### Relay

Palette: midnight teal #172529, deep surface #203136, mist #d9e9e4,
sea glass #9dd1c5, muted sage #849e99, instrument line #3a5054.
Type: Avenir Next for clear, spacious navigation and instrument readings;
system sans fallback. Monospace only for actual file paths and commands.
Layout: left-aligned operator desk with a persistent sidebar, a wide active
inference trace, narrower hardware instruments, and model/benchmark shortcuts.

```
navigation | model session and throughput trace | hardware
           | recent models                     | recent runs
```

Signature: the inference trace sits within the session itself. The operator can
read model identity, workload, and host headroom in one glance.

### Workbench

Palette: cool porcelain #edf0f3, white #ffffff, ink #263748,
denim #496a94, muted steel #788697, blue rule #d0d9e3.
Type: Trebuchet MS for an approachable, technical desktop feel; tabular figures
for comparison. It is deliberately different from Relay's softer sans.
Layout: horizontal application tabs over a master/detail model library, with
the active inference session as a compact persistent footer.

```
brand / host                         navigation tabs
model library and filters | selected model and launch profile
running session           | throughput and context
```

Signature: model files are the workspace. The library occupies the primary
view, bringing selecting, inspecting, and configuring a model closer together.

### Session

Palette: charcoal olive #252b29, olive surface #303935, pale linen #e6ebe3,
muted apricot #e1b99b, sage #a5b6a2, structural line #4b5750.
Type: Optima for the model identity, Avenir Next for controls and activity.
Layout: compact icon navigation, a generously spaced session headline, an
allocation diagram, a right-side activity timeline, and a bottom resource dock.

```
icon rail | active model and direct controls | activity
          | context allocation              | benchmark queue
          | hardware resource dock across the bottom
```

Signature: attention follows the active session and what happened around it;
routine hardware readings are visually quieter at the bottom.

## Review before building

The first outline gave all three versions metric cards. Revised Workbench into
a file-first split view and Session into a single broad session canvas so the
concepts represent different workflows, not just different colors. Removed large
decorative rings, gradient glows, uppercase eyebrows, and redundant status cards.
The context allocation graphic and trace encode actual preview quantities.
Dark and light modes, keyboard focus, reduced motion, and mobile layouts apply to
every concept. The existing playground does not drive these studies.
