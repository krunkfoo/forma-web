#!/usr/bin/env python3
"""Precompute a small Overture building extract for OVERTURE_BUILDINGS_FILE.

Requires duckdb with its spatial extension. Run where network access is allowed.
OVERTURE_PARQUET_URI must point to a public building GeoParquet release.
"""
import argparse
import json
import os
import duckdb

parser = argparse.ArgumentParser()
parser.add_argument('--bbox', required=True, help='west,south,east,north in WGS84')
parser.add_argument('--out', required=True)
args = parser.parse_args()
west, south, east, north = map(float, args.bbox.split(','))
if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
    parser.error('invalid bbox')
uri = os.environ.get('OVERTURE_PARQUET_URI')
if not uri:
    parser.error('set OVERTURE_PARQUET_URI to the public Overture buildings GeoParquet path')
con = duckdb.connect()
con.execute('INSTALL spatial; LOAD spatial')
rows = con.execute('''
    SELECT id, ST_AsGeoJSON(ST_GeomFromWKB(geometry)) AS geom,
           height
    FROM read_parquet(?, hive_partitioning=1)
    WHERE bbox.xmin <= ? AND bbox.xmax >= ?
      AND bbox.ymin <= ? AND bbox.ymax >= ?
    LIMIT 50000
''', [uri, east, west, north, south]).fetchall()
features = []
for id_, geom, height in rows:
    geometry = json.loads(geom)
    if geometry['type'] not in ('Polygon', 'MultiPolygon'):
        continue
    features.append({'type': 'Feature', 'id': id_, 'geometry': geometry,
                     'properties': {'height': height}})
with open(args.out, 'w') as file:
    json.dump({'type': 'FeatureCollection', 'features': features}, file,
              separators=(',', ':'))
print(f'wrote {len(features)} Overture building features to {args.out}')
