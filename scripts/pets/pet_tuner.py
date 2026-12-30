#!/usr/bin/env python3
"""Local-only Field Companion pet tuner.

Run:
    python3 scripts/pets/pet_tuner.py

The server binds only to 127.0.0.1. It serves the tuner UI, renders 72x72 frames
from the current pixel rig, saves proportion profiles to shared/pet/rigs.json,
and can regenerate atlases/contact sheets/GIFs with the normal generator.
"""

from __future__ import annotations

import argparse
import base64
import io
import json
import subprocess
import sys
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import generate_pixel_pets as gen  # noqa: E402
import character_kit as kit  # noqa: E402
import tuner_studio as studio  # noqa: E402

TUNER_HTML = SCRIPT_DIR / 'pet_tuner.html'
STUDIO_HTML = SCRIPT_DIR / 'pet_studio.html'
GENERATOR = SCRIPT_DIR / 'generate_pixel_pets.py'
RIG_LABELS = {
    'width': 'Width',
    'height': 'Height',
    'stance': 'Stance width',
    'head': 'Head width',
}
RIG_DESCRIPTIONS = {
    'width': 'Narrows or widens the whole character without changing pixel size.',
    'height': 'Makes the character taller or shorter while keeping feet anchored.',
    'stance': 'Spreads or narrows the legs and feet only.',
    'head': 'Makes the head and ears wider or narrower relative to the body.',
}
RIG_ORDER = ['width', 'height', 'stance', 'head']
RIG_STEP = {'width': 0.01, 'height': 0.01, 'stance': 0.01, 'head': 0.01}
FRAME_CACHE: dict[str, dict] = {}
MAX_CACHE_ENTRIES = 240


def read_rigs() -> dict:
    return gen.load_rigs()


def write_rigs(rigs: dict) -> None:
    payload = {'schemaVersion': 1, 'species': rigs}
    tmp = gen.RIGS_PATH.with_suffix('.json.tmp')
    tmp.write_text(json.dumps(payload, indent=2) + '\n')
    tmp.replace(gen.RIGS_PATH)


def state_payload() -> dict:
    palette_data = json.loads(gen.PALETTE_PATH.read_text())
    rigs = read_rigs()
    species = {}
    order = []
    for species_id, info in gen.SPECIES_INFO.items():
        order.append(species_id)
        coats = []
        for coat_id in gen.COATS[species_id]:
            ramp = gen.COAT_RAMPS[coat_id]
            coats.append({
                'id': coat_id,
                'label': gen.COAT_LABELS[coat_id],
                'color': palette_data['colors'][ramp[2]],
                'deep': palette_data['colors'][ramp[0]],
            })
        outfits = [
            {'id': outfit_id, 'label': gen.OUTFIT_LABELS[outfit_id]}
            for outfit_id in gen.OUTFIT_ORDER
        ]
        animations = {}
        for anim in gen.ANIM_ORDER:
            frames = gen.ANIMATION_SETS[species_id][anim]
            animations[anim] = {
                'frameCount': len(frames),
                'durationsMs': [duration for duration, _pose in frames],
                'loop': anim == 'idle',
            }
        species[species_id] = {
            'id': species_id,
            'label': info['label'],
            'defaultCoat': info['defaultCoat'],
            'defaultOutfit': info['defaultOutfit'],
            'coats': coats,
            'outfits': outfits,
            'animations': animations,
            'savedRig': rigs[species_id],
            'defaultRig': gen.DEFAULT_RIGS[species_id],
        }
    return {
        'speciesOrder': order,
        'species': species,
        'rigOrder': RIG_ORDER,
        'rigLabels': RIG_LABELS,
        'rigDescriptions': RIG_DESCRIPTIONS,
        'rigBounds': {key: list(value) for key, value in gen.RIG_BOUNDS.items()},
        'rigSteps': RIG_STEP,
    }


def request_data(species_id: str, body: dict) -> dict | None:
    if species_id not in gen.SPECIES_INFO:
        return None
    species_info = gen.SPECIES_INFO[species_id]
    coat = body.get('coat', species_info['defaultCoat'])
    if coat not in gen.COATS[species_id]:
        return None
    outfit = body.get('outfit', species_info['defaultOutfit'])
    if outfit not in gen.OUTFIT_ORDER:
        return None
    anim = body.get('animation', 'idle')
    if anim not in gen.ANIM_ORDER:
        return None
    rig = gen.sanitize_rig(body.get('rig'), gen.DEFAULT_RIGS[species_id])
    return {'species': species_id, 'coat': coat, 'outfit': outfit, 'animation': anim, 'rig': rig}


