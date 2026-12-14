"""Layered hardware files retain provider-relative dependencies and TF identities."""
import importlib.util
from pathlib import Path

from pxr import Sdf
import pytest


@pytest.fixture
def reader(monkeypatch):
    folder = Path(__file__).parents[1] / 'server' / 'scenes'
    monkeypatch.syspath_prepend(str(folder))
    spec = importlib.util.spec_from_file_location('live_model_test_reader', folder / 'live.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_sensor_without_a_housing_finishes_without_a_mesh_or_missing_files(reader, tmp_path):
    source = tmp_path / "source.usda"
    source.write_text('''#usda 1.0
(defaultPrim = "mount"; upAxis = "Z"; metersPerUnit = 1)
def Xform "mount" {
    def Camera "optical" {}
}
''')
    result = reader.derive_live(tmp_path)
    assert result == dict(ready=True, assets=[], frames=[], shapes=0, cameraOnly=True)
    assert not (tmp_path / "model.glb").exists()


def test_empty_geometry_still_reports_an_invalid_model(reader, tmp_path):
    (tmp_path / "source.usda").write_text('''#usda 1.0
(defaultPrim = "mount"; upAxis = "Z"; metersPerUnit = 1)
def Xform "mount" {
    def Camera "optical" {}
    def Mesh "broken" {}
}
''')
    with pytest.raises(ValueError):
        reader.derive_live(tmp_path)


def test_nested_usdc_requests_its_relative_mesh_and_uses_declared_frame(reader, tmp_path):
    (tmp_path / 'assets').mkdir()
    (tmp_path / 'source.usda').write_text('''#usda 1.0
(defaultPrim = "device"; upAxis = "Z"; metersPerUnit = 1)
def Xform "device" (prepend apiSchemas = ["DimosFramesAPI"]) {
    string dimos:namespace = "hand"
    rel dimos:frame:hand:tool = </device/body>
    def Xform "body" (prepend apiSchemas = ["PhysicsRigidBodyAPI"]) {
        def "mesh" (prepend references = @files/parts/mesh.usdc@) {}
    }
}
'''.replace('; ', '\n'))
    _, first = reader.prepare(tmp_path)
    assert [item['name'] for item in first['assets']] == ['files/parts/mesh.usdc']
    layer = Sdf.Layer.CreateAnonymous()
    layer.ImportFromString('''#usda 1.0
(defaultPrim = "mesh")
def "mesh" (prepend references = @../shape.usdc@) {}
''')
    layer.Export(str(tmp_path / 'assets' / reader.asset_key('files/parts/mesh.usdc')))
    _, second = reader.prepare(tmp_path)
    assert [item['name'] for item in second['assets']] == ['files/shape.usdc']
    shape = Sdf.Layer.CreateAnonymous()
    shape.ImportFromString('''#usda 1.0
(defaultPrim = "shape")
def Cube "shape" {
    double size = 0.05
}
''')
    shape.Export(str(tmp_path / 'assets' / reader.asset_key('files/shape.usdc')))
    result = reader.derive_live(tmp_path)
    assert result['ready'] is True
    assert result['frames'] == ['hand/tool']
    assert result['shapes'] == 1
    assert (tmp_path / 'model.glb').stat().st_size > 100
