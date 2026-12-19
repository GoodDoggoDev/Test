import sys, os, time, random, math, hashlib, threading, tempfile, ctypes, subprocess, json, re, secrets
from urllib.parse import urlparse, unquote
from ctypes import wintypes
import psutil
from PySide6.QtCore import Qt, QTimer, Signal, QObject, QPointF, QRectF, QSettings, QByteArray, QSize, QBuffer, QIODevice, QUrl, QPropertyAnimation, QEasingCurve
from PySide6.QtGui import QColor, QPainter, QPainterPath, QLinearGradient, QPen, QPixmap, QRadialGradient, QFontDatabase, QFont, QIcon, QMovie, QDesktopServices
from PySide6.QtWidgets import QApplication, QWidget, QLabel, QPushButton, QLineEdit, QVBoxLayout, QHBoxLayout, QStackedWidget, QTextEdit, QCheckBox, QFileDialog, QMessageBox, QFrame, QGraphicsOpacityEffect, QStyle, QStyleOptionButton

NAME, OWNER, VERSION = 'AuroraClient', '4YYm6Ogrv1', '1.0'
PACKAGED = bool(getattr(sys, 'frozen', False)) or '__compiled__' in globals()
APP_EXE = os.path.abspath(sys.argv[0]) if PACKAGED else sys.executable
PRESENCE_URL = 'https://aurora-online.gooberfurs.workers.dev/presence'
LAUNCHER_API = 'https://auroraclient.cc/api/launcher'
DLL_MAX_BYTES = 16 * 1024 * 1024

FONT_FAMILY = None
BRAND_FONT_FAMILY = None
APP_ICON = QIcon()

def icon(glyph,color='#c3c7ca',family=None):
    family=family or FONT_FAMILY
    if not family: return QIcon()
    pix=QPixmap(24,24); pix.fill(Qt.GlobalColor.transparent)
    p=QPainter(pix); p.setRenderHint(QPainter.RenderHint.TextAntialiasing)
    p.setPen(QColor(color)); p.setFont(QFont(family,12)); p.drawText(pix.rect(),Qt.AlignmentFlag.AlignCenter,chr(glyph)); p.end()
    return QIcon(pix)


class CenteredButton(QPushButton):
    """Center the visible icon and text as a single balanced group."""
    def __init__(self,text='',parent=None):
        super().__init__(text,parent); self._symbol_cache={}; self.setCursor(Qt.CursorShape.PointingHandCursor)
    def paintEvent(self,event):
        option=QStyleOptionButton(); self.initStyleOption(option)
        option.text=''; option.icon=QIcon()
        p=QPainter(self); p.setRenderHint(QPainter.RenderHint.TextAntialiasing)
        self.style().drawControl(QStyle.ControlElement.CE_PushButton,option,p,self)
        name=self.objectName()
        if not self.isEnabled(): color=QColor('#a9afb1' if name=='primary' else '#777b7f')
        elif name=='primary': color=QColor('#141617')
        elif name=='nav': color=QColor('#ffffff' if self.isChecked() or self.underMouse() else '#aeb3b6')
        else: color=QColor('#eceeef')
        p.setPen(color); p.setFont(self.font())
        # Remove transparent padding around the icon before measuring the group.
        symbol=None
        if not self.icon().isNull():
            mode=QIcon.Mode.Normal if self.isEnabled() else QIcon.Mode.Disabled
            cache_key=(self.icon().cacheKey(),self.iconSize().width(),self.iconSize().height(),self.isEnabled())
            if cache_key not in self._symbol_cache:
                pix=self.icon().pixmap(self.iconSize(),mode)
                image=pix.toImage().scaled(self.iconSize(),Qt.AspectRatioMode.IgnoreAspectRatio,Qt.TransformationMode.SmoothTransformation); image.setDevicePixelRatio(1.0); pix=QPixmap.fromImage(image); pix.setDevicePixelRatio(1.0); xs=[]; ys=[]
                for yy in range(image.height()):
                    for xx in range(image.width()):
                        if image.pixelColor(xx,yy).alpha()>12: xs.append(xx); ys.append(yy)
                if xs:
                    from PySide6.QtCore import QRect
                    self._symbol_cache[cache_key]=pix.copy(QRect(min(xs),min(ys),max(xs)-min(xs)+1,max(ys)-min(ys)+1))
                else: self._symbol_cache[cache_key]=None
            symbol=self._symbol_cache[cache_key]
        bounds=p.fontMetrics().tightBoundingRect(self.text())
        gap=5 if symbol is not None else 0
        width=bounds.width()+(symbol.width()+gap if symbol is not None else 0)
        left=(self.width()-width)/2
        if symbol is not None:
            p.drawPixmap(round(left),round((self.height()-symbol.height())/2),symbol)
            left+=symbol.width()+gap
        # Center the glyph ink vertically instead of relying on line-height metrics.
        baseline=(self.height()-bounds.height())/2-bounds.top()
        p.drawText(QPointF(left-bounds.left(),baseline),self.text())

class Bridge(QObject):
    event = Signal(str, str)
    scan_result = Signal(object)
    cleanup_path = Signal(str, int, float)
    presence_result = Signal(object)

