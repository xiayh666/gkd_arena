import contextlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
import numpy as np
from upload_cad import convert, FACET


class CadTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def project(self, source, unit):
        with contextlib.redirect_stdout(io.StringIO()):
            convert(source, unit)
        data = json.loads((self.root / 'Imported.editor.json').read_text())
        self.assertTrue((self.root / Path(data['visual']['url']).name).is_file())
        return data['visual']

    def test_binary_stl_cm(self):
        path = self.root / 'input.stl'
        mesh = np.zeros(1, FACET)
        mesh['xyz'][0] = [[0,0,0],[10,0,0],[0,20,0]]
        path.write_bytes(bytes(80) + (1).to_bytes(4, 'little') + mesh.tobytes())
        visual = self.project(path, 'cm')
        np.testing.assert_allclose(visual['size_m'], [.1,.2,0])
        self.assertEqual(visual['nodes'], ['Part_1'])

    def test_invalid_geometry(self):
        path = self.root / 'input.stl'
        path.write_bytes(bytes(80) + (1).to_bytes(4, 'little') + bytes(50))
        with self.assertRaises(ValueError):
            self.project(path, 'm')

    @unittest.skipUnless(importlib.util.find_spec('OCP'), 'requires CAD environment')
    def test_step_solids(self):
        from OCP.STEPControl import STEPControl_Writer, STEPControl_AsIs
        from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
        from OCP.gp import gp_Pnt
        path = self.root / 'input.step'
        writer = STEPControl_Writer()
        for x in (0,200):
            writer.Transfer(BRepPrimAPI_MakeBox(gp_Pnt(x,0,0),100,200,300).Shape(), STEPControl_AsIs)
        writer.Write(str(path))
        visual = self.project(path,'mm')
        self.assertEqual(visual['nodes'],['Part_1','Part_2'])
        np.testing.assert_allclose(visual['size_m'],[.3,.2,.3])
