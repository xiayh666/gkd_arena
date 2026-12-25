"""Assemble the Webots runtime on the validated Arch Linux x86_64 build host."""
import io
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import sysconfig

HOME = Path('/usr/local/webots')
LIB = Path('/usr/lib')
DEST = Path(__file__).resolve().parent
assert (HOME/'resources/version.txt').read_text().strip() == 'R2025a'
files = {}


def add(path, name=None):
    src = Path(path)
    target = Path(name or src).relative_to('/')
    if src.is_dir():
        for item in sorted(src.rglob('*')):
            if item.is_file() and not {'__pycache__','site-packages','test','tests','.git'}.intersection(item.parts):
                add(item, '/' + str(target / item.relative_to(src)))
    else:
        if not src.is_file():
            raise FileNotFoundError(src)
        files[str(target)] = src


def deps(path, webots=False):
    env = {'PATH':'/usr/bin','LC_ALL':'C'}
    if webots:
        env['LD_LIBRARY_PATH']=str(HOME/'lib/webots')
    result = subprocess.run(['ldd',path],env=env,text=True,capture_output=True)
    if 'not found' in result.stdout:
        raise RuntimeError(result.stdout)
    for dep in re.findall(r' => (/[^ ]+)',result.stdout):
        if dep.startswith('/usr/lib/') and not dep.startswith('/usr/lib/../local/'):
            add(dep)


add(HOME)
for name in ('bash sh bwrap ip Xvfb xauth xkbcomp xvfb-run getopt stty awk mktemp mcookie '
             'dirname readlink mkdir rm sleep cat sed grep cut tr uname realpath ls '
             'stdbuf python3 cc gcc as ld env test id chmod touch').split():
    src = Path('/usr/bin')/name
    add(src)
    if name != 'xvfb-run':
        deps(src)
for name in ('crti.o crtn.o ld-linux-x86-64.so.2 libc.so libc.so.6 libc_nonshared.a libm.so libm.so.6 libmvec.so.1 '
             'libpthread.a libpthread.so.0 libgcc_s.so.1 libatomic.so.1 libstdc++.so.6 libyyjson.so.0 libyaml-cpp.so.0.9 '
             'libturbojpeg.so.0 libGLX_mesa.so.0 libEGL_mesa.so.0 libGL.so.1 libOpenGL.so.0 '
             'libGLX.so.0 libEGL.so.1 dri/swrast_dri.so coreutils/libstdbuf.so libnss_files.so.2').split():
    add(LIB/name)
    deps(LIB/name)
for src in [*LIB.glob('libgallium-*.so'), HOME/'bin/webots-bin',HOME/'lib/controller/libController.so',
            *HOME.glob('lib/webots/qt/plugins/platforms/libqxcb.so'),
            *HOME.glob('lib/webots/qt/plugins/xcbglintegrations/*.so')]:
    add(src)
    deps(src,src.is_relative_to(HOME))
stdlib = Path(sysconfig.get_path('stdlib'))
add(stdlib)
for name in ('_socket','select','_struct','math','_posixsubprocess','fcntl','array','_json','zlib'):
    for lib in (stdlib/'lib-dynload').glob(name+'.*.so'):
        deps(lib)
gcc = Path(subprocess.check_output(['gcc','-print-libgcc-file-name'],text=True).strip()).parent
for pattern in ['cc1','collect2','liblto_plugin.so','libgcc*','libatomic*','crt*.o','include']:
    for path in gcc.glob(pattern):
        add(path)
        if path.name in ('cc1','collect2','liblto_plugin.so'):
            deps(path)
for name in ('usr/share/X11','usr/share/xkeyboard-config-2','usr/share/fonts/liberation',
             'usr/share/glvnd/egl_vendor.d/50_mesa.json','etc/fonts/fonts.conf','etc/fonts/conf.d',
             'usr/share/licenses','usr/lib/locale/C.utf8'):
    if Path('/'+name).exists():
        add('/'+name)
headers=subprocess.check_output(['cc','-std=c11','-O2','-fPIC','-M','-x','c','-','-I'+str(HOME/'include'),'-I'+str(HOME/'include/ode')],
    input='#include <plugins/physics.h>\n#include <stdio.h>\n#include <string.h>\n',text=True)
for path in headers.split():
    if path.startswith('/usr/include/'):
        add(os.path.normpath(path))
with tarfile.open(DEST/'runtime.tar.gz.tmp','w:gz',compresslevel=1,dereference=True) as archive:
    for name in ['tmp','state','home/arena','run','var/tmp','var/cache/fontconfig']:
        info=tarfile.TarInfo(name)
        info.type=tarfile.DIRTYPE
        info.mode=0o1777 if name.endswith('tmp') else 0o755
        info.uid=info.gid=1000
        archive.addfile(info)
    for name,link in {'lib':'usr/lib','lib64':'usr/lib','usr/lib64':'lib','bin':'usr/bin',
                      'usr/bin/webots':'../local/webots/webots','usr/share/X11/xkb':'../xkeyboard-config-2'}.items():
        info=tarfile.TarInfo(name)
        info.type=tarfile.SYMTYPE
        info.linkname=link
        info.mode=0o777
        archive.addfile(info)
    for name,contents in {'etc/passwd':b'root:x:0:0:root:/root:/bin/sh\narena:x:1000:1000:arena:/home/arena:/bin/sh\n',
                          'etc/group':b'root:x:0:\narena:x:1000:\n'}.items():
        info=tarfile.TarInfo(name)
        info.size=len(contents)
        archive.addfile(info,io.BytesIO(contents))
    for name,src in files.items():
        info=archive.gettarinfo(str(src),name)
        info.uid=info.gid=0
        info.uname=info.gname=''
        info.mode &= 0o777
        with src.open('rb') as stream:
            archive.addfile(info,stream)
(DEST/'runtime.tar.gz.tmp').replace(DEST/'runtime.tar.gz')
