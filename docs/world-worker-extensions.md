# World worker extensions

World-owned behavior code is a signed, content-addressed JavaScript module.
ElseMesh provides a generic dedicated Worker host and a versioned message
transport; the world package defines its events, state transitions, and result
meaning. The engine must not encode Tidewater or another world's event names or
gameplay rules.

## Module and messages

- Each `experience.extensions` entry binds one declared behavior ID to one
  signed asset ID. The manifest lists that asset as `kind: "javascript/1"` with
  `priority: "visible"`.
- Modules are self-contained and cannot use JavaScript `import` syntax; imported
  code would not be covered by the module asset's content hash.
- The host starts each disposable module Worker inside a hidden
  `sandbox="allow-scripts"` iframe with an opaque origin. The iframe has a
  restrictive CSP: no network connections, images, media, fonts, forms,
  objects, or same-origin privileges. The nested Worker handles extension
  execution so synchronous work does not run on the page thread. At startup
  the host sends one `initialize` request containing that behavior's signed
  JSON data. It passes JSON messages only; it does not expose engine objects,
  credentials, renderer instances, or world-server connections.
- Requests and responses use the `elsemesh.world-extension/1` envelope and
  have a bounded encoded size. The engine validates the envelope and the world-owned behavior module
  validates its event and result data.
- The host allows one outstanding call per worker, applies an execution
  deadline, and terminates the worker on timeout, malformed output, world
  teardown, or explicit disposal. State is private to that world's worker.
- The host exposes the initialization result as `ready(behaviorId)` and will
  not dispatch later events to that worker until initialization succeeds.
- The opaque iframe origin cannot access the ElseMesh page's IndexedDB,
  cookies, or same-origin storage. Its CSP blocks `fetch` and other network
  connections, and the extension Worker cannot create nested Workers. Do not
  add `allow-same-origin`, enable nested Workers, or broaden `connect-src`
  without repeating the security review and browser tests. This boundary does not
  isolate browser-engine vulnerabilities or eliminate CPU and memory pressure;
  the worker deadline and message limits remain required.

## Resource envelope and limits

The current implementation bounds a signed experience to 16 extension entries.
Each entry can reference at most a 1 MiB module, so the declared module source
totals at most 16 MiB before browser copies and Worker overhead. Each input and
result is limited to 16 KiB of encoded JSON. A worker accepts at most 32
pending calls, including its one active call. Across 16 entries, that permits
up to 512 pending messages, or 8 MiB of encoded message payload before parsed
object and structured-clone overhead.

Calls are serialized within each worker, but dispatch fans out to subscribed
workers concurrently. One call has a maximum 50 ms deadline; startup defaults
to five seconds and is capped at ten seconds. These limits bound queue count,
payload size, and execution time, but they are not a memory quota. Browsers do
not provide a portable per-Worker heap limit, and extension code can allocate
memory before its deadline fires. The sandbox must not be described as safe
against deliberate memory exhaustion. Measure the aggregate behavior on
supported browser engines and low-memory devices before raising any of these
limits; if hard memory isolation is required, this Worker design cannot provide
that guarantee by itself.

A disposable headless Chromium profile was stress-tested with 16 one-MiB
modules and 32 near-limit messages per Worker. All 512 calls completed under a
1 GiB Linux cgroup limit with a 547 MiB whole-scope peak and no memory-limit or
OOM events. Under a 512 MiB limit, all calls still completed without an OOM
kill, but the cgroup hit its memory cap 165 times. The Vite test server and
browser were both inside the measured scope. This is a synthetic desktop
stress profile, not a mobile-device benchmark or a guarantee for other browser
engines and memory allocators.

## Package and ownership boundary

The signed manifest authenticates the module bytes and the browser verifies the
content hash before starting the Worker. World-specific event schemas, gameplay
rules, and tests live in the world repository. ElseMesh owns only the generic
asset verification, Worker lifecycle, message limits, timeout, and teardown
contract. Renderer-independent gameplay remains in the browser; world servers
receive only the authoritative shared state required by the world protocol.

## Implementation status

The engine and publisher use the signed `javascript/1` asset kind and an
opaque-origin Worker host. JavaScript module bytes are UTF-8 checked and
bounded; startup and each call have a deadline, and message payloads are
size-limited. The same browser page passed in Chromium, Playwright Firefox
162.0.1, and Playwright WebKit 27.2. It verifies an extension cannot read a
sentinel in the page's account-key IndexedDB store, send a fetch request, or
create a nested Worker; signed package loading, activation, and teardown also
passed. Playwright's Firefox is patched, and its WebKit is a Linux port derived
from WebKit sources; these runs do not establish distro Firefox/ESR or Safari
behavior. See the [Playwright browser notes](https://playwright.dev/docs/browsers).
The constrained desktop stress profile above passed; actual low-memory-device
behavior remains unverified. The live local `worldd` test separately verifies
admitted extension asset loading, activation dispatch, and teardown through the
sandbox.
WebGPU and WebGL world activation create, expose, and dispose the generic
runtime through behavior registry contexts. The Tidewater package is its first
consumer: its signed fishing rules module receives the authored schedule during
Worker initialization and returns the rate table used by both renderer paths.
The engine also accepts an otherwise unknown behavior ID only when the signed
experience binds it to a Worker extension, allowing a world package to define
its own behavior contract. The rest of the world-owned gameplay migration
remains open.
