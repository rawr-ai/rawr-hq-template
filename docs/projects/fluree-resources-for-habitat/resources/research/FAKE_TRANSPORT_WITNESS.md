# Fake transport refusal witness

This listener-free experiment uses synthetic rows and a fixed ledger and commit registry. Both paths use the same validation and decoder. Four tests check the request and result for that fixed operation, refusal before dispatch for unknown cuts, refusal after one dispatch for bad responses, and cancellation of a blocked fake dispatch.

The fixture defines identity, transport and decode behavior itself. It supplies no evidence about native Fluree scope, alias replacement, request encoding, network or server cancellation, streaming memory, query completeness or provider cost.

Save the following block as `witness.py` in a disposable directory and run `python3 -I witness.py`. The expected result is four passing tests.

```python
#!/usr/bin/env python3
"""HAB-38 synthetic fake transport control. No network or external packages."""
import asyncio
import json
import unittest
from dataclasses import dataclass

DATASET = 'fx:main'
COMMIT = 'synthetic-commit-a'
OTHER_DATASET = 'other:main'
ROWS = [{'subject': 'urn:synthetic:item0', 'label': 'synthetic label'}]
MAX_BYTES = 256

class Refused(Exception):
    pass

@dataclass(frozen=True)
class Pin:
    dataset: str
    commit: str

class FakeTransport:
    def __init__(self, status=200, payload=None):
        self.status = status
        self.payload = json.dumps(ROWS).encode() if payload is None else payload
        self.calls = []
        self.started = asyncio.Event()
        self.cancelled = False
        self.block = False

    async def send(self, dataset, commit, query):
        self.calls.append((dataset, commit, query))
        self.started.set()
        if self.block:
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                self.cancelled = True
                raise
        return self.status, self.payload

QUERY = 'SELECT subject, label WHERE subject = urn:synthetic:item0'

def validate(pin):
    # This fixture's trusted pin registry is deliberately fixed and local.
    if pin.dataset != DATASET or pin.commit != COMMIT:
        raise Refused('dataset or commit outside the approved synthetic cut')

def decode(status, body):
    if not 200 <= status < 300:
        raise Refused('transport status')
    if len(body) > MAX_BYTES:
        raise Refused('response exceeds byte bound')
    try:
        rows = json.loads(body)
    except (ValueError, UnicodeDecodeError) as exc:
        raise Refused('invalid response') from exc
    if not isinstance(rows, list) or len(rows) > 1:
        raise Refused('response exceeds row bound or is malformed')
    return rows

async def direct_read(transport, pin):
    validate(pin)
    status, body = await transport.send(pin.dataset, pin.commit, QUERY)
    return decode(status, body)

class Adapter:
    def __init__(self, transport):
        self.transport = transport

    async def read(self, pin):
        validate(pin)
        status, body = await self.transport.send(pin.dataset, pin.commit, QUERY)
        return decode(status, body)

class Witness(unittest.IsolatedAsyncioTestCase):
    async def test_same_exact_read_and_result(self):
        direct, adapted = FakeTransport(), FakeTransport()
        pin = Pin(DATASET, COMMIT)
        self.assertEqual(await direct_read(direct, pin), ROWS)
        self.assertEqual(await Adapter(adapted).read(pin), ROWS)
        self.assertEqual(direct.calls, adapted.calls)
        self.assertEqual(len(direct.calls), 1)

    async def test_bad_identity_never_dispatches(self):
        for pin in (Pin(DATASET, 'wrong-commit'), Pin(OTHER_DATASET, COMMIT)):
            for adapted in (False, True):
                transport = FakeTransport()
                with self.assertRaises(Refused):
                    await (Adapter(transport).read(pin) if adapted else direct_read(transport, pin))
                self.assertEqual(transport.calls, [])

    async def test_failed_or_oversize_response_refuses_without_retry(self):
        cases = [(503, b'[]'), (200, b' ' * (MAX_BYTES + 1)),
                 (200, json.dumps(ROWS * 2).encode()), (200, b'not json')]
        for status, payload in cases:
            for adapted in (False, True):
                transport = FakeTransport(status, payload)
                with self.assertRaises(Refused):
                    await (Adapter(transport).read(Pin(DATASET, COMMIT)) if adapted else direct_read(transport, Pin(DATASET, COMMIT)))
                self.assertEqual(len(transport.calls), 1)

    async def test_cancel_propagates_to_inflight_dispatch_without_retry(self):
        for adapted in (False, True):
            transport = FakeTransport()
            transport.block = True
            task = asyncio.create_task(Adapter(transport).read(Pin(DATASET, COMMIT)) if adapted else direct_read(transport, Pin(DATASET, COMMIT)))
            await transport.started.wait()
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertTrue(transport.cancelled)
            self.assertEqual(len(transport.calls), 1)

if __name__ == '__main__':
    unittest.main(verbosity=2)
```
