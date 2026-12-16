#!/usr/bin/env python3
"""
UniEngine - Persistent IPython Worker (NDJSON JSON-RPC over stdio)

Maintains a stateful IPython InteractiveShell per worker process, captures
stdout/stderr and rich display outputs (text/plain, text/html, text/markdown,
image/png base64) without corrupting the protocol stdout pipe.
"""

from __future__ import annotations

import base64
from contextlib import redirect_stderr, redirect_stdout
import io
import json
import os
import signal
import sys
import traceback
from typing import Any, Dict, List, Optional

# Duplicate original stdout for NDJSON JSON-RPC responses before IPython initializes.
_PROTO_FD = os.dup(1)
_PROTO_OUT = os.fdopen(_PROTO_FD, "w", encoding="utf-8", buffering=1)
sys.stdout = sys.stderr

import IPython  # noqa: E402
from IPython.core.displayhook import DisplayHook  # noqa: E402
from IPython.core.displaypub import DisplayPublisher  # noqa: E402
from IPython.core.interactiveshell import InteractiveShell  # noqa: E402

try:
    import nbformat  # noqa: E402

    _NBFORMAT_VERSION = getattr(nbformat, "__version__", "unknown")
except Exception:
    _NBFORMAT_VERSION = None

_SUPPORTED_MIMES = ("text/html", "text/markdown", "image/png", "text/plain")
_INTERNAL_NAMES = frozenset({"In", "Out", "exit", "quit", "get_ipython", "open"})


def _send_response(payload: Dict[str, Any]) -> None:
    line = json.dumps(payload, ensure_ascii=False)
    _PROTO_OUT.write(line + "\n")
    _PROTO_OUT.flush()


def _normalize_mime_value(mime_type: str, val: Any) -> Optional[str]:
    if val is None:
        return None
    if mime_type == "image/png":
        if isinstance(val, bytes):
            return base64.b64encode(val).decode("ascii")
        if isinstance(val, str):
            return val
        return None
    if isinstance(val, bytes):
        return val.decode("utf-8", errors="replace")
    if isinstance(val, str):
        return val
    return str(val)


class _CaptureState:
    def __init__(self) -> None:
        self.rich_outputs: List[Dict[str, str]] = []
        self.result_text: Optional[str] = None
        self.error_name: Optional[str] = None
        self.error_value: Optional[str] = None
        self.traceback: List[str] = []

    def reset(self) -> None:
        self.rich_outputs = []
        self.result_text = None
        self.error_name = None
        self.error_value = None
        self.traceback = []


_CAPTURE = _CaptureState()


class LabDisplayPublisher(DisplayPublisher):
    def publish(
        self,
        data: Dict[str, Any],
        metadata: Optional[Dict[str, Any]] = None,
        source: Any = None,
        *,
        transient: Optional[Dict[str, Any]] = None,
        update: bool = False,
        **kwargs: Any,
    ) -> None:
        if not isinstance(data, dict):
            return
        for mime in _SUPPORTED_MIMES:
            if mime in data:
                norm = _normalize_mime_value(mime, data[mime])
                if norm is not None:
                    _CAPTURE.rich_outputs.append({"mimeType": mime, "data": norm})


class LabDisplayHook(DisplayHook):
    def write_output_prompt(self) -> None:
        return

    def write_format_data(
        self, format_dict: Dict[str, Any], md_dict: Optional[Dict[str, Any]] = None
    ) -> None:
        if not isinstance(format_dict, dict):
            return
        plain = _normalize_mime_value("text/plain", format_dict.get("text/plain"))
        if plain is not None:
            _CAPTURE.result_text = plain
        for mime in _SUPPORTED_MIMES:
            if mime in format_dict:
                norm = _normalize_mime_value(mime, format_dict[mime])
                if norm is not None:
                    _CAPTURE.rich_outputs.append({"mimeType": mime, "data": norm})


class LabInteractiveShell(InteractiveShell):
    display_pub_class = LabDisplayPublisher
    displayhook_class = LabDisplayHook

    def showsyntaxerror(self, filename: Optional[str] = None, **kwargs: Any) -> None:
        etype, value, tb = sys.exc_info()
        if etype is not None:
            _CAPTURE.error_name = etype.__name__
            _CAPTURE.error_value = str(value)
            _CAPTURE.traceback = [
                line.rstrip("\n") for line in traceback.format_exception(etype, value, tb)
            ]

    def showtraceback(
        self,
        exc_tuple: Any = None,
        filename: Optional[str] = None,
        tb_offset: Optional[int] = None,
        exception_only: bool = False,
        running_compiled_code: bool = False,
    ) -> None:
        if exc_tuple is None:
            etype, value, tb = sys.exc_info()
        else:
            etype, value, tb = exc_tuple
        if etype is not None:
            _CAPTURE.error_name = etype.__name__
            _CAPTURE.error_value = str(value)
            _CAPTURE.traceback = [
                line.rstrip("\n") for line in traceback.format_exception(etype, value, tb)
            ]


