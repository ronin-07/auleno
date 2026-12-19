"""Refresh credentials live only in the signed-in OS user's credential store."""
import ctypes as c
import sys


def credential(key, value=None):
    """Read with None, replace with a string, remove with an empty string."""
    if sys.platform == 'win32':
        return windows(key, value)
    if sys.platform == 'darwin':
        return mac(key.encode(), value)
    raise OSError('Unsupported credential store')


def windows(key, value):
    from ctypes import wintypes as w

    class Credential(c.Structure):
        _fields_ = [('flags', w.DWORD), ('kind', w.DWORD), ('name', w.LPWSTR),
                    ('comment', w.LPWSTR), ('time', w.FILETIME), ('size', w.DWORD),
                    ('data', c.c_void_p), ('persist', w.DWORD), ('count', w.DWORD),
                    ('attributes', c.c_void_p), ('alias', w.LPWSTR), ('user', w.LPWSTR)]

    api = c.WinDLL('Advapi32.dll', use_last_error=True)
    pointer = c.POINTER(Credential)()
    if value:
        blob = c.create_string_buffer(value.encode())
        entry = Credential(kind=1, name=key, size=len(blob.raw)-1, data=c.addressof(blob),
                           persist=2, user='Auleno')
        success = api.CredWriteW(c.byref(entry), 0)
    elif value == '':
        success = api.CredDeleteW(key, 1, 0)
    elif api.CredReadW(key, 1, 0, c.byref(pointer)):
        try:
            return c.string_at(pointer.contents.data, pointer.contents.size).decode()
        finally:
            api.CredFree(pointer)
    else:
        success = False
    if not success and (value or c.get_last_error() != 1168):
        raise OSError('Credential Manager unavailable')


def mac(key, value):
    api = c.CDLL('/System/Library/Frameworks/Security.framework/Security')
    core = c.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    service = b'app.studyhub.desktop.drive'
    args = (None, len(service), service, len(key), key)
    item, data, size = c.c_void_p(), c.c_void_p(), c.c_uint32()
    status = api.SecKeychainFindGenericPassword(*args, c.byref(size), c.byref(data), c.byref(item))
    if status == -25300:
        if not value:
            return None
        raw = value.encode()
        status = api.SecKeychainAddGenericPassword(*args, len(raw), raw, None)
    elif not status:
        try:
            if value is None:
                return c.string_at(data, size.value).decode()
            raw = value.encode()
            status = (api.SecKeychainItemModifyAttributesAndData(item, None, len(raw), raw)
                      if raw else api.SecKeychainItemDelete(item))
        finally:
            api.SecKeychainItemFreeContent(None, data)
            core.CFRelease(item)
    if status:
        raise OSError('Keychain unavailable')
