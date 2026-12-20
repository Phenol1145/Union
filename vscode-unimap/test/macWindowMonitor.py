"""Watch macOS window owners only. Never read titles, dialog contents or screen pixels."""
import ctypes as c
import re
from functools import cache

DIALOG = re.compile(
    r'securityagent|securityui|authenticationagent|authhost|keychain|coreauth|'
    r'authorizationhost|securitydialog|钥匙串|认证助理|安全代理|'
    r'UserNotificationCenter|CoreServicesUIAgent',
    re.IGNORECASE,
)


@cache
def _sampler():
    # Delay loading macOS frameworks until the first actual test.
    cf = c.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    cg = c.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
    ptr = c.c_void_p

    def fn(lib, name, ret, *args):
        f = getattr(lib, name)
        f.restype = ret
        f.argtypes = list(args)
        return f
    window_list = fn(cg, 'CGWindowListCopyWindowInfo', ptr, c.c_uint32, c.c_uint32)
    count = fn(cf, 'CFArrayGetCount', c.c_long, ptr)
    at = fn(cf, 'CFArrayGetValueAtIndex', ptr, ptr, c.c_long)
    get = fn(cf, 'CFDictionaryGetValue', ptr, ptr, ptr)
    num = fn(cf, 'CFNumberGetValue', c.c_bool, ptr, c.c_int, c.POINTER(c.c_int))
    string = fn(cf, 'CFStringGetCString', c.c_bool, ptr, c.c_void_p, c.c_long, c.c_uint32)
    release = fn(cf, 'CFRelease', None, ptr)
    owner, pid_key, id_key, layer_key = [ptr.in_dll(cg, 'kCGWindow' + k) for k in ['OwnerName', 'OwnerPID', 'Number', 'Layer']]

    def integer(w, k):
        n = c.c_int()
        v = get(w, k)
        if v:
            num(v, 9, c.byref(n))
        return n.value

    def sample(pid):
        windows = window_list(1 | 16, 0)
        if not windows:
            raise RuntimeError('Window metadata unavailable')
        agents = set()
        own = set()
        try:
            size = count(windows)
            for i in range(size):
                w = at(windows, i)
                if integer(w, pid_key) == pid and integer(w, layer_key) == 0:
                    own.add(integer(w, id_key))
                name = c.create_string_buffer(256)
                obj = get(w, owner)
                if not obj or not string(obj, name, len(name), 0x08000100):
                    continue
                s = name.value.decode(errors='ignore')
                if DIALOG.search(s):
                    agents.add((s, integer(w, id_key)))
            return (size, agents, own)
        finally:
            release(windows)

    return sample


def observe(pid=-1):
    """Return window count, alert owner/ID pairs and normal windows of the test PID."""
    return _sampler()(pid)
