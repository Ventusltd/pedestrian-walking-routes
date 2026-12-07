"""Independently verify A03's exact bounded candidate and prepare a diagnostic.

No source refresh, release, new Parquet converter or geographical publication.
Use the original four ZIP members, exact hashes and existing DuckDB 1.3.2
readback. Never label this source as a complete physical tile.
"""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile
from pyproj import Transformer

ARCHIVE_SHA = "3b2f58857508ebd35b7ada1c67cfa314ee7d59a146ac03c06c1b39f4c884d37e"
PINS = {
    "manifest.json": "f17e5e5a72373f84859d5d174923608a5e03ffbb6f767df8bd1fe2f9fb14b07a",
    "topology.json": "1fd0445449f70a8d2fbd2882c6678b7042bfc59141d93896446da3512c0eb425",
    "local-252-88.parquet": "e244a3ffe616ea706bbf7b2247131712aafbf94c5b788c4ef96b65fc12ae6d89",
}
COUNTS = {"nodes": 5682, "ways": 1577, "relations": 9}
KINDS = tuple(COUNTS)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def verify(archive, output, *, read_parquet):
    raw = archive.read_bytes()
    require(len(raw) == 311260 and digest(raw) == ARCHIVE_SHA, "archive pin mismatch")
    with ZipFile(archive) as package:
        names = package.namelist()
        require(len(names) == len(set(names)) and set(names) == set(PINS) | {"SHA256SUMS"},
                "unexpected archive member")
        members = {}
        for name, expected in PINS.items():
            info = package.getinfo(name)
            require(info.file_size <= 2 * 1024 * 1024, "member budget exceeded")
            data = package.read(info)
            require(digest(data) == expected, "member digest mismatch " + name)
            members[name] = data
        checksums = package.read("SHA256SUMS").decode("ascii").splitlines()
        require({name: checksum for checksum, name in (line.split() for line in checksums)} == PINS,
                "archive checksum ledger mismatch")
    manifest = json.loads(members["manifest.json"])
    source = json.loads(members["topology.json"])
    require(manifest["coverage"] == "partial-source-candidate-not-complete", "unexpected coverage classification")
    require(manifest["url"] is None, "unexpected public delivery claim")
    require(manifest["counts"] == COUNTS and {k: len(v) for k, v in source.items()} == COUNTS,
            "source count mismatch")
    require(manifest["tile_i"] == 252 and manifest["tile_j"] == 88 and
            manifest["bounds_projected"] == [516096, 180224, 518144, 182272] and
            manifest["crs"] == "EPSG:27700" and manifest["pitch_m"] == 2048 and
            manifest["origin"] == [0, 0], "physical grid mismatch")
    require(manifest["parquet"]["sha256"] == PINS["local-252-88.parquet"] and
            manifest["parquet"]["source_sha256"] == PINS["topology.json"] and
            manifest["parquet"]["bytes"] == 184433, "manifest file pin mismatch")
    index = {kind: {r["id"]: r for r in source[kind]} for kind in KINDS}
    for kind in KINDS:
        require(len(index[kind]) == COUNTS[kind] and all(isinstance(k, str) and k.isdigit()
                and not k.startswith("0") for k in index[kind]), "invalid original IDs")
    primary = set(manifest["primary_way_ids"])
    dependencies = set(manifest["dependency_way_ids"])
    require(len(primary) == 1572 and len(dependencies) == 5 and not primary & dependencies
            and primary | dependencies == set(index["ways"]), "way role inventory mismatch")
    for way in source["ways"]:
        require(len(way["nodes"]) >= 2 and all(n in index["nodes"] for n in way["nodes"]),
                "incomplete original way " + way["id"])
    for relation in source["relations"]:
        for member in relation["members"]:
            require(member["ref"] in index[member["type"] + "s"], "missing relation member")
    output.mkdir(parents=True, exist_ok=False)
    for name, data in members.items():
        (output / name).write_bytes(data)
    projected = {}
    transformer = Transformer.from_crs("EPSG:4326", "EPSG:27700", always_xy=True)
    for node in source["nodes"]:
        x, y = transformer.transform(node["lon"], node["lat"], errcheck=True)
        projected[node["id"]] = [round(x, 3), round(y, 3)]
    (output / "projected.json").write_text(json.dumps(projected, separators=(",", ":")))
    proof = {"archiveSha256": ARCHIVE_SHA, "pins": PINS, "counts": COUNTS,
             "primaryWays": len(primary), "dependencyWays": len(dependencies),
             "coverage": manifest["coverage"], "sourceClosure": True,
             "parquetReadback": False, "classification": "bounded real-source diagnostic"}
    if read_parquet:
        import duckdb
        require(duckdb.__version__ == "1.3.2", "wrong DuckDB version")
        with duckdb.connect() as db:
            rows = db.execute(
                "SELECT record_type,osm_id,source_ordinal,tile_i,tile_j,record_json "
                "FROM read_parquet(?,hive_partitioning=false) ORDER BY record_type,source_ordinal",
                [str(output / "local-252-88.parquet")]).fetchall()
            codec = db.execute("SELECT DISTINCT compression FROM parquet_metadata(?)",
                               [str(output / "local-252-88.parquet")]).fetchall()
        require(codec == [("ZSTD",)] and len(rows) == sum(COUNTS.values()), "Parquet codec/count")
        decoded = []
        for kind, ident, ordinal, i, j, record_json in rows:
            require(kind in KINDS and i == 252 and j == 88 and
                    0 <= ordinal < COUNTS[kind], "bad row identity")
            record = json.loads(record_json)
            require(record == source[kind][ordinal] and record["id"] == ident,
                    "full original row mismatch")
            decoded.append({"record_type": kind, "osm_id": ident, "source_ordinal": ordinal,
                            "tile_i": i, "tile_j": j, "record_json": record_json})
        require(len({(r["record_type"], r["source_ordinal"]) for r in decoded}) == len(decoded),
                "duplicate ordinal")
        (output / "rows.json").write_text(json.dumps(decoded, separators=(",", ":")))
        proof["parquetReadback"] = True
    (output / "proof.json").write_text(json.dumps(proof, indent=2) + "\n")
    print("A05_LONDON_SOURCE " + json.dumps(proof, separators=(",", ":")))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--read-parquet", action="store_true")
    args = parser.parse_args()
    verify(args.archive, args.output, read_parquet=args.read_parquet)
