## ADDED Requirements

### Requirement: A process selects native telemetry pipelines by destination

The OpenTelemetry Node provider MUST accept disabled mode without signal
destinations. An enabled configuration MUST supply at least one trace, log
or metric destination. An export interval MUST appear exactly when metrics
are selected and MUST be at least the metric export timeout. The provider MUST
use a single process lease for the selected set. It MUST NOT register,
export, start a periodic reader or release a global owner for an omitted
signal. Only traces select the context manager, propagation and native oRPC
instrumentation. Independent native instrumentation remains the host's choice.

#### Scenario: Tracing is the only selected pipeline

- **WHEN** a process with only a trace destination invokes a service through oRPC
  and emits a technical log under ambient OTLP settings
- **THEN** the configured trace receiver gets the native and authored spans
  with their parent relationship
- **AND** the provider starts no application logger, meter or metric reader
- **AND** the technical log triggers no foreign logger emission, callback or failure

#### Scenario: Logs are selected without tracing

- **WHEN** a technical log or native logger record is emitted under an existing
  external span and only the log destination is selected
- **THEN** exported records MUST omit ambient trace and span identifiers
- **AND** the external tracing, propagation and oRPC owners remain usable
- **AND** selecting both logs and traces retains their trace correlation

#### Scenario: Selection or acquisition fails

- **WHEN** an enabled selection is empty, contains an interval without metrics,
  omits a required interval or supplies an interval shorter than the timeout
- **THEN** the provider rejects the configuration before acquisition
- **WHEN** a selected global owner is unavailable during otherwise valid acquisition
- **THEN** the provider degrades and rolls back only its own work
- **AND** repeated release shares one result within the first caller's deadline