def render_frames(params: dict) -> dict:
    species = params['species']
    coat = params['coat']
    outfit = params['outfit']
    anim = params['animation']
    rig = params['rig']
    canonical_rig = gen.sanitize_rig(rig, gen.DEFAULT_RIGS[species])
    cache_key = json.dumps(
        [species, coat, outfit, anim, [canonical_rig[k] for k in RIG_ORDER]],
        separators=(',', ':'),
    )
    if cache_key in FRAME_CACHE:
        return FRAME_CACHE[cache_key]

    frames = gen.ANIMATION_SETS[species][anim]
    images = []
    for index in range(len(frames)):
        image = gen.frame_image(species, coat, outfit, anim, index, canonical_rig)
        buffer = io.BytesIO()
        image.save(buffer, 'PNG', optimize=False)
        images.append('data:image/png;base64,' + base64.b64encode(buffer.getvalue()).decode('ascii'))
    result = {
        'frames': images,
        'durationsMs': [duration for duration, _pose in frames],
        'animation': anim,
        'frameCount': len(frames),
    }
    if len(FRAME_CACHE) >= MAX_CACHE_ENTRIES:
        FRAME_CACHE.pop(next(iter(FRAME_CACHE)))
    FRAME_CACHE[cache_key] = result
    return result


class TunerHandler(BaseHTTPRequestHandler):
    server_version = 'FieldCompanionTuner/1.0'

    def log_message(self, fmt, *args):  # Keep terminal output quiet but useful.
        if '/api/' in (args[0] if args else ''):
            return
        super().log_message(fmt, *args)

    def send_bytes(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, status: int, data: dict) -> None:
        self.send_bytes(
            status,
            json.dumps(data).encode('utf-8'),
            'application/json; charset=utf-8',
        )

    def read_json(self) -> dict | None:
        try:
            length = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            return None
        if length < 0 or length > 64_000:
            return None
        try:
            payload = json.loads(self.rfile.read(length).decode('utf-8') or '{}')
        except (UnicodeDecodeError, ValueError):
            return None
        return payload if isinstance(payload, dict) else None

    def do_GET(self):
        path = urlparse(self.path).path
        if path in ('/', '/index.html'):
            try:
                html = TUNER_HTML.read_text()
            except OSError:
                self.send_json(500, {'error': 'Tuner UI file is missing.'})
                return
            self.send_bytes(200, html.encode('utf-8'), 'text/html; charset=utf-8')
            return
        if path == '/api/state':
            try:
                self.send_json(200, state_payload())
            except Exception as error:  # pragma: no cover - defensive local tool
                self.send_json(500, {'error': f'Could not load state: {error}'})
            return
        if path in ('/studio', '/studio/'):
            try:
                html = STUDIO_HTML.read_text()
            except OSError:
                self.send_json(500, {'error': 'Character Studio UI file is missing.'})
                return
            self.send_bytes(200, html.encode('utf-8'), 'text/html; charset=utf-8')
            return
        if path == '/api/studio/state':
            try:
                self.send_json(200, studio.studio_state_payload())
            except Exception as error:  # pragma: no cover - defensive local tool
                self.send_json(500, {'error': f'Could not load studio state: {error}'})
            return
        self.send_json(404, {'error': 'Not found'})

    def do_POST(self):
        path = urlparse(self.path).path
        body = self.read_json()
        if body is None:
            self.send_json(400, {'error': 'Invalid JSON request.'})
            return

        if path == '/api/frames':
            species = body.get('species')
            params = request_data(species, body) if isinstance(species, str) else None
            if params is None:
                self.send_json(400, {'error': 'Invalid species, coat, outfit, or animation.'})
                return
            try:
                self.send_json(200, render_frames(params))
            except Exception as error:  # pragma: no cover - defensive local tool
                self.send_json(500, {'error': f'Could not draw frame: {error}'})
            return

        if path == '/api/studio/validate':
            character = body.get('character')
            errors = kit.validate_character_definition(
                character, allow_reserved_id=body.get('preview') is True
            )
            self.send_json(200, {'valid': not errors, 'errors': errors})
            return

        if path == '/api/studio/frames':
            character = body.get('character')
            if not isinstance(character, dict):
                self.send_json(400, {'error': 'Missing character definition.'})
                return
            try:
                self.send_json(
                    200,
                    studio.studio_frames({
                        'character': character,
                        'animation': body.get('animation', 'idle'),
                        'coat': body.get('coat'),
                        'outfit': body.get('outfit'),
                        'emotion': body.get('emotion'),
                    }),
                )
            except kit.CharacterError as error:
                self.send_json(400, {'error': str(error)})
            except Exception as error:  # pragma: no cover
                self.send_json(500, {'error': f'Could not render studio frame: {error}'})
            return

        if path == '/api/studio/save':
            character = body.get('character')
            if not isinstance(character, dict):
                self.send_json(400, {'error': 'Missing character definition.'})
                return
            try:
                saved_path = kit.save_character(character)
            except kit.CharacterError as error:
                self.send_json(422, {'error': str(error)})
            except OSError as error:
                self.send_json(500, {'error': f'Could not save character: {error}'})
            else:
                self.send_json(200, {'character': character, 'file': saved_path.name})
            return

        if path == '/api/studio/ai-edit':
            character = body.get('character')
            instruction = body.get('instruction')
            if not isinstance(character, dict):
                self.send_json(400, {'error': 'Missing character definition.'})
                return
            if not isinstance(instruction, str) or not 1 <= len(instruction.strip()) <= 2000:
                self.send_json(400, {'error': 'Describe the change in 1–2000 characters.'})
                return
            errors = kit.validate_character_definition(character, allow_reserved_id=True)
            if errors:
                self.send_json(
                    422,
                    {'error': 'Fix the character definition first: ' + '; '.join(errors[:6])},
                )
                return
            try:
                result = studio.ai_edit(character, instruction.strip())
            except RuntimeError as error:
                status = 503 if 'not configured' in str(error) else 502
                self.send_json(status, {'error': str(error)})
            except Exception as error:  # pragma: no cover
                detail = str(error).replace('\n', ' ')[:240]
                self.send_json(
                    500,
                    {'error': f'Could not apply AI edit ({type(error).__name__}: {detail}).'},
                )
            else:
                self.send_json(200, result)
            return

        if path == '/api/save':
            species = body.get('species')
            if not isinstance(species, str) or species not in gen.SPECIES_INFO:
                self.send_json(400, {'error': 'Unknown species.'})
                return
            rigs = read_rigs()
            rigs[species] = gen.sanitize_rig(body.get('rig'), gen.DEFAULT_RIGS[species])
            try:
                write_rigs(rigs)
            except OSError as error:
                self.send_json(500, {'error': f'Could not save rig: {error}'})
                return
            self.send_json(200, {'species': species, 'rig': rigs[species], 'savedRigs': rigs})
            return

        if path == '/api/regenerate':
            try:
                completed = subprocess.run(
                    [sys.executable, str(GENERATOR)],
                    cwd=str(gen.ROOT),
                    capture_output=True,
                    text=True,
                    timeout=180,
                    check=False,
                )
            except (OSError, subprocess.TimeoutExpired) as error:
                self.send_json(500, {'error': f'Could not run generator: {error}'})
                return
            if completed.returncode != 0:
                self.send_json(
                    500,
                    {'error': (completed.stderr or completed.stdout or 'Generator failed.').strip()[-2000:]},
                )
                return
            self.send_json(200, {'ok': True, 'output': completed.stdout.strip()[-2000:]})
            return

        self.send_json(404, {'error': 'Not found'})


def main() -> None:
    parser = argparse.ArgumentParser(description='Run the local Field Companion pet tuner.')
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--no-open', action='store_true')
    args = parser.parse_args()

    if not TUNER_HTML.exists():
        raise SystemExit(f'Missing tuner UI: {TUNER_HTML}')
    server = ThreadingHTTPServer(('127.0.0.1', args.port), TunerHandler)
    url = f'http://127.0.0.1:{server.server_port}/'
    print(f'Field Companion pet tuner running at {url}')
    print('Press Ctrl+C to stop. Local only; nothing is deployed.')
    if not args.no_open:
        try:
            webbrowser.open(url)
        except Exception:
            pass
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\nStopping tuner.')
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