_SHELL = LabInteractiveShell.instance()
try:
    _SHELL.colors = "NoColor"
except Exception:
    pass


def _list_user_vars() -> List[Dict[str, str]]:
    hidden = getattr(_SHELL, "user_ns_hidden", {}) or {}
    items: List[Dict[str, str]] = []
    for name, val in _SHELL.user_ns.items():
        if not isinstance(name, str):
            continue
        if name.startswith("_") or name in _INTERNAL_NAMES or name in hidden:
            continue
        type_name = type(val).__name__
        try:
            preview = repr(val)
        except Exception as exc:
            preview = f"<unrepresentable: {exc}>"
        if len(preview) > 200:
            preview = preview[:197] + "..."
        items.append({"name": name, "type": type_name, "preview": preview})
    items.sort(key=lambda item: item["name"])
    return items


def _handle_ping() -> Dict[str, Any]:
    return {
        "ok": True,
        "pythonVersion": sys.version.split()[0],
        "ipythonVersion": getattr(IPython, "__version__", "unknown"),
        "nbformatVersion": _NBFORMAT_VERSION,
    }


def _handle_execute(params: Dict[str, Any]) -> Dict[str, Any]:
    code = params.get("code")
    if not isinstance(code, str):
        raise ValueError("`code` must be a string")

    _CAPTURE.reset()
    out_buf = io.StringIO()
    err_buf = io.StringIO()

    with redirect_stdout(out_buf), redirect_stderr(err_buf):
        res = _SHELL.run_cell(code, store_history=True)

    stdout_text = out_buf.getvalue()
    stderr_text = err_buf.getvalue()

    if not res.success and _CAPTURE.error_name is None:
        err = res.error_before_exec or res.error_in_exec
        if err is not None:
            _CAPTURE.error_name = type(err).__name__
            _CAPTURE.error_value = str(err)
            _CAPTURE.traceback = [
                line.rstrip("\n")
                for line in traceback.format_exception(type(err), err, err.__traceback__)
            ]
        else:
            _CAPTURE.error_name = "ExecutionError"
            _CAPTURE.error_value = stderr_text.strip() or "Cell execution failed"
            _CAPTURE.traceback = [_CAPTURE.error_value]

    user_vars = _list_user_vars()
    payload: Dict[str, Any] = {
        "ok": bool(res.success),
        "executionCount": int(res.execution_count or _SHELL.execution_count or 0),
        "stdout": stdout_text,
        "stderr": stderr_text,
        "resultText": _CAPTURE.result_text,
        "richOutputs": list(_CAPTURE.rich_outputs),
        "variablesCount": len(user_vars),
    }
    if not res.success:
        payload["errorName"] = _CAPTURE.error_name
        payload["errorValue"] = _CAPTURE.error_value
        payload["traceback"] = list(_CAPTURE.traceback)
    return payload


def _handle_list_vars() -> List[Dict[str, str]]:
    return _list_user_vars()


def _handle_reset() -> Dict[str, Any]:
    _SHELL.reset(new_session=True)
    _CAPTURE.reset()
    return {"ok": True}


def main() -> int:
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id: Any = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            method = req.get("method")
            params = req.get("params") or {}
            if method == "ping":
                result = _handle_ping()
            elif method == "execute":
                result = _handle_execute(params)
            elif method == "listVars":
                result = _handle_list_vars()
            elif method == "reset":
                result = _handle_reset()
            elif method == "shutdown":
                _send_response({"id": req_id, "ok": True, "result": {"ok": True}})
                return 0
            else:
                raise ValueError(f"Unknown method: {method}")
            _send_response({"id": req_id, "ok": True, "result": result})
        except Exception as exc:
            _send_response(
                {
                    "id": req_id,
                    "ok": False,
                    "error": {
                        "kind": "invalid" if isinstance(exc, ValueError) else "internal",
                        "message": str(exc),
                    },
                }
            )
    return 0


if __name__ == "__main__":
    sys.exit(main())
