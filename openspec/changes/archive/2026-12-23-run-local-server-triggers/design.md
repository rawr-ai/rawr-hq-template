## Context

A process must reconcile existing state even with no connected clients. The application needs its interactive and local paths to contend on the same locks. Binding identity includes role, service and construction choices. Reusing a database or moving a call to a separate CLI process would not preserve those locks.

## Goals / Non-Goals

Use the same cold declarations, exact occurrence selection, bound clients, per-call execution, health and stop protocol as other surfaces. Support standalone selection without HTTP. Leave delivery policy, persistence, retry schedule, event ordering across machines, supervisor decisions and ownership of any shared stream to the application.

## Decisions

### One local caller, one synchronous answer

The caller is the local driver. Each request asks the handler to reconcile now. The caller waits for the result before requesting another pass. This fits the server role's synchronous trigger rule. A local handler has no router to publish, so an internal API adapter must never mount it. A desktop job would change the role and assume a cadence. Durable workflow replay has different ownership and recovery semantics.

Use a direct declaration with inferred clients and no factory ceremony.

```ts
const reconcile = defineServerLocalPlugin({
  capability: "reconcile",
  services: { writer: useService(writer) },
  resourceRequirements: [changes],
  subscribe: ({ resources }) => resources.get(changes).subscribe(),
  run: ({ clients }) =>
    clients.writer.withInvocation({ invocation: localActor }).reconcile({}),
})
```

The author chooses a local identity on each pass. The driver discards the wake value and any successful return. A wake grants no authority. The service still authorizes the operation. Equal bindings on the same role resolve to the same service. An explicit distinct instance still requests a different binding.

Derive one execution reference per owner. Carry the exact subscription with the operational descriptor. Only the identity crosses the portable plan. Validate the matching role, surface and executable before acquisition. Reject two local drivers for one selection. Keep the native driver on its own SDK import.

### A subscription has to be live before the first pass

The scoped subscribe effect returns an active `Queue.Dequeue<A, E>`. Its producer owns registration, buffer strategy and finalization. A sliding queue of capacity one is useful when the next pass reads the latest state. The application must acknowledge actual listening before returning. The type cannot make an external transport ready. A callback source can register in `Effect.acquireRelease` and return its read end. A shared source supplies an independent subscription to each borrower.

On Effect 4.2.1, returning a stream or its pull did not subscribe before an immediate publish. Forking a stream into a queue did not establish that ordering either. A native PubSub subscription did, but taking a sticky end value again would start work indefinitely. A queue distinguishes completion from an ordinary wake. A buffered queue may enter Closing before Queue.await sees Done. Fail health at Closing, refuse another pass and use Queue.shutdown when an immediate interruption is necessary. An application using a stream should test the actual registration boundary, including the source's owning scope.

### Activation, work and stop have different lifetimes

Mount installs stop and probe operations without waiting on the source. Activate local work after custody of all successful mounts. A later mount failure rolls back a dormant local owner. An acquisition that waits forever can be interrupted by ordinary process stop. Open the source in the selected managed runtime with declared resources and no service clients. After subscription, attempt once immediately, then wait for a wake after each settlement. Do not admit the lifetime as a service call. Each pass uses normal execution with a fresh continuation and its own cancellation signal.

Liveness requires a live subscription. Readiness additionally requires a first successful pass. A typed failure permits another attempt on the next signal. The application decides what constitutes success. Unexpected queue completion, subscription failure, defects and unsolicited interruption are terminal and observable. Health never publishes caller data or a raw cause.

Close all new admissions before interrupting the local driver. Signal cancellation before awaiting any native stop. Otherwise an HTTP owner that stops first can wait for a lock held by a pass that cannot yet be cancelled. A native service can outlive its interrupted Effect client. Await just that pass’s admission group through asynchronous finalizers, then release the subscription. Preserve reverse native stop, single-flight settlement, deadlines and final provider release. Ordinary in-flight interactive calls keep their existing continuation rights.

## Risks / Trade-offs

- A native queue does not guarantee a working producer. Publish during a held pass, stop during acquisition and force the producer to fail. Check both positive and negative evidence.
- A second service constructor can look healthy when both use the same data. Count constructions and force a real interactive contender to wait on the held lock.
- An uncooperative effect can delay shutdown. Keep reporting pending work. A deadline cannot authorize releasing a resource that is still in use.
- A local listener has no network handle to keep a standalone process alive. Test an installed program without an input stream, a scheduler or a sibling listener.
- Excluding a plugin from a process prevents activation. It does not prove exclusion of its code from a packaged application.
