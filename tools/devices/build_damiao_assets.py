#!/usr/bin/env python3
"""Rebuild the three Damiao product presentations from hash-pinned official assets.

Run with the existing .local/device-cad Python environment (OCP and NumPy).
Large STEP/PDF downloads remain in the ignored local source cache.
"""
import argparse
import hashlib
import json
from pathlib import Path
import urllib.request

ROOT = Path(__file__).resolve().parents[2]


def fetch(source, destination):
    if destination.exists():
        content = destination.read_bytes()
    else:
        request = urllib.request.Request(source['url'], headers={'User-Agent': 'GKD-Arena-device-import'})
        with urllib.request.urlopen(request, timeout=120) as response:
            content = response.read()
    if len(content) != source['bytes'] or hashlib.sha256(content).hexdigest() != source['sha256']:
        raise ValueError(f"Source changed; review manufacturer asset before importing: {source['url']}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    if not destination.exists():
        destination.write_bytes(content)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--product', choices=['dm-j4310', 'dm-j4340', 'dm-j8009p'])
    parser.add_argument('--download-only', action='store_true')
    parser.add_argument('--manuals', action='store_true', help='also cache the official PDFs locally')
    args = parser.parse_args()
    sources = json.loads(Path(__file__).with_name('damiao-sources.json').read_text())
    profiles = json.loads(Path(__file__).with_name('presentation.json').read_text())
    cache = ROOT / '.local/device-cad/sources'
    public = ROOT / 'frontend/public/assets/devices'
    public.mkdir(parents=True, exist_ok=True)
    for source in sources:
        key = source['key']
        if args.product and key != args.product:
            continue
        cad = cache / (key + '.step')
        fetch(source['cad'], cad)
        if args.manuals:
            fetch(source['manual'], cache / (key + '.pdf'))
        for asset in source['images']:
            fetch(asset, public / asset['output'])
        if args.download_only:
            print(f'{key}: official source assets verified', flush=True)
            continue
        from step_to_glb import convert
        report = convert(cad, public / (key + '.glb'), profiles[key])
        report.update(key=key, model='/assets/devices/' + key + '.glb',
                      source_page=source['product_page'], source_repository=source['repository'],
                      source_commit=source['commit'], cad_url=source['cad']['url'],
                      manual_url=source['manual']['url'],
                      material_profile_sha256=hashlib.sha256(
                          json.dumps(profiles[key], sort_keys=True).encode()).hexdigest())
        (public / (key + '.json')).write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
        print(json.dumps(report, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