class Background(QWidget):
    def __init__(self):
        super().__init__()
        self.setWindowFlag(Qt.WindowType.FramelessWindowHint)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
        self.phase=0.0; self.frame=0; self.aurora=None; self.drag_pos=None
        self.snow_enabled=True; self.aurora_motion=True; self.low_motion=False
        self.snow=[[random.random(),random.random(),random.uniform(.0003,.0012),random.uniform(.8,1.7)] for _ in range(35)]
        self.aa=True; self.timer=QTimer(self); self.timer.timeout.connect(self.tick); self.timer.start(40)
    def mousePressEvent(self,event):
        if event.button()==Qt.MouseButton.LeftButton:
            self.drag_pos=event.globalPosition().toPoint()-self.frameGeometry().topLeft(); event.accept()
    def mouseMoveEvent(self,event):
        if self.drag_pos is not None and event.buttons() & Qt.MouseButton.LeftButton:
            self.move(event.globalPosition().toPoint()-self.drag_pos); event.accept()
    def mouseReleaseEvent(self,event): self.drag_pos=None
    def tick(self):
        if self.isMinimized(): return
        self.frame+=1
        if self.low_motion and self.frame%3: return
        if self.aurora_motion: self.phase+=.005*(3 if self.low_motion else 1)
        if self.snow_enabled:
            for p in self.snow: p[1]=(p[1]+p[2]*(3 if self.low_motion else 1))%1
        if self.aurora_motion and self.frame%6==0: self.aurora=None
        if self.aurora_motion or self.snow_enabled: self.update()
    def make_aurora(self):
        # Soft, layered procedural light. Each elongated radial glow fades gently
        # at every edge, producing blended veils without hard stripe outlines.
        w=max(1,self.width()//2); h=max(1,self.height()//2)
        image=QPixmap(w,h); image.fill(QColor('#090a0c'))
        p=QPainter(image); p.setRenderHint(QPainter.RenderHint.Antialiasing,self.aa)
        # Wide misty glow establishes atmospheric depth across the entire sky.
        for i in range(5):
            cx=w*(.04+i*.23+.025*math.sin(self.phase*.22+i))
            cy=h*(.19+.06*math.sin(i*.9+self.phase*.18))
            p.save(); p.translate(cx,cy); p.scale(w*.30,h*.40)
            glow=QRadialGradient(0,0,1); glow.setColorAt(0,QColor(175,190,195,23)); glow.setColorAt(.42,QColor(155,174,180,11)); glow.setColorAt(1,QColor(150,170,175,0))
            p.setPen(Qt.PenStyle.NoPen); p.setBrush(glow); p.drawEllipse(QRectF(-1,-1,2,2)); p.restore()
        # Overlapping rounded veils trace a gently undulating arc across the sky.
        # Each fades at the edges, so there are no hard wave outlines.
        for layer in range(3):
            for i in range(19):
                u=i/18; t=self.phase*(.28+layer*.035)
                cx=w*(u+.015*math.sin(i*1.9+layer))
                baseline=.24+.09*math.sin(u*6.4+t+layer*.65)+.035*math.sin(u*13.0-t*.5)
                cy=h*(baseline+layer*.045)
                rx=w*(.055+.018*math.sin(i*.9+layer)**2)
                ry=h*(.10+.08*(.5+.5*math.sin(i*.79+layer+t)))
                alpha=int(7+7*(.5+.5*math.sin(i*.71+layer+t)))
                p.save(); p.translate(cx,cy); p.rotate(-14+16*math.sin(u*6+t)); p.scale(rx,ry)
                veil=QRadialGradient(0,0,1); veil.setColorAt(0,QColor(220,232,235,alpha)); veil.setColorAt(.45,QColor(200,218,223,alpha//2)); veil.setColorAt(1,QColor(200,215,218,0))
                p.setPen(Qt.PenStyle.NoPen); p.setBrush(veil); p.drawEllipse(QRectF(-1,-1,2,2)); p.restore()
        p.end(); self.aurora=image
    def paintEvent(self,e):
        if self.aurora is None: self.make_aurora()
        p=QPainter(self); p.setRenderHint(QPainter.RenderHint.Antialiasing,self.aa)
        rounded=QPainterPath(); rounded.addRoundedRect(QRectF(self.rect()).adjusted(.5,.5,-.5,-.5),18,18); p.setClipPath(rounded)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform,True); p.drawPixmap(self.rect(),self.aurora)
        p.setPen(Qt.PenStyle.NoPen); p.setBrush(QColor(245,248,250,75)); w,h=self.width(),self.height()
        if self.snow_enabled:
            for x,y,s,r in self.snow: p.drawEllipse(QPointF(x*w,y*h),r,r)
        p.setClipping(False); p.setBrush(Qt.BrushStyle.NoBrush); p.setPen(QPen(QColor('#35383a'),1)); p.drawPath(rounded)

class AnimatedAvatar(QWidget):
    def __init__(self,parent=None):
        super().__init__(parent); self.setFixedSize(84,84)
        from profile_asset import GIF_BYTES
        self.buffer=QBuffer(self); self.buffer.setData(QByteArray(GIF_BYTES)); self.buffer.open(QIODevice.OpenModeFlag.ReadOnly)
        self.movie=QMovie(self.buffer,b'gif',self); self.movie.setScaledSize(QSize(84,84)); self.movie.frameChanged.connect(self.update)
        self.movie.start(); self.movie.setPaused(True)
    def set_active(self,active): self.movie.setPaused(not active)
    def paintEvent(self,event):
        p=QPainter(self); p.setRenderHint(QPainter.RenderHint.Antialiasing); p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        shape=QPainterPath(); shape.addEllipse(QRectF(2,2,80,80)); p.setClipPath(shape)
        p.drawPixmap(QRectF(2,2,80,80),self.movie.currentPixmap(),QRectF(self.movie.currentPixmap().rect()))
        p.setClipping(False); p.setBrush(Qt.BrushStyle.NoBrush); p.setPen(QPen(QColor('#777e80'),1.4)); p.drawEllipse(QRectF(2,2,80,80))

class StatusIndicator(QWidget):
    """Subtle rotating highlights for checks; a spinner for tests in progress."""
    def __init__(self,testing=False,parent=None):
        super().__init__(parent); self.testing=testing; self.setFixedSize(26,26)
    def paintEvent(self,event):
        p=QPainter(self); p.setRenderHint(QPainter.RenderHint.Antialiasing)
        rect=QRectF(2.5,2.5,21,21); phase=(time.monotonic()*70)%360
        color=QColor('#d5ab58') if self.testing else QColor('#63d79a')
        p.setBrush(Qt.BrushStyle.NoBrush); base=QColor(color); base.setAlpha(60)
        p.setPen(QPen(base,1.3)); p.drawEllipse(rect)
        pen=QPen(color,2.0); pen.setCapStyle(Qt.PenCapStyle.RoundCap); p.setPen(pen)
        p.drawArc(rect,int(phase*16),int((85 if self.testing else 50)*16))
        if not self.testing:
            check=QPainterPath(); check.moveTo(7.8,13.0); check.lineTo(11.2,16.2); check.lineTo(18.3,9.4)
            p.setPen(QPen(color,1.9,Qt.PenStyle.SolidLine,Qt.PenCapStyle.RoundCap,Qt.PenJoinStyle.RoundJoin)); p.drawPath(check)
        else:
            p.setPen(Qt.PenStyle.NoPen); p.setBrush(color); p.drawEllipse(QPointF(13,13),1.4,1.4)

class Globe(QWidget):
    """Lightweight wireframe globe; drag to rotate, no network or textures."""
    def __init__(self, parent=None):
        super().__init__(parent); self.setFixedSize(145,82); self.angle=-.55; self.pitch=.12; self.last_pos=None
        self.setCursor(Qt.CursorShape.OpenHandCursor); self.setToolTip('Drag in any direction to rotate the globe')
        self.timer=QTimer(self); self.timer.timeout.connect(self.advance); self.timer.start(50)
    def advance(self):
        top=self.window()
        if not self.isVisible() or top.isMinimized(): return
        if self.last_pos is None and getattr(top,'aurora_motion',True):
            self.angle+=.004 if not getattr(top,'low_motion',False) else .0015
            self.update()
    def mousePressEvent(self,event):
        if event.button()==Qt.MouseButton.LeftButton:
            self.last_pos=event.position(); self.setCursor(Qt.CursorShape.ClosedHandCursor); event.accept()
    def mouseMoveEvent(self,event):
        if self.last_pos is not None:
            pos=event.position(); delta=pos-self.last_pos
            self.angle+=delta.x()*.025; self.pitch=(self.pitch+delta.y()*.025)%(2*math.pi)
            self.last_pos=pos; self.update(); event.accept()
    def mouseReleaseEvent(self,event): self.last_pos=None; self.setCursor(Qt.CursorShape.OpenHandCursor)
    def paintEvent(self,event):
        p=QPainter(self); p.setRenderHint(QPainter.RenderHint.Antialiasing)
        cx,cy,r=self.width()/2,self.height()/2,34
        # Two thin orbital filaments, with small moving signal points.
        for index,rotation in enumerate((-28,27)):
            p.save(); p.translate(cx,cy); p.rotate(rotation); p.setBrush(Qt.BrushStyle.NoBrush); p.setPen(QPen(QColor(173,191,196,65),.7)); p.drawEllipse(QRectF(-57,-17,114,34))
            a=self.angle*(1.5 if index==0 else -1.1)+index*2; dot=QPointF(57*math.cos(a),17*math.sin(a)); p.setPen(Qt.PenStyle.NoPen); p.setBrush(QColor(210,226,230,175)); p.drawEllipse(dot,1.7,1.7); p.restore()
        shade=QRadialGradient(cx-r*.3,cy-r*.35,r*1.5); shade.setColorAt(0,QColor(58,64,67,95)); shade.setColorAt(1,QColor(8,10,11,80))
        p.setBrush(shade); p.setPen(QPen(QColor(183,193,195,145),1)); p.drawEllipse(QPointF(cx,cy),r,r)
        p.setBrush(Qt.BrushStyle.NoBrush); p.setPen(QPen(QColor(185,200,203,65),.55))
        # Orthographic projection, only the visible hemisphere.
        def project(lat,lon):
            x=math.cos(lat)*math.sin(lon+self.angle); y=math.sin(lat); z=math.cos(lat)*math.cos(lon+self.angle)
            y,z=y*math.cos(self.pitch)-z*math.sin(self.pitch), y*math.sin(self.pitch)+z*math.cos(self.pitch)
            return QPointF(cx+r*x,cy-r*y),z
        def curve(points):
            path=QPainterPath(); drawing=False
            for lat,lon in points:
                pt,z=project(lat,lon)
                if z>=0:
                    if not drawing: path.moveTo(pt); drawing=True
                    else: path.lineTo(pt)
                else: drawing=False
            p.drawPath(path)
        # Simplified continental outlines projected onto the sphere, rotating with it.
        continents=[[(72,-168),(68,-140),(60,-129),(50,-125),(48,-122),(38,-122),(30,-116),(23,-105),(20,-97),(27,-82),(31,-81),(41,-74),(49,-62),(55,-60),(60,-85),(70,-95),(72,-130),(72,-168)],
          [(12,-81),(9,-76),(10,-66),(4,-52),(-6,-49),(-15,-39),(-23,-42),(-35,-53),(-55,-68),(-52,-73),(-35,-72),(-20,-70),(-5,-80),(12,-81)],
          [(72,-12),(65,12),(58,8),(55,-5),(48,-5),(43,4),(36,-5),(32,10),(25,14),(16,8),(8,4),(4,10),(-5,12),(-15,12),(-25,16),(-34,19),(-35,28),(-24,35),(-12,40),(0,42),(12,44),(23,35),(31,34),(40,28),(46,38),(52,44),(56,60),(68,60),(72,30),(72,-12)],
          [(70,40),(65,70),(60,90),(65,120),(62,150),(50,155),(45,140),(35,130),(25,121),(20,106),(10,105),(5,100),(10,80),(20,72),(27,56),(40,48),(48,42),(70,40)],
          [(-12,112),(-15,130),(-12,141),(-20,150),(-30,153),(-38,145),(-35,130),(-34,116),(-25,113),(-12,112)]]
        p.setPen(QPen(QColor(222,232,233,155),1.0))
        for coast in continents:
            samples=[]
            for (la,lo),(lb,lob) in zip(coast,coast[1:]):
                for j in range(7):
                    t=j/7; samples.append((math.radians(la+(lb-la)*t),math.radians(lo+(lob-lo)*t)))
            curve(samples)
        p.setPen(QPen(QColor(185,200,203,65),.55))
        for deg in (-60,-30,0,30,60):
            lat=math.radians(deg); curve([(lat,math.radians(x)) for x in range(-180,181,4)])
        for deg in range(0,360,30):
            lon=math.radians(deg); curve([(math.radians(x),lon) for x in range(-90,91,3)])

def valid_temp_path(path):
    folder=os.path.normcase(os.path.realpath(tempfile.gettempdir()))
    candidate=os.path.realpath(path)
    return (os.path.normcase(os.path.dirname(candidate))==folder and
            os.path.basename(candidate).lower().startswith('aurora_') and candidate.lower().endswith('.dll'))

def target_alive(pid,created):
    try:
        proc=psutil.Process(pid)
        return abs(proc.create_time()-created)<0.01 and proc.is_running()
    except (psutil.NoSuchProcess,psutil.ZombieProcess): return False
    except (psutil.AccessDenied,OSError): return True

def cleanup_helper(path,pid=0,created=0):
    if not valid_temp_path(path): return
    deadline=time.monotonic()+24*60*60
    while time.monotonic()<deadline:
        if pid and target_alive(pid,created): time.sleep(5); continue
        try: os.remove(path); return
        except FileNotFoundError: return
        except OSError: time.sleep(5)

def fetch_payload(token):
    """Download a private DLL using the authenticated Worker session."""
    import requests
    try:
        with requests.get(LAUNCHER_API+'/dll',headers={'Authorization':'Bearer '+token},stream=True,timeout=(10,25),allow_redirects=False) as response:
            response.raise_for_status()
            if response.status_code!=200: raise RuntimeError('Unexpected download response.')
            expected=response.headers.get('X-Content-SHA256','')
            size=int(response.headers.get('Content-Length','0'))
            if not re.fullmatch(r'[a-f0-9]{64}',expected) or not 0<size<=DLL_MAX_BYTES: raise RuntimeError('Invalid DLL metadata.')
            chunks=[]; total=0; digest=hashlib.sha256()
            for chunk in response.iter_content(65536):
                if not chunk: continue
                total+=len(chunk)
                if total>DLL_MAX_BYTES: raise RuntimeError('DLL exceeds the size limit.')
                chunks.append(chunk); digest.update(chunk)
        if total!=size or digest.hexdigest()!=expected: raise RuntimeError('DLL integrity check failed.')
        data=b''.join(chunks)
        if data[:2]!=b'MZ': raise RuntimeError('Downloaded file is not a Windows DLL.')
        return data,'private','AuroraClient.dll'
    except (requests.RequestException,ValueError) as e:
        raise RuntimeError('Private DLL download failed. Restart and sign in again if the session expired.') from e

def minecraft():
    found=[]
    for proc in psutil.process_iter(['pid','name','cmdline','create_time']):
        try:
            name=(proc.info['name'] or '').lower(); cmd=' '.join(proc.info['cmdline'] or []).lower()
            if name in ('java.exe','javaw.exe') and any(x in cmd for x in ('net.minecraft.client.main.main','--gamedir','minecraft.client','net.fabricmc.loader.impl.launch.knot.knotclient','cpw.mods.bootstraplauncher')):
                found.append((proc.pid,proc.info['create_time']))
        except (psutil.Error, OSError): pass
    return found

def inject(pid, created, dll_bytes, cleanup_callback=None):
    if os.name!='nt': raise RuntimeError('Injection requires Windows.')
    if not dll_bytes: raise RuntimeError('DLL download is empty.')
    if not psutil.pid_exists(pid) or abs(psutil.Process(pid).create_time()-created)>.01: raise RuntimeError('Minecraft process changed; rescan and retry.')
    k=ctypes.WinDLL('kernel32',use_last_error=True)
    k.OpenProcess.argtypes=[wintypes.DWORD,wintypes.BOOL,wintypes.DWORD]; k.OpenProcess.restype=wintypes.HANDLE
    k.VirtualAllocEx.argtypes=[wintypes.HANDLE,ctypes.c_void_p,ctypes.c_size_t,wintypes.DWORD,wintypes.DWORD]; k.VirtualAllocEx.restype=ctypes.c_void_p
    k.WriteProcessMemory.argtypes=[wintypes.HANDLE,ctypes.c_void_p,ctypes.c_void_p,ctypes.c_size_t,ctypes.POINTER(ctypes.c_size_t)]; k.WriteProcessMemory.restype=wintypes.BOOL
    k.GetModuleHandleW.argtypes=[wintypes.LPCWSTR]; k.GetModuleHandleW.restype=wintypes.HMODULE
    k.GetProcAddress.argtypes=[wintypes.HMODULE,ctypes.c_char_p]; k.GetProcAddress.restype=ctypes.c_void_p
    k.CreateRemoteThread.argtypes=[wintypes.HANDLE,ctypes.c_void_p,ctypes.c_size_t,ctypes.c_void_p,ctypes.c_void_p,wintypes.DWORD,ctypes.c_void_p]; k.CreateRemoteThread.restype=wintypes.HANDLE
    k.WaitForSingleObject.argtypes=[wintypes.HANDLE,wintypes.DWORD]; k.WaitForSingleObject.restype=wintypes.DWORD
    k.GetExitCodeThread.argtypes=[wintypes.HANDLE,ctypes.POINTER(wintypes.DWORD)]; k.GetExitCodeThread.restype=wintypes.BOOL
    k.VirtualFreeEx.argtypes=[wintypes.HANDLE,ctypes.c_void_p,ctypes.c_size_t,wintypes.DWORD]; k.VirtualFreeEx.restype=wintypes.BOOL
    k.CloseHandle.argtypes=[wintypes.HANDLE]; k.CloseHandle.restype=wintypes.BOOL
    handle=None; thread=None; mem=None; finished=False; file=None; cleanup=''
    try:
        fd,file=tempfile.mkstemp(prefix='aurora_',suffix='.dll')
        with os.fdopen(fd,'wb') as f: f.write(dll_bytes)
        handle=k.OpenProcess(0x0002|0x0008|0x0010|0x0020|0x0400,False,pid)
        if not handle: raise ctypes.WinError(ctypes.get_last_error())
        data=ctypes.create_unicode_buffer(file); size=ctypes.sizeof(data)
        mem=k.VirtualAllocEx(handle,None,size,0x3000,0x04)
        if not mem: raise ctypes.WinError(ctypes.get_last_error())
        written=ctypes.c_size_t()
        if not k.WriteProcessMemory(handle,mem,ctypes.cast(data,ctypes.c_void_p),size,ctypes.byref(written)) or written.value!=size: raise ctypes.WinError(ctypes.get_last_error())
        loader=k.GetProcAddress(k.GetModuleHandleW('kernel32.dll'),b'LoadLibraryW')
        if not loader: raise ctypes.WinError(ctypes.get_last_error())
        thread=k.CreateRemoteThread(handle,None,0,loader,mem,0,None)
        if not thread: raise ctypes.WinError(ctypes.get_last_error())
        result=k.WaitForSingleObject(thread,30000)
        if result!=0: raise RuntimeError('Load timed out or wait failed; remote allocation left in place for safety.')
        finished=True; code=wintypes.DWORD()
        if not k.GetExitCodeThread(thread,ctypes.byref(code)) or not code.value: raise RuntimeError('LoadLibraryW failed. Check DLL architecture and dependencies.')
    finally:
        if mem and (not thread or finished): k.VirtualFreeEx(handle,mem,0,0x8000)
        if thread: k.CloseHandle(thread)
        if handle: k.CloseHandle(handle)
        if file:
            try:
                if thread and not finished: raise OSError('Remote load still running')
                os.remove(file)
            except FileNotFoundError: pass
            except OSError:
                cleanup=' Temporary DLL cleanup will retry after Minecraft closes.'
                if cleanup_callback: cleanup_callback(file,pid if thread else 0,created if thread else 0)
    return 'LoadLibraryW reported success.'+cleanup

class Window(Background):
    def __init__(self):
        super().__init__(); self.setWindowTitle('AuroraClient'); self.resize(800,600); self.setMinimumSize(760,540)
        self.bridge=Bridge(); self.bridge.event.connect(self.on_event); self.auth=False; self.target=None; self.busy=False
        self.setFixedSize(800,600)
        self._closing=False; self._fade=None
        self.settings_store=QSettings('Bypass','AuroraClient')
        root=QVBoxLayout(self); root.setContentsMargins(20,14,20,16); root.setSpacing(8)
        header=QHBoxLayout(); header.setSpacing(0)
        left=QWidget(); left.setFixedWidth(132); leftbox=QHBoxLayout(left); leftbox.setContentsMargins(0,0,0,0)
        brand_icon=QLabel(); brand_icon.setFixedSize(30,30); brand_icon.setPixmap(APP_ICON.pixmap(30,30)); leftbox.addWidget(brand_icon); brand=QLabel('AURORA'); brand.setObjectName('brand'); leftbox.addWidget(brand); leftbox.addStretch(); header.addWidget(left)
        self.setWindowIcon(APP_ICON)
        header.addStretch(1)
        self.stack=QStackedWidget(); self.nav_buttons=[]
        for text,idx,glyph in [('Overview',0,0xf015),('Status',1,0xf3ed),('Settings',2,0xf013),('Credits',3,0xf007)]:
            btn=CenteredButton(text); btn.setIcon(icon(glyph)); btn.setIconSize(QSize(13,13)); btn.setObjectName('nav'); btn.setCheckable(True); btn.setFixedWidth(80)
            btn.clicked.connect(lambda checked=False,i=idx:self.select_tab(i)); self.nav_buttons.append(btn); header.addWidget(btn)
        self.nav_buttons[0].setChecked(True); header.addStretch(1)
        controls=QWidget(); controls.setFixedWidth(132); cl=QHBoxLayout(controls); cl.setContentsMargins(0,0,0,0); cl.addStretch()
        mini=QPushButton(); mini.setIcon(icon(0xf068)); mini.setIconSize(QSize(11,11)); mini.setToolTip('Minimize'); mini.setObjectName('windowControl'); mini.setFixedSize(32,32); mini.clicked.connect(self.showMinimized); cl.addWidget(mini)
        close=QPushButton(); close.setIcon(icon(0xf00d)); close.setIconSize(QSize(12,12)); close.setToolTip('Close'); close.setObjectName('windowControl'); close.setFixedSize(32,32); close.clicked.connect(self.close); cl.addWidget(close)
        header.addWidget(controls); root.addLayout(header); root.addWidget(self.stack,1)
        footer=QHBoxLayout(); footer.setContentsMargins(0,0,0,0); footer.addStretch(); self.globe=Globe(self); footer.addWidget(self.globe); footer.addStretch(); root.addLayout(footer)
        home=self.page('Welcome to Aurora','Play with skill. Move like a ghost.')
        self.online_label=QLabel('Online: —'); self.online_label.setObjectName('muted'); self.online_label.setAlignment(Qt.AlignmentFlag.AlignCenter); home.addWidget(self.online_label)
        home.addSpacing(4)
        self.license=QLineEdit(); self.license.setPlaceholderText('KeyAuth license key'); self.license.setEchoMode(QLineEdit.EchoMode.Password); home.addWidget(self.license)
        self.twofa=QLineEdit(); self.twofa.setPlaceholderText('2FA code (optional)'); home.addWidget(self.twofa)
        self.remember=QCheckBox('Save license key securely on this PC'); self.remember.setChecked(self.settings_store.value('remember_key',True,type=bool)); self.remember.toggled.connect(self.remember_changed); home.addWidget(self.remember)
        saved=self.settings_store.value('license_dpapi','',type=str)
        if saved and self.remember.isChecked():
            try:
                from secure_store import unprotect
                self.license.setText(unprotect(saved))
            except Exception: self.settings_store.remove('license_dpapi')
        self.pending_key=None
        self.auth_status=QLabel('Enter a license key to sign in.'); self.auth_status.setWordWrap(True); self.auth_status.setAlignment(Qt.AlignmentFlag.AlignCenter); self.auth_status.setObjectName('authStatus'); home.addWidget(self.auth_status)
        actions=QHBoxLayout(); actions.setSpacing(12); actions.addStretch()
        auth_column=QVBoxLayout(); auth_column.setSpacing(4); auth_column.addSpacing(20)
        self.authbtn=CenteredButton('Authenticate'); self.authbtn.setFixedWidth(155); self.authbtn.clicked.connect(self.authenticate); auth_column.addWidget(self.authbtn); actions.addLayout(auth_column)
        inject_column=QVBoxLayout(); inject_column.setSpacing(4)
        self.inject_status=QLabel(''); self.inject_status.setObjectName('injectStatus'); self.inject_status.setAlignment(Qt.AlignmentFlag.AlignCenter); self.inject_status.setFixedSize(155,20); inject_column.addWidget(self.inject_status)
        self.injectbtn=CenteredButton('Inject'); self.injectbtn.setFixedWidth(155); self.injectbtn.setObjectName('primary'); self.injectbtn.clicked.connect(self.start_inject); inject_column.addWidget(self.injectbtn); actions.addLayout(inject_column)
        actions.addStretch(); home.addLayout(actions)
        home.addStretch()
        status_page=self.page('Status','Compatibility & detection overview')
        note_status=QLabel('Checks Verified By Bot Sniffer From Minecraft')
        note_status.setObjectName('muted'); note_status.setAlignment(Qt.AlignmentFlag.AlignCenter); note_status.setWordWrap(True); status_page.addWidget(note_status)
        status_page.addSpacing(6)
        self.status_indicators=[]
        for name in ('Watchdog','Matrix','NCP'):
            row=QFrame(); row.setObjectName('statusRow'); line=QHBoxLayout(row); line.setContentsMargins(14,10,14,10); line.setSpacing(8)
            title=QLabel(name); title.setObjectName('statusName'); line.addWidget(title); line.addStretch()
            if name=='NCP':
                testing=QLabel('TESTING'); testing.setObjectName('statusUnknown'); line.addWidget(testing)
            else:
                safe=QLabel('SAFE'); safe.setObjectName('statusSafe'); line.addWidget(safe)
                undetected=QLabel('UNDETECTED'); undetected.setObjectName('statusSafe'); line.addWidget(undetected)
            indicator=StatusIndicator(testing=name=='NCP'); line.addWidget(indicator); self.status_indicators.append(indicator)
            status_page.addWidget(row)
        self.status_timer=QTimer(self); self.status_timer.setInterval(50); self.status_timer.timeout.connect(self.animate_status); self.status_timer.start()
        status_page.addStretch()
        settings=self.page('Settings','Make Aurora feel like yours.')
        settings.addSpacing(4)
        section=QLabel('APPEARANCE & PERFORMANCE'); section.setObjectName('section'); settings.addWidget(section)
        self.add_toggle(settings,'Animated aurora','aurora',True,self.set_aurora_motion)
        self.add_toggle(settings,'Falling snow','snow',True,self.set_snow)
        self.add_toggle(settings,'Low motion / lower resource use','low_motion',False,self.set_low_motion)
        self.add_toggle(settings,'Antialias background','antialias',True,self.set_aa)
        tip=QLabel('Antialiasing smooths graphics; GPU acceleration depends on Qt and your driver. Settings are saved on this PC.'); tip.setWordWrap(True); tip.setObjectName('muted'); settings.addWidget(tip); settings.addStretch()
        credits=self.page('Credits','The person behind AuroraClient.')
        credits.addSpacing(8); profile=QHBoxLayout(); profile.setSpacing(16); profile.addStretch()
        self.avatar=AnimatedAvatar(); profile.addWidget(self.avatar)
        identity=QVBoxLayout(); identity.setSpacing(4); name=QLabel('Bypass'); name.setObjectName('heading'); identity.addWidget(name)
        role=QLabel('FOUNDER  /  DEVELOPER'); role.setObjectName('muted'); identity.addWidget(role); profile.addLayout(identity); profile.addStretch(); credits.addLayout(profile)
        credits.addSpacing(14); about_label=QLabel('ABOUT ME'); about_label.setObjectName('section'); about_label.setAlignment(Qt.AlignmentFlag.AlignCenter); credits.addWidget(about_label)
        about=QLabel("I’m Bypass, founder of AuroraClient. I built this project from the ground up and have been developing for years, driven by a passion for creating polished, enjoyable software."); about.setAlignment(Qt.AlignmentFlag.AlignCenter); about.setWordWrap(True); credits.addWidget(about)
        credits.addSpacing(10); social=QHBoxLayout(); social.setSpacing(10); social.addStretch()
        website=CenteredButton('Website'); website.setIcon(icon(0xf0ac)); website.setFixedWidth(125); website.setToolTip('Visit auroraclient.cc'); website.clicked.connect(lambda:QDesktopServices.openUrl(QUrl('https://auroraclient.cc/'))); social.addWidget(website)
        discord=CenteredButton('Discord'); discord.setIcon(icon(0xf392,family=BRAND_FONT_FAMILY)); discord.setFixedWidth(125); discord.setToolTip('Join the Discord server'); discord.clicked.connect(lambda:QDesktopServices.openUrl(QUrl('https://discord.gg/xs4ausEdxb'))); social.addWidget(discord)
        social.addStretch(); credits.addLayout(social); credits.addStretch()
        self.bridge.cleanup_path.connect(self.queue_cleanup); self.cleanup_timer=QTimer(self); self.cleanup_timer.timeout.connect(self.retry_cleanup); self.cleanup_timer.start(10000); self.retry_cleanup()
        self.presence_session=secrets.token_hex(16); self.presence_busy=False
        self.bridge.presence_result.connect(self.apply_presence)
        self.presence_timer=QTimer(self); self.presence_timer.timeout.connect(self.send_presence); self.presence_timer.start(60000); self.send_presence()
        self.scanning=False; self.bridge.scan_result.connect(self.apply_scan); self.poll=QTimer(self); self.poll.timeout.connect(self.scan); self.poll.start(4000); self.scan();
        self.setStyleSheet('''QWidget {color:#e9eaeb; font-family:Segoe UI; font-size:13px;} QFrame#side {background:rgba(24,25,27,230); border:1px solid #303236; border-radius:18px;} QLabel#brand {font-size:17px; font-weight:800; letter-spacing:1px;} QLabel#muted {color:#92969b; font-size:12px;} QFrame#statusRow {background:rgba(27,29,32,210); border:1px solid #383c3f; border-radius:10px;} QLabel#statusName {font-size:13px; font-weight:700;} QLabel#statusSafe {font-size:10px; font-weight:700; color:#9cdfb4; background:#203629; border-radius:6px; padding:5px 8px;} QLabel#statusTick {color:#64df99; border:1px solid #64df99; border-radius:12px; font-size:14px; font-weight:700;} QLabel#statusUnknown {font-size:10px; color:#c6b98f; background:#302e28; border-radius:6px; padding:5px;} QLabel#section {color:#9ea3a6; font-size:11px; font-weight:700; letter-spacing:1px; padding:8px 0;} QLabel#heading {font-size:27px; font-weight:700;} QLabel#authStatus {color:#c3c8cb; font-size:12px;} QLabel#injectStatus {color:#bdc5c8; font-size:10px;} QLabel#badge {color:#c5c9cc; padding:10px 12px; background:#202225; border-radius:9px;} QLabel#avatar {background:#292b2e; border:1px solid #505357; border-radius:55px; font-size:36px;} QPushButton {background:qlineargradient(x1:0,y1:0,x2:0,y2:1,stop:0 #303337,stop:1 #212326); border:1px solid #484c50; border-radius:11px; padding:10px 16px; min-height:20px; text-align:center; font-weight:600;} QPushButton:hover {background:qlineargradient(x1:0,y1:0,x2:0,y2:1,stop:0 #373b3e,stop:1 #292c2e); border-color:#5b6164;} QPushButton:pressed {background:#202325; border-color:#777e82;} QPushButton:disabled {color:#777; border-color:#373a3c;} QPushButton#nav {text-align:center; background:transparent; border:0; border-bottom:2px solid transparent; border-radius:0; padding:10px 0; font-size:11px; color:#989da0;} QPushButton#nav:hover {color:#fff; background:transparent;} QPushButton#nav:checked {color:#fff; border-bottom:2px solid #ddd;} QPushButton#windowControl {padding:0; background:transparent; border:0; font-size:20px; color:#aeb2b5;} QPushButton#windowControl:hover {background:#282b2d; border-radius:8px; color:white;} QPushButton#primary {background:qlineargradient(x1:0,y1:0,x2:0,y2:1,stop:0 #f1f3f4,stop:1 #c9cfd1); color:#141617; border:1px solid #f3f4f4; font-weight:700;} QPushButton#primary:hover {background:#f4f5f5; border-color:#ffffff;} QPushButton#primary:pressed {background:#b7bdc0;} QPushButton#primary:disabled {background:#52585b; color:#a9afb1; border-color:#555b5d;} QLineEdit,QTextEdit {background:rgba(24,25,27,220); border:1px solid #383a3d; border-radius:9px; padding:10px 12px; selection-background-color:#777;} QCheckBox {spacing:10px; padding:7px 4px; color:#e4e6e7;} QCheckBox::indicator {width:18px; height:18px; border-radius:5px; border:1px solid #676b6f; background:#1a1c1e;} QCheckBox::indicator:checked {background:#e0e3e4; border:1px solid #e0e3e4; image: none;}''')
    def animate_open(self):
        self.setWindowOpacity(0.0)
        self._fade=QPropertyAnimation(self,b'windowOpacity',self)
        self._fade.setDuration(260); self._fade.setStartValue(0.0); self._fade.setEndValue(1.0)
        self._fade.setEasingCurve(QEasingCurve.Type.OutCubic); self._fade.start()
    def closeEvent(self,event):
        if self._closing:
            event.accept(); return
        event.ignore(); self._closing=True
        if self._fade: self._fade.stop()
        self._fade=QPropertyAnimation(self,b'windowOpacity',self)
        self._fade.setDuration(200); self._fade.setStartValue(self.windowOpacity()); self._fade.setEndValue(0.0)
        self._fade.setEasingCurve(QEasingCurve.Type.InCubic); self._fade.finished.connect(self.close); self._fade.start()
    def page(self,title,subtitle):
        box=QWidget(); outer=QHBoxLayout(box); outer.setContentsMargins(0,0,0,0)
        outer.addStretch(); column=QWidget(); column.setMaximumWidth(400); outer.addWidget(column,1); outer.addStretch()
        v=QVBoxLayout(column); v.setContentsMargins(6,8,6,5); v.setSpacing(7)
        label=QLabel(title); label.setAlignment(Qt.AlignmentFlag.AlignCenter); label.setObjectName('heading'); v.addWidget(label)
        sub=QLabel(subtitle); sub.setAlignment(Qt.AlignmentFlag.AlignCenter); sub.setObjectName('muted'); v.addWidget(sub); v.addSpacing(8); self.stack.addWidget(box); return v
    def add_toggle(self,layout,text,key,default,callback):
        cb=QCheckBox(text); value=self.settings_store.value(key,default,type=bool); cb.setChecked(value); callback(value)
        def changed(v):
            self.settings_store.setValue(key,v); callback(v)
        cb.toggled.connect(changed); layout.addWidget(cb)
    def set_aurora_motion(self,value): self.aurora_motion=value; self.aurora=None; self.update()
    def set_snow(self,value): self.snow_enabled=value; self.update()
    def set_low_motion(self,value):
        self.low_motion=value
        if value: self.status_timer.stop()
        else: self.status_timer.start()
        for indicator in self.status_indicators: indicator.update()
    def animate_status(self):
        if not self.isMinimized() and self.stack.currentIndex()==1:
            for indicator in self.status_indicators: indicator.update()
    def select_tab(self,index):
        self.stack.setCurrentIndex(index)
        for i,button in enumerate(self.nav_buttons): button.setChecked(i==index)
        self.avatar.set_active(index==3)
    def set_aa(self,value): self.aa=value; self.aurora=None; self.update()
    def remember_changed(self,checked):
        self.settings_store.setValue('remember_key',checked)
        if not checked: self.settings_store.remove('license_dpapi'); self.settings_store.sync()
    def queue_cleanup(self,path,pid,created):
        if not valid_temp_path(path): return
        try: paths=json.loads(self.settings_store.value('pending_cleanup','[]',type=str))
        except (TypeError,ValueError): paths=[]
        item={'path':path,'pid':pid,'created':created}
        if item not in paths: paths.append(item)
        self.settings_store.setValue('pending_cleanup',json.dumps(paths)); self.settings_store.sync()
        if PACKAGED:
            try:
                env=os.environ.copy(); env['PYINSTALLER_RESET_ENVIRONMENT']='1'
                env.pop('NUITKA_ONEFILE_PARENT',None)
                subprocess.Popen([APP_EXE,'--cleanup',path,str(pid),str(created)],close_fds=True,env=env,creationflags=0x08000000|0x00000200)
            except OSError: pass
    def retry_cleanup(self):
        try: paths=json.loads(self.settings_store.value('pending_cleanup','[]',type=str))
        except (TypeError,ValueError): paths=[]
        remaining=[]
        for item in paths:
            if isinstance(item,str): path=item; pid=0; created=0
            elif isinstance(item,dict):
                path=item.get('path'); pid=item.get('pid',0); created=item.get('created',0)
                if not isinstance(pid,int) or not isinstance(created,(int,float)): continue
            else: continue
            if not isinstance(path,str) or not valid_temp_path(path): continue
            if pid and target_alive(pid,created): remaining.append(item); continue
            try: os.remove(path)
            except FileNotFoundError: continue
            except OSError: remaining.append(item)
        self.settings_store.setValue('pending_cleanup',json.dumps(remaining))
    def send_presence(self):
        if not PRESENCE_URL or self.presence_busy: return
        self.presence_busy=True
        def work():
            try:
                import requests
                response=requests.post(PRESENCE_URL,json={'session':self.presence_session},timeout=(4,6),allow_redirects=False)
                response.raise_for_status()
                count=response.json()['online']
                if type(count) is not int or count < 0: raise ValueError('invalid count')
                self.bridge.presence_result.emit(count)
            except Exception: self.bridge.presence_result.emit(None)
        threading.Thread(target=work,daemon=True).start()
    def apply_presence(self,count):
        self.presence_busy=False
        self.online_label.setText('Online: '+str(count) if count is not None else 'Online: unavailable')
    def scan(self):
        if self.scanning: return
        self.scanning=True
        def work():
            try: self.bridge.scan_result.emit(minecraft())
            except Exception: self.bridge.scan_result.emit([])
        threading.Thread(target=work,daemon=True).start()
    def apply_scan(self,found):
        self.scanning=False
        self.target=found[0] if len(found)==1 else None
        self.injectbtn.setEnabled(bool(self.auth and self.target and not self.busy))
    def authenticate(self):
        key=self.license.text().strip()
        if not key:
            self.auth_status.setText('Enter a KeyAuth license key first.'); return
        self.pending_key=key; code=self.twofa.text().strip(); self.authbtn.setEnabled(False); self.authbtn.setText('Authenticating…'); self.auth_status.setText('Connecting to KeyAuth…')
        def work():
            try:
                from auth_client import authenticate_license
                path=APP_EXE if PACKAGED else __file__
                with open(path,'rb') as f: digest=hashlib.md5(f.read()).hexdigest()
                token=authenticate_license(NAME,OWNER,VERSION,digest,key,code)
                self.bridge.event.emit('auth',token)
            except BaseException as e: self.bridge.event.emit('error','KeyAuth failed: '+str(e))
        threading.Thread(target=work,daemon=True).start()
    def start_inject(self):
        if not self.auth or not self.target or self.busy: return
        self.busy=True; target=self.target; self.injectbtn.setEnabled(False); self.inject_status.setText('Downloading DLL…')
        def work():
            try:
                data,tag,asset_name=fetch_payload(self.auth)
                self.bridge.event.emit('inject_progress','Injecting…')
                inject(*target,data,cleanup_callback=self.bridge.cleanup_path.emit)
                self.bridge.event.emit('injected','')
            except Exception: self.bridge.event.emit('inject_error','')
        threading.Thread(target=work,daemon=True).start()
    def on_event(self,kind,message):
        if kind=='auth':
            self.auth=message
            if self.remember.isChecked() and self.pending_key:
                try:
                    from secure_store import protect
                    self.settings_store.setValue('license_dpapi',protect(self.pending_key)); self.settings_store.sync()
                except Exception: self.auth_status.setText('Could not save license securely.')
            self.pending_key=None; self.license.clear(); self.twofa.clear(); self.auth_status.setText('Authenticated successfully.'); self.authbtn.setText('Authenticated'); self.authbtn.setEnabled(False)
        if kind=='error':
            self.pending_key=None
            self.auth_status.setText(message); self.authbtn.setText('Authenticate'); self.authbtn.setEnabled(True)
        if kind=='inject_progress': self.inject_status.setText('Injecting…')
        if kind in ('injected','inject_error'):
            self.busy=False; self.inject_status.setText('Injection complete' if kind=='injected' else 'Injection failed')
        self.scan()

if __name__=='__main__':
    if len(sys.argv)==5 and sys.argv[1]=='--cleanup':
        try: cleanup_helper(sys.argv[2],int(sys.argv[3]),float(sys.argv[4]))
        except (TypeError,ValueError): pass
        sys.exit(0)
    app=QApplication(sys.argv)
    ui_font=QFont('Segoe UI',10); ui_font.setStyleStrategy(QFont.StyleStrategy.PreferAntialias); app.setFont(ui_font)
    try:
        from font_asset import FONT_BYTES
        font_id=QFontDatabase.addApplicationFontFromData(QByteArray(FONT_BYTES))
        families=QFontDatabase.applicationFontFamilies(font_id)
        if families: FONT_FAMILY=families[0]
    except Exception: pass
    try:
        from brands_asset import FONT_BYTES as BRAND_BYTES
        font_id=QFontDatabase.addApplicationFontFromData(QByteArray(BRAND_BYTES))
        families=QFontDatabase.applicationFontFamilies(font_id)
        if families: BRAND_FONT_FAMILY=families[0]
    except Exception: pass
    try:
        from icon_asset import ICON_BYTES
        image=QPixmap(); image.loadFromData(ICON_BYTES); APP_ICON=QIcon(image); app.setWindowIcon(APP_ICON)
    except Exception: pass
    w=Window(); w.setWindowOpacity(0.0); w.show(); w.animate_open(); sys.exit(app.exec())
