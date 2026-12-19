"""Encrypt a saved license for the current Windows account with DPAPI."""
import base64, ctypes, os
from ctypes import wintypes
class DATA_BLOB(ctypes.Structure):
    _fields_=[('cbData',wintypes.DWORD),('pbData',ctypes.POINTER(ctypes.c_ubyte))]
def _blob(data):
    buf=(ctypes.c_ubyte*len(data)).from_buffer_copy(data)
    return DATA_BLOB(len(data),ctypes.cast(buf,ctypes.POINTER(ctypes.c_ubyte))),buf
def _convert(data,encrypt):
    if os.name!='nt': raise RuntimeError('Saving a key requires Windows DPAPI.')
    crypt=ctypes.WinDLL('crypt32',use_last_error=True); kernel=ctypes.WinDLL('kernel32',use_last_error=True)
    kernel.LocalFree.argtypes=[ctypes.c_void_p]; kernel.LocalFree.restype=ctypes.c_void_p
    inp,backing=_blob(data); out=DATA_BLOB()
    if encrypt:
        fn=crypt.CryptProtectData; fn.argtypes=[ctypes.POINTER(DATA_BLOB),wintypes.LPCWSTR,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,wintypes.DWORD,ctypes.POINTER(DATA_BLOB)]
        ok=fn(ctypes.byref(inp),'AuroraClient',None,None,None,1,ctypes.byref(out))
    else:
        fn=crypt.CryptUnprotectData; fn.argtypes=[ctypes.POINTER(DATA_BLOB),ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_void_p,wintypes.DWORD,ctypes.POINTER(DATA_BLOB)]
        ok=fn(ctypes.byref(inp),None,None,None,None,1,ctypes.byref(out))
    if not ok: raise ctypes.WinError(ctypes.get_last_error())
    try: return ctypes.string_at(out.pbData,out.cbData)
    finally: kernel.LocalFree(ctypes.cast(out.pbData,ctypes.c_void_p))
def protect(text): return base64.b64encode(_convert(text.encode('utf8'),True)).decode('ascii')
def unprotect(text): return _convert(base64.b64decode(text,validate=True),False).decode('utf8')
