"""Ordered, non-blocking execution trace emitter."""

from datetime import datetime, timezone
import queue
import threading
import requests


_callback_session = requests.Session()
_event_queue: queue.Queue = queue.Queue(maxsize=1000)


def _dispatcher_loop() -> None:
    """Single background worker that delivers callbacks in strict FIFO order."""
    while True:
        item = _event_queue.get()
        try:
            url, payload, headers = item
            _callback_session.post(url, json=payload, headers=headers, timeout=3.0)
        except Exception as err:
            print(f"[ExecutionTrace] Could not post event to callback: {err}")
        finally:
            _event_queue.task_done()


_dispatcher_thread = threading.Thread(target=_dispatcher_loop, daemon=True)
_dispatcher_thread.start()


def emit_trace_event(
    state: dict,
    node: str,
    status: str,
    message: str,
    details: dict | None = None,
) -> dict:
    """Create a trace event and enqueue it for ordered, non-blocking callback delivery."""
    event = {
        "node": node,
        "status": status,
        "message": message,
        "details": details or {},
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }

    callback_url = state.get("callback_url")
    if callback_url and isinstance(callback_url, str):
        headers = {}
        if state.get("callback_token"):
            headers["x-agent-callback-token"] = state["callback_token"]

        try:
            _event_queue.put_nowait((callback_url, {"event": event}, headers))
        except queue.Full:
            print("[ExecutionTrace] Callback queue full; dropping trace event.")

    return event


def add_execution_event(
    state: dict,
    node: str,
    status: str,
    message: str,
    details: dict | None = None,
) -> list[dict]:
    """Append a trace event to the execution trace list."""
    trace = list(state.get("execution_trace", []))

    event = emit_trace_event(
        state=state,
        node=node,
        status=status,
        message=message,
        details=details,
    )

    trace.append(event)
    return trace
