#!/usr/bin/env python3
"""Fetch a pinned upstream SAC checkpoint and export only deterministic actor tensors."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import urllib.request
import zipfile

REPOSITORY = 'Rishikesh0523/DRL_Robotics_SAC_PPO'
COMMIT = '2aa8772cf03655660391f303cf17ddf480f1d861'
CHECKPOINT_SHA256 = '418c2878efb76be1a1c222fef310c210fb52f1e5a5f16b3a30620d0f371db37f'
ACTOR_KEYS = ['actor.latent_pi.0.weight', 'actor.latent_pi.0.bias',
              'actor.latent_pi.2.weight', 'actor.latent_pi.2.bias',
              'actor.mu.weight', 'actor.mu.bias']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    import numpy as np
    import torch
    url = f'https://raw.githubusercontent.com/{REPOSITORY}/{COMMIT}/models/sac_best.zip'
    checkpoint = urllib.request.urlopen(url, timeout=30).read(8 * 1024 * 1024)
    if hashlib.sha256(checkpoint).hexdigest() != CHECKPOINT_SHA256:
        raise ValueError('upstream checkpoint checksum mismatch')
    archive = zipfile.ZipFile(io.BytesIO(checkpoint))
    # Do not deserialize SB3's cloudpickle metadata or execute upstream code.
    state = torch.load(io.BytesIO(archive.read('policy.pth')), map_location='cpu', weights_only=True)
    tensors = {key: state[key].numpy() for key in ACTOR_KEYS}
    # Check the exact mean actor graph before exporting its deployment artifact.
    observations = np.random.default_rng(17).uniform(-2, 10, (512, 16)).astype(np.float32)
    reference = torch.from_numpy(observations)
    actual = observations.copy()
    for layer in ['actor.latent_pi.0', 'actor.latent_pi.2', 'actor.mu']:
        weight, bias = state[layer + '.weight'], state[layer + '.bias']
        reference = torch.nn.functional.linear(reference, weight, bias)
        actual = actual @ weight.numpy().T + bias.numpy()
        if layer != 'actor.mu':
            reference = reference.relu()
            actual = np.maximum(actual, 0)
    error = float(np.max(np.abs(np.tanh(actual) - reference.tanh().numpy())))
    if error >= 1e-5:
        raise ValueError(f'actor export numerical mismatch: {error}')
    args.output.mkdir(parents=True, exist_ok=True)
    model = args.output / 'actor.npz'
    np.savez(model, **tensors)
    manifest = {
        'repository': 'https://github.com/' + REPOSITORY, 'commit': COMMIT,
        'checkpoint_url': url, 'checkpoint_sha256': CHECKPOINT_SHA256,
        'actor_sha256': hashlib.sha256(model.read_bytes()).hexdigest(),
        'algorithm': 'SAC', 'sb3_version': archive.read('_stable_baselines3_version').decode(),
        'export_max_abs_error': error, 'export_test_observations': 512,
        'graph': '16 -> Linear(256) -> ReLU -> Linear(256) -> ReLU -> Linear(3) -> tanh',
        'action_scale': [.75, .75, 1.5], 'training_robot_radius_m': .17,
        'training_control_period_s': .12, 'training_steps': 280000,
        'observation': ['10 sector minimum ranges, metres', 'goal distance, metres',
                        'goal bearing, radians', 'last commanded vx, vy, omega', 'last commanded planar speed'],
        'deployment': 'Frozen deterministic mean policy; no training or ROS dependency. See Arena doc/navigation-sac.'
    }
    (args.output / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    print(json.dumps({'model': str(model), 'actor_sha256': manifest['actor_sha256']}))


if __name__ == '__main__':
    main()
