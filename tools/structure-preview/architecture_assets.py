"""Read ArchitectureCraft shape meshes from a user-supplied local JAR.

No assets are saved in this repository. Each compact face stores a texture slot
followed by indexed triangle positions in local block-centred coordinates.
"""
import json
import math
from pathlib import Path
from zipfile import ZipFile


def load_architecture(path, names=None):
    """Return a JSON-serializable mapping of model names to compact triangles."""
    prefix = "assets/architecturecraft/models/shape/"
    models = {}
    wanted = None if names is None else set(names)
    with ZipFile(Path(path)) as jar:
        entries = [info for info in jar.infolist()
                   if info.filename.startswith(prefix) and info.filename.endswith('.objson')]
        if not entries or len(entries) > 512 or sum(i.file_size for i in entries) > 16_000_000:
            raise ValueError('ArchitectureCraft 模型缺失或资源过大')
        for info in entries:
            name = info.filename[len(prefix):-len('.objson')]
            if '/' in name or name in models or info.file_size > 1_000_000:
                raise ValueError('ArchitectureCraft 模型名称重复或尺寸过大')
            if wanted is not None and name not in wanted:
                continue
            data = json.loads(jar.read(info).decode('utf-8'))
            triangles = []
            for face in data['faces']:
                slot = face['texture']
                if type(slot) is not int or not 0 <= slot <= 3:
                    raise ValueError(f'{name}: 不支持的纹理槽')
                vertices = face['vertices']
                for tri in face['triangles']:
                    if len(tri) != 3 or any(type(i) is not int or not 0 <= i < len(vertices) for i in tri):
                        raise ValueError(f'{name}: 无效的三角形索引')
                    points = [float(value) for i in tri for value in vertices[i][:3]]
                    if len(points) != 9 or not all(math.isfinite(n) and abs(n) <= 4 for n in points):
                        raise ValueError(f'{name}: 无效顶点')
                    triangles.append([*(round(n, 8) for n in points), slot])
            models[name] = triangles
    if wanted is not None and wanted.difference(models):
        raise ValueError('ArchitectureCraft 缺少模型: ' + ', '.join(sorted(wanted.difference(models))))
    return {'version': 1, 'models': models}
