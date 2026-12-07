"""Diagnostic-only projection of archived source coordinates; not a publisher.
Use pyproj's actual EPSG transform, retaining source IDs as strings. The input is
the hash-verified historical Oxford topology, not a claim of UK tile coverage.
"""
import json
import sys
from pathlib import Path
from pyproj import Transformer
source = json.loads(Path(sys.argv[1]).read_bytes())
transform = Transformer.from_crs("EPSG:4326", "EPSG:27700", always_xy=True)
out = {}
for node in source["nodes"]:
    ident = node["id"]
    if not isinstance(ident, str) or ident in out:
        raise ValueError("invalid original node ID")
    easting, northing = transform.transform(node["lon"], node["lat"], errcheck=True)
    out[ident] = [round(easting, 3), round(northing, 3)]
Path(sys.argv[2]).write_text(json.dumps(out, separators=(",", ":")))
