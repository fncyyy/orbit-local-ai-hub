# Orbit — Session direction

The Session layout uses measured telemetry. An 84px icon rail,
quiet host header, oversized model identity, measured throughput graph, 64 context
blocks, ruled activity column, and four-part hardware dock replace the old overview.

Dark palette: charcoal olive #252b29, surfaces #303935, ivory #e6ebe3,
sage #a5b6a2, apricot #e1b99b. Light: #f0f2ee, #fbfcf9, ink #293c2c,
warm accent #946343. Model headings use Optima/Palatino, controls Avenir Next.
Honor the existing persisted theme and system preference.

Only real dashboard samples feed the graph; missing/stale samples form gaps.
Context telemetry is aggregate, so do not invent system/prompt/response segments.
Activity is a read-only projection of persisted jobs and health events, refreshed
every 15 seconds. The dashboard retains its 1-second, non-overlapping polling.
Unavailable or disconnected values are explicitly labeled. Existing launch,
benchmark, model, service, settings, and playground behavior stays intact.

Verify desktop and 390px layouts, keyboard navigation, both themes, empty/stopped
states, model selection/configuration, activity links, and production telemetry.
UI and read-only activity changes can be deployed independently of inference.
Validate them without changing the running model's lifecycle.
