"""Convert a single uploaded geometry file into static, editable model assets."""
import io
import json
import sys
from pathlib import Path
from types import SimpleNamespace
import numpy as np
from export_webots_model import export

FACET = np.dtype([('normal','<f4',3),('xyz','<f4',(3,3)),('attribute','<u2')])


def step_parts(source):
    from OCP.STEPControl import STEPControl_Reader
    from OCP.IFSelect import IFSelect_RetDone
    from OCP.BRepMesh import BRepMesh_IncrementalMesh
    from OCP.TopAbs import TopAbs_SOLID, TopAbs_SHELL
    from OCP.TopExp import TopExp_Explorer
    from OCP.StlAPI import StlAPI_Writer

    reader = STEPControl_Reader()
    if reader.ReadStream('upload.step', io.BytesIO(source.read_bytes())) != IFSelect_RetDone:
        raise ValueError('STEP parse failed')
    reader.SetSystemLengthUnit(1.0)  # OpenCascade output in mm
    if not reader.TransferRoots():
        raise ValueError('No STEP roots')
    shape = reader.OneShape()
    if shape.IsNull():
        raise ValueError('Empty STEP')
    BRepMesh_IncrementalMesh(shape, .08, False, .25, True)
    writer = StlAPI_Writer()
    writer.ASCIIMode = False
    count = 0
    for kind, exclude in [(TopAbs_SOLID, None), (TopAbs_SHELL, TopAbs_SOLID)]:
        parts = TopExp_Explorer(shape, kind) if exclude is None else TopExp_Explorer(shape, kind, exclude)
        while parts.More():
            count += 1
            if count > 4096:
                raise ValueError('Too many parts')
            path = source.parent / f'Part_{count}.stl'
            if not writer.Write(parts.Current(), str(path)):
                raise ValueError('STEP tessellation failed')
            yield path
            parts.Next()
    if not count:
        raise ValueError('No solid or shell')


def stl_part(source):
    path = source.parent / 'Part_1.stl'
    with source.open('rb') as stream:
        count = int.from_bytes(stream.read(84)[80:], 'little')
    if source.stat().st_size == 84 + count * 50:
        source.rename(path)
    else:
        from OCP.RWStl import RWStl
        from OCP.OSD import OSD_Path
        mesh = RWStl.ReadFile_s(str(source))
        if mesh is None or not RWStl.WriteBinary_s(mesh, OSD_Path(str(path))):
            raise ValueError('Invalid STL')
    yield path


def facets(path, mode='r'):
    return np.memmap(path, dtype=FACET, mode=mode, offset=84)


def load_mesh(path):
    data = facets(path)
    vertices = np.ascontiguousarray(data['xyz']).reshape(-1,3)
    return SimpleNamespace(vertices=vertices, faces=np.arange(len(vertices), dtype='<u4').reshape(-1,3),
                           vertex_normals=np.repeat(data['normal'], 3, axis=0))


def convert(source, unit):
    scale = {'mm':.001,'cm':.01,'m':1.}[unit]
    parts = stl_part(source) if source.suffix == '.stl' else step_parts(source)
    shapes = []
    total = 0
    for path in parts:
        data = facets(path,'r+')
        total += len(data)
        if total > 8_000_000:
            raise ValueError('Triangle budget exceeded')
        for offset in range(0,len(data),100000):
            block = data[offset:offset+100000]
            points = block['xyz']
            points *= scale
            if not np.isfinite(points).all():
                raise ValueError('Non-finite mesh')
            a,b,c = points.astype(float).transpose(1,0,2)
            normals = np.cross(b-a,c-a)
            length = np.linalg.norm(normals,axis=1)
            block['normal'] = normals / np.where(length>0,length,1)[:,None]
            block['attribute'] = 0
        data.flush()
        shapes.append(f'DEF {path.stem}_visual Shape {{ appearance PBRAppearance {{ baseColor 0.52 0.55 0.59 roughness 0.45 metalness 0.35 }} geometry Mesh {{ url [ "{path.name}" ] }} }}')
    if not total:
        raise ValueError('Empty mesh')
    proto = source.parent / 'Imported.proto'
    proto.write_text('''#VRML_SIM R2025a utf8
PROTO Imported [
 field SFVec3f translation 0 0 0
 field SFRotation rotation 0 0 1 0
 field SFString name "robot"
 field SFString controller "<extern>"
 field MFString controllerArgs []
 field SFBool supervisor FALSE
] { Robot { translation IS translation rotation IS rotation name IS name controller IS controller
 controllerArgs IS controllerArgs supervisor IS supervisor children [
''' + '\n'.join(shapes) + '\n] } }\n')
    report = export(proto, source.parent, mesh_loader=load_mesh)
    bounds = np.array(report['bounds_m'])
    size = bounds[1]-bounds[0]
    if not np.isfinite(size).all() or np.count_nonzero(size) < 2:
        raise ValueError('Invalid bounds')
    report['visual'].update(size_m=size.tolist(),cad_format=source.suffix[1:],color_encoding='srgb')
    proto.with_suffix('.editor.json').write_text(json.dumps(report,allow_nan=False))
    source.unlink(missing_ok=True)


if __name__ == '__main__':
    convert(Path(sys.argv[1]),sys.argv[2])
