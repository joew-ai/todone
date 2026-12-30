"""Declarative character kit for Field Companion.

A declarative pet is a JSON document made of:
  - named numeric parameters (manual sliders, incl. width/height/stance/head),
  - palette slots + coat color overrides,
  - outfits + conditioned shape layers,
  - emotions + conditioned face shapes,
  - ordered pixel shapes (polygon / ellipse / line / rect) with safe math expressions,
  - frame-by-frame idle/greet/dance animations with whole-pixel part offsets.

The same definition is rendered by the local studio and baked into a pack by the generator.
No Python code changes are needed to add a new animal.
"""

from __future__ import annotations

import ast
import json
import re
from pathlib import Path

from pixel_core import H, PALETTE, RIG_BOUNDS, W, Sprite, sanitize_rig

CHARACTERS_DIR = Path(__file__).resolve().parents[2] / 'shared' / 'pet' / 'characters'
RESERVED_IDS = {'fox', 'kaiju', 'cat', 'dog', 'bison'}
ID_PATTERN = re.compile(r'^[a-z0-9][a-z0-9-]{1,40}$')
PARAM_PATTERN = re.compile(r'^[a-z][a-z0-9_]{0,31}$')
SLOT_PATTERN = re.compile(r'^[a-z][a-z0-9_]{0,40}$')
HEX_PATTERN = re.compile(r'^#[0-9a-fA-F]{6}$')
REQUIRED_RIG_PARAMS = ('width', 'height', 'stance', 'head')
REQUIRED_ANIMATIONS = ('idle', 'greet', 'dance')
ALLOWED_PARTS = {'body', 'head', 'tail', 'arm_l', 'arm_r', 'leg_l', 'leg_r', 'extra'}
ALLOWED_TYPES = {'poly', 'ellipse', 'line', 'rect'}
ALLOWED_OUTLINES = {'selective', 'dark', 'none'}
MAX_CUSTOM_COLORS = 48
MAX_FRAMES = 6
DEFAULT_EMOTION = 'neutral'
DEFAULT_OUTFIT = 'none'
DEFAULT_DURATIONS = {
    'idle': [520, 220, 460, 160],
    'greet': [180, 180, 180, 220],
    'dance': [120, 110, 140, 120, 120, 220],
}


class CharacterError(ValueError):
    """Validation or render error for a declarative character."""


# --- Safe expression evaluator (arithmetic + parameter names only) -------------

_ALLOWED_BINOPS = {
    ast.Add: lambda a, b: a + b,
    ast.Sub: lambda a, b: a - b,
    ast.Mult: lambda a, b: a * b,
    ast.Div: lambda a, b: a / b,
}
_ALLOWED_UNARY = {ast.UAdd: lambda a: a, ast.USub: lambda a: -a}
_ALLOWED_FUNCS = {
    'min': min,
    'max': max,
    'abs': abs,
    'round': round,
    'clamp': lambda value, low, high: max(low, min(high, value)),
}


def expression_names(expression) -> set[str]:
    if isinstance(expression, (int, float)) and not isinstance(expression, bool):
        return set()
    if not isinstance(expression, str):
        raise CharacterError('Coordinate expressions must be numbers or arithmetic strings.')
    try:
        tree = ast.parse(expression, mode='eval')
    except SyntaxError as error:
        raise CharacterError(f'Invalid expression: {expression}') from error
    names: set[str] = set()

    def visit(node):
        if isinstance(node, ast.Expression):
            visit(node.body)
        elif isinstance(node, ast.Constant):
            if not isinstance(node.value, (int, float)) or isinstance(node.value, bool):
                raise CharacterError(f'Only numeric constants are allowed: {expression}')
        elif isinstance(node, ast.Name):
            names.add(node.id)
        elif isinstance(node, ast.BinOp) and type(node.op) in _ALLOWED_BINOPS:
            visit(node.left)
            visit(node.right)
        elif isinstance(node, ast.UnaryOp) and type(node.op) in _ALLOWED_UNARY:
            visit(node.operand)
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            if node.func.id not in _ALLOWED_FUNCS or node.keywords:
                raise CharacterError(f'Unknown function in expression: {expression}')
            for arg in node.args:
                visit(arg)
        else:
            raise CharacterError(f'Unsupported expression: {expression}')

    visit(tree)
    return names


def evaluate_expression(expression, context: dict[str, float]) -> float:
    if isinstance(expression, (int, float)) and not isinstance(expression, bool):
        return float(expression)
    if not isinstance(expression, str):
        raise CharacterError('Expression must be numeric or a string.')
    try:
        tree = ast.parse(expression, mode='eval')
    except SyntaxError as error:
        raise CharacterError(f'Invalid expression: {expression}') from error

    def visit(node):
        if isinstance(node, ast.Expression):
            return visit(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
            return float(node.value)
        if isinstance(node, ast.Name):
            if node.id not in context:
                raise CharacterError(f'Unknown parameter in expression: {node.id}')
            return float(context[node.id])
        if isinstance(node, ast.BinOp) and type(node.op) in _ALLOWED_BINOPS:
            return _ALLOWED_BINOPS[type(node.op)](visit(node.left), visit(node.right))
        if isinstance(node, ast.UnaryOp) and type(node.op) in _ALLOWED_UNARY:
            return _ALLOWED_UNARY[type(node.op)](visit(node.operand))
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            function = _ALLOWED_FUNCS.get(node.func.id)
            if function is None:
                raise CharacterError(f'Unknown function: {node.func.id}')
            return float(function(*(visit(arg) for arg in node.args)))
        raise CharacterError(f'Unsupported expression: {expression}')

    return float(visit(tree))


# --- Validation ---------------------------------------------------------------

def _is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _validate_slot(slot, where: str, errors: list[str]) -> None:
    if not isinstance(slot, str) or not SLOT_PATTERN.match(slot):
        errors.append(f'{where}: invalid palette slot name {slot!r}.')


def _validate_color_map(mapping, where: str, errors: list[str]) -> None:
    if not isinstance(mapping, dict):
        errors.append(f'{where}: must be an object of slot -> #rrggbb.')
        return
    for slot, value in mapping.items():
        _validate_slot(slot, where, errors)
        if not isinstance(value, str) or not HEX_PATTERN.match(value):
            errors.append(f'{where}.{slot}: expected a #rrggbb color.')


def validate_character_definition(character, *, allow_reserved_id: bool = False) -> list[str]:
    errors: list[str] = []
    if not isinstance(character, dict):
        return ['Character definition must be a JSON object.']
    if character.get('schemaVersion') != 1:
        errors.append('schemaVersion must be 1.')

    character_id = character.get('id')
    if not isinstance(character_id, str) or not ID_PATTERN.match(character_id):
        errors.append('id must be lowercase letters, numbers, and hyphens (2–41 chars).')
    elif not allow_reserved_id and character_id in RESERVED_IDS:
        errors.append(f'id "{character_id}" is reserved for a starter pack.')

    for field in ('label', 'defaultName'):
        value = character.get(field)
        if not isinstance(value, str) or not value.strip():
            errors.append(f'{field} must be a non-empty string.')

    greetings = character.get('greetings')
    if not isinstance(greetings, list) or not 1 <= len(greetings) <= 24:
        errors.append('greetings must be a list of 1–24 short strings.')
    else:
        for index, line in enumerate(greetings):
            if not isinstance(line, str) or not 1 <= len(line.strip()) <= 120:
                errors.append(f'greetings[{index}] must be 1–120 characters.')

    parameters = character.get('parameters')
    param_names: set[str] = set()
    if not isinstance(parameters, dict) or not 1 <= len(parameters) <= 32:
        errors.append('parameters must be an object with 1–32 entries.')
        parameters = {}
    else:
        for name, spec in parameters.items():
            if not isinstance(name, str) or not PARAM_PATTERN.match(name):
                errors.append(f'parameter "{name}" must be lowercase snake_case.')
                continue
            param_names.add(name)
            if not isinstance(spec, dict):
                errors.append(f'parameters.{name} must be an object.')
                continue
            for key in ('value', 'min', 'max', 'step'):
                if not _is_number(spec.get(key)):
                    errors.append(f'parameters.{name}.{key} must be a number.')
            if all(_is_number(spec.get(key)) for key in ('value', 'min', 'max', 'step')):
                if spec['min'] >= spec['max']:
                    errors.append(f'parameters.{name}: min must be less than max.')
                if spec['step'] <= 0:
                    errors.append(f'parameters.{name}: step must be positive.')
                if not spec['min'] <= spec['value'] <= spec['max']:
                    errors.append(f'parameters.{name}: value must be within min..max.')
        for required in REQUIRED_RIG_PARAMS:
            if required not in param_names:
                errors.append(f'parameters must include the required rig parameter "{required}".')
            elif isinstance(parameters.get(required), dict):
                spec = parameters[required]
                low, high = RIG_BOUNDS[required]
                if _is_number(spec.get('min')) and spec['min'] < low - 0.001:
                    errors.append(f'parameters.{required}.min cannot be below {low}.')
                if _is_number(spec.get('max')) and spec['max'] > high + 0.001:
                    errors.append(f'parameters.{required}.max cannot be above {high}.')
    _validate_color_map(character.get('palette', {}), 'palette', errors)

    coats = character.get('coats')
    if not isinstance(coats, list) or not 1 <= len(coats) <= 4:
        errors.append('coats must be a list of 1–4 coat definitions.')
        coats = []
    else:
        seen_coats = set()
        for index, coat in enumerate(coats):
            if not isinstance(coat, dict):
                errors.append(f'coats[{index}] must be an object.')
                continue
            coat_id = coat.get('id')
            if not isinstance(coat_id, str) or not ID_PATTERN.match(coat_id):
                errors.append(f'coats[{index}].id is invalid.')
            elif coat_id in seen_coats:
                errors.append(f'Duplicate coat id: {coat_id}')
            seen_coats.add(coat_id)
            if not isinstance(coat.get('label'), str) or not coat['label'].strip():
                errors.append(f'coats[{index}].label is required.')
            _validate_color_map(coat.get('colors', {}), f'coats[{index}].colors', errors)

    outfits = character.get('outfits')
    outfit_ids: set[str] = set()
    if not isinstance(outfits, list) or not 1 <= len(outfits) <= 6:
        errors.append('outfits must be a list of 1–6 outfit definitions.')
        outfits = []
    else:
        for index, outfit in enumerate(outfits):
            if not isinstance(outfit, dict):
                errors.append(f'outfits[{index}] must be an object.')
                continue
            outfit_id = outfit.get('id')
            if not isinstance(outfit_id, str) or not SLOT_PATTERN.match(outfit_id):
                errors.append(f'outfits[{index}].id is invalid.')
            elif outfit_id in outfit_ids:
                errors.append(f'Duplicate outfit id: {outfit_id}')
            else:
                outfit_ids.add(outfit_id)
            if not isinstance(outfit.get('label'), str) or not outfit['label'].strip():
                errors.append(f'outfits[{index}].label is required.')
    default_outfit = character.get('defaultOutfit', DEFAULT_OUTFIT)
    if outfits and default_outfit not in outfit_ids:
        errors.append('defaultOutfit must exist in outfits.')

    emotions = character.get('emotions')
    emotion_ids: set[str] = set()
    if not isinstance(emotions, list) or not 1 <= len(emotions) <= 8:
        errors.append('emotions must be a list of 1–8 emotion definitions.')
        emotions = []
    else:
        for index, emotion in enumerate(emotions):
            if not isinstance(emotion, dict):
                errors.append(f'emotions[{index}] must be an object.')
                continue
            emotion_id = emotion.get('id')
            if not isinstance(emotion_id, str) or not SLOT_PATTERN.match(emotion_id):
                errors.append(f'emotions[{index}].id is invalid.')
            elif emotion_id in emotion_ids:
                errors.append(f'Duplicate emotion id: {emotion_id}')
            else:
                emotion_ids.add(emotion_id)
            if not isinstance(emotion.get('label'), str) or not emotion['label'].strip():
                errors.append(f'emotions[{index}].label is required.')
    if emotion_ids and DEFAULT_EMOTION not in emotion_ids:
        errors.append('emotions must include "neutral".')

    # Resolve available palette slots: global + character palette + each coat's overrides.
    base_slots = set(PALETTE) | set(character.get('palette', {}) if isinstance(character.get('palette'), dict) else {})
    for coat in coats:
        if isinstance(coat, dict) and isinstance(coat.get('colors'), dict):
            base_slots |= set(coat['colors'])
    allowed_names = param_names | set(_ALLOWED_FUNCS)

    shapes = character.get('shapes')
    if not isinstance(shapes, list) or not 1 <= len(shapes) <= 240:
        errors.append('shapes must be a list of 1–240 shape definitions.')
        shapes = []
    else:
        for index, shape in enumerate(shapes):
            where = f'shapes[{index}]'
            if not isinstance(shape, dict):
                errors.append(f'{where} must be an object.')
                continue
            shape_type = shape.get('type')
            if shape_type not in ALLOWED_TYPES:
                errors.append(f'{where}.type must be one of {sorted(ALLOWED_TYPES)}.')
            fill = shape.get('fill')
            if not isinstance(fill, str) or fill not in base_slots:
                errors.append(f'{where}.fill "{fill}" is not defined by the global palette, character palette, or coats.')
            outline = shape.get('outline', 'selective')
            if outline not in ALLOWED_OUTLINES:
                errors.append(f'{where}.outline must be selective, dark, or none.')
            part = shape.get('part')
            if part is not None and part not in ALLOWED_PARTS:
                errors.append(f'{where}.part "{part}" is not a known part.')
            when = shape.get('when', {})
            if when is not None:
                if not isinstance(when, dict):
                    errors.append(f'{where}.when must be an object.')
                else:
                    if 'outfit' in when:
                        values = when['outfit'] if isinstance(when['outfit'], list) else [when['outfit']]
                        for value in values:
                            if value not in outfit_ids and value != 'none':
                                errors.append(f'{where}.when.outfit references unknown outfit "{value}".')
                    if 'emotion' in when:
                        values = when['emotion'] if isinstance(when['emotion'], list) else [when['emotion']]
                        for value in values:
                            if value not in emotion_ids:
                                errors.append(f'{where}.when.emotion references unknown emotion "{value}".')
                    if 'blink' in when and not isinstance(when['blink'], bool):
                        errors.append(f'{where}.when.blink must be true or false.')
            coords_errors = _validate_shape_coords(shape, allowed_names)
            for error in coords_errors:
                errors.append(f'{where}: {error}')

    animations = character.get('animations')
    if not isinstance(animations, dict):
        errors.append('animations must define idle, greet, and dance.')
        animations = {}
    for anim in REQUIRED_ANIMATIONS:
        if anim not in animations:
            errors.append(f'animations.{anim} is required.')
            continue
        definition = animations[anim]
        if not isinstance(definition, dict):
            errors.append(f'animations.{anim} must be an object.')
            continue
        if not isinstance(definition.get('loop'), bool):
            errors.append(f'animations.{anim}.loop must be true or false.')
        frames = definition.get('frames')
        if not isinstance(frames, list) or not 1 <= len(frames) <= MAX_FRAMES:
            errors.append(f'animations.{anim}.frames must contain 1–{MAX_FRAMES} frames.')
            continue
        for index, frame in enumerate(frames):
            where = f'animations.{anim}.frames[{index}]'
            if not isinstance(frame, dict):
                errors.append(f'{where} must be an object.')
                continue
            duration = frame.get('durationMs')
            if not _is_number(duration) or not 60 <= duration <= 3000:
                errors.append(f'{where}.durationMs must be 60–3000.')
            emotion = frame.get('emotion', DEFAULT_EMOTION)
            if emotion not in emotion_ids:
                errors.append(f'{where}.emotion references unknown emotion "{emotion}".')
            if 'blink' in frame and not isinstance(frame['blink'], bool):
                errors.append(f'{where}.blink must be true or false.')
            for key in ('offset',):
                if key in frame:
                    value = frame[key]
                    if not isinstance(value, list) or len(value) != 2 or not all(_is_number(v) for v in value):
                        errors.append(f'{where}.{key} must be [dx, dy] numbers.')
            parts = frame.get('parts', {})
            if not isinstance(parts, dict):
                errors.append(f'{where}.parts must be an object.')
            else:
                for part_name, value in parts.items():
                    if part_name not in ALLOWED_PARTS - {'extra'}:
                        errors.append(f'{where}.parts has unknown part "{part_name}".')
                    if not isinstance(value, list) or len(value) != 2 or not all(_is_number(v) for v in value):
                        errors.append(f'{where}.parts.{part_name} must be [dx, dy] numbers.')

    return errors


def _validate_shape_coords(shape, allowed_names):
    errors = []
    shape_type = shape.get('type')
    if shape_type == 'ellipse':
        bbox = shape.get('bbox')
        if not isinstance(bbox, list) or len(bbox) != 4:
            errors.append('ellipse requires bbox [x0, y0, x1, y1].')
        else:
            for index, value in enumerate(bbox):
                errors.extend(_validate_expr(value, allowed_names, f'bbox[{index}]'))
    elif shape_type in ('poly', 'line'):
        points = shape.get('points')
        minimum = 3 if shape_type == 'poly' else 2
        if not isinstance(points, list) or len(points) < minimum:
            errors.append(f'{shape_type} requires at least {minimum} points.')
        else:
            for pindex, point in enumerate(points):
                if not isinstance(point, list) or len(point) != 2:
                    errors.append(f'points[{pindex}] must be [x, y].')
                    continue
                for cindex, value in enumerate(point):
                    errors.extend(_validate_expr(value, allowed_names, f'points[{pindex}][{cindex}]'))
    elif shape_type == 'rect':
        for key in ('x0', 'y0', 'x1', 'y1'):
            errors.extend(_validate_expr(shape.get(key), allowed_names, key))
    return errors


def _validate_expr(value, allowed_names, label):
    if _is_number(value):
        return []
    if not isinstance(value, str):
        return [f'{label} must be a number or an expression string.']
    try:
        names = expression_names(value)
    except CharacterError as error:
        return [f'{label}: {error}']
    unknown = sorted(name for name in names if name not in allowed_names)
    if unknown:
        return [f'{label} references unknown parameters: {", ".join(unknown)}.']
    return []


# --- Loading / saving ---------------------------------------------------------

def load_character(path: Path) -> dict:
    data = json.loads(path.read_text())
    errors = validate_character_definition(data)
    if errors:
        raise CharacterError('; '.join(errors))
    return data


def load_characters(directory: Path = CHARACTERS_DIR):
    characters: dict[str, dict] = {}
    errors: list[dict] = []
    if not directory.exists():
        return characters, errors
    for path in sorted(directory.glob('*.json')):
        if path.name.startswith('_'):
            continue
        try:
            character = load_character(path)
            characters[character['id']] = character
        except (OSError, ValueError, json.JSONDecodeError) as error:
            errors.append({'file': path.name, 'error': str(error)})
    return characters, errors


def save_character(character: dict, directory: Path = CHARACTERS_DIR) -> Path:
    errors = validate_character_definition(character)
    if errors:
        raise CharacterError('; '.join(errors))
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"{character['id']}.json"
    tmp = path.with_suffix('.json.tmp')
    tmp.write_text(json.dumps(character, indent=2) + '\n')
    tmp.replace(path)
    return path


def default_template() -> dict:
    path = CHARACTERS_DIR / '_template.json'
    return json.loads(path.read_text())


# --- Rendering ----------------------------------------------------------------

def parameter_values(character: dict) -> dict[str, float]:
    return {
        name: float(spec.get('value', 0))
        for name, spec in character.get('parameters', {}).items()
        if isinstance(spec, dict)
    }


def resolved_palette(character: dict, coat_id: str | None = None) -> dict[str, str]:
    colors = dict(PALETTE)
    colors.update(character.get('palette', {}))
    coast = character.get('coats', [])
    if coast:
        target_id = coat_id or coast[0]['id']
        coat = next((item for item in coast if item.get('id') == target_id), coast[0])
        colors.update(coat.get('colors', {}))
    return colors


def _condition_matches(shape: dict, outfit: str, emotion: str, blink: bool) -> bool:
    when = shape.get('when')
    if not when:
        return True
    if 'outfit' in when:
        allowed = when['outfit'] if isinstance(when['outfit'], list) else [when['outfit']]
        if outfit not in allowed:
            return False
    if 'emotion' in when:
        allowed = when['emotion'] if isinstance(when['emotion'], list) else [when['emotion']]
        if emotion not in allowed:
            return False
    if 'blink' in when and bool(when['blink']) != bool(blink):
        return False
    return True


def _evaluate_point(point, context, dx, dy):
    return (
        evaluate_expression(point[0], context) + dx,
        evaluate_expression(point[1], context) + dy,
    )


def render_frame(
    character: dict,
    animation: str,
    frame_index: int,
    *,
    coat_id: str | None = None,
    outfit_id: str | None = None,
    emotion_override: str | None = None,
):
    errors = validate_character_definition(character, allow_reserved_id=True)
    if errors:
        raise CharacterError('; '.join(errors))
    if animation not in character.get('animations', {}):
        raise CharacterError(f'Unknown animation: {animation}')
    frames = character['animations'][animation]['frames']
    if not isinstance(frame_index, int) or not 0 <= frame_index < len(frames):
        raise CharacterError('Frame index is out of range.')

    frame = frames[frame_index]
    params = parameter_values(character)
    rig = sanitize_rig({key: params.get(key, 1.0) for key in REQUIRED_RIG_PARAMS})
    sprite = Sprite(rig=rig)

    outfit = outfit_id or character.get('defaultOutfit', DEFAULT_OUTFIT)
    if outfit not in {item['id'] for item in character.get('outfits', [])}:
        outfit = character.get('outfits', [{}])[0].get('id', DEFAULT_OUTFIT)
    emotion = emotion_override or frame.get('emotion', DEFAULT_EMOTION)
    blink = bool(frame.get('blink', False))
    global_dx, global_dy = frame.get('offset', [0, 0])
    part_offsets = frame.get('parts', {})
    context = dict(params)

    for shape in character.get('shapes', []):
        if not _condition_matches(shape, outfit, emotion, blink):
            continue
        part = shape.get('part')
        part_dx, part_dy = part_offsets.get(part, [0, 0]) if part else (0, 0)
        dx = global_dx + part_dx
        dy = global_dy + part_dy
        fill = shape['fill']
        outline = shape.get('outline', 'selective')
        shape_type = shape['type']

        if shape_type == 'ellipse':
            bbox = [evaluate_expression(value, context) for value in shape['bbox']]
            bbox = [bbox[0] + dx, bbox[1] + dy, bbox[2] + dx, bbox[3] + dy]
            if outline == 'none':
                sprite.detail_ellipse(bbox, fill)
            else:
                sprite.ellipse(bbox, fill, outline=outline)
        elif shape_type == 'poly':
            points = [_evaluate_point(point, context, dx, dy) for point in shape['points']]
            if outline == 'none':
                sprite.detail_poly(points, fill)
            else:
                sprite.poly(points, fill, outline=outline)
        elif shape_type == 'line':
            points = [_evaluate_point(point, context, dx, dy) for point in shape['points']]
            sprite.line(points, fill)
        elif shape_type == 'rect':
            x0 = evaluate_expression(shape['x0'], context) + dx
            y0 = evaluate_expression(shape['y0'], context) + dy
            x1 = evaluate_expression(shape['x1'], context) + dx
            y1 = evaluate_expression(shape['y1'], context) + dy
            if outline == 'none':
                sprite.detail_rect(x0, y0, x1, y1, fill)
            else:
                sprite.poly([(x0, y0), (x1 + 1, y0), (x1 + 1, y1 + 1), (x0, y1 + 1)], fill, outline=outline)
        else:
            raise CharacterError(f'Unsupported shape type: {shape_type}')

    colors = resolved_palette(character, coat_id)
    return sprite.to_image_palette(colors)


def character_crops(character: dict) -> dict:
    """Compute square head crops for avatars/cards from the idle head-part shapes."""
    params = parameter_values(character)
    rig = sanitize_rig({key: params.get(key, 1.0) for key in REQUIRED_RIG_PARAMS})
    sprite = Sprite(rig=rig)
    frame = character['animations']['idle']['frames'][0]
    outfit = character.get('defaultOutfit', DEFAULT_OUTFIT)
    emotion = frame.get('emotion', DEFAULT_EMOTION)
    blink = bool(frame.get('blink', False))
    global_dx, global_dy = frame.get('offset', [0, 0])
    part_offsets = frame.get('parts', {})
    points = []
    for shape in character.get('shapes', []):
        if shape.get('part') != 'head':
            continue
        if not _condition_matches(shape, outfit, emotion, blink):
            continue
        part_dx, part_dy = part_offsets.get('head', [0, 0])
        dx = global_dx + part_dx
        dy = global_dy + part_dy

        def add_point(x, y):
            px, py = sprite.transform(x + dx, y + dy)
            points.append((px, py))

        shape_type = shape.get('type')
        if shape_type == 'ellipse':
            x0, y0, x1, y1 = [evaluate_expression(v, params) for v in shape['bbox']]
            for px, py in ((x0, y0), (x1, y0), (x0, y1), (x1, y1)):
                add_point(px, py)
        elif shape_type in ('poly', 'line'):
            for point in shape['points']:
                add_point(evaluate_expression(point[0], params), evaluate_expression(point[1], params))
        elif shape_type == 'rect':
            x0 = evaluate_expression(shape['x0'], params)
            y0 = evaluate_expression(shape['y0'], params)
            x1 = evaluate_expression(shape['x1'], params)
            y1 = evaluate_expression(shape['y1'], params)
            for px, py in ((x0, y0), (x1, y0), (x0, y1), (x1, y1)):
                add_point(px, py)
    if points:
        min_x = min(p[0] for p in points)
        max_x = max(p[0] for p in points)
        min_y = min(p[1] for p in points)
        max_y = max(p[1] for p in points)
        center_x = (min_x + max_x) / 2
        center_y = (min_y + max_y) / 2
    else:
        center_x, center_y = W / 2, H / 3

    def square(size: int):
        x = max(0, min(W - size, int(round(center_x - size / 2))))
        y = max(0, min(H - size, int(round(center_y - size / 2))))
        return {'x': x, 'y': y, 'size': size}

    return {'portraitCrop': square(36), 'thumbCrop': square(40)}


def animation_durations(character: dict, animation: str) -> list[int]:
    return [int(frame['durationMs']) for frame in character['animations'][animation]['frames']]


def export_character_pack(character: dict, packs_dir: Path) -> dict:
    """Bake a declarative character into the same atlas/manifest shape as starter packs."""
    from PIL import Image  # local import keeps module import light for tuner state

    errors = validate_character_definition(character)
    if errors:
        raise CharacterError('; '.join(errors))
    character_id = character['id']
    columns = MAX_FRAMES
    rows_per_variant = 3
    coats = character['coats']
    outfits = character['outfits']
    rows = len(coats) * len(outfits) * rows_per_variant
    atlas = Image.new('RGBA', (columns * W, rows * H), (0, 0, 0, 0))
    variants = []
    variant_index = 0
    frame_count = 0
    for coat in coats:
        for outfit in outfits:
            base_row = variant_index * rows_per_variant
            variant_entry = {
                'coat': coat['id'],
                'outfit': outfit['id'],
                'animations': {},
            }
            for anim_index, anim in enumerate(REQUIRED_ANIMATIONS):
                frames = character['animations'][anim]['frames']
                row = base_row + anim_index
                frame_entries = []
                for index, frame in enumerate(frames):
                    img = render_frame(
                        character,
                        anim,
                        index,
                        coat_id=coat['id'],
                        outfit_id=outfit['id'],
                    )
                    px = img.load()
                    for y in range(H):
                        for x in range(W):
                            r, g, b, a = px[x, y]
                            if a not in (0, 255):
                                raise CharacterError(f'{character_id}: partial alpha at {x},{y}.')
                    atlas.paste(img, (index * W, row * H))
                    frame_entries.append({
                        'x': index * W,
                        'y': row * H,
                        'width': W,
                        'height': H,
                        'durationMs': int(frame['durationMs']),
                        'emotion': frame.get('emotion', DEFAULT_EMOTION),
                        **({'blink': True} if frame.get('blink') else {}),
                    })
                    frame_count += 1
                variant_entry['animations'][anim] = {
                    'loop': bool(character['animations'][anim]['loop']),
                    'frames': frame_entries,
                }
            variants.append(variant_entry)
            variant_index += 1

    out_dir = packs_dir / character_id / 'pixel'
    out_dir.mkdir(parents=True, exist_ok=True)
    atlas.save(out_dir / 'spritesheet.png', optimize=True)
    params = parameter_values(character)
    rig = sanitize_rig({key: params.get(key, 1.0) for key in REQUIRED_RIG_PARAMS})
    manifest = {
        'schemaVersion': 1,
        'kind': 'declarative',
        'species': character_id,
        'label': character['label'],
        'style': 'pixel',
        'characterFile': f"../../../characters/{character_id}.json",
        'grid': {
            'cellWidth': W,
            'cellHeight': H,
            'scaleHint': 'Use whole-number nearest-neighbor scaling only (1x, 2x, 3x, 4x).',
        },
        'palette': '../../../palette.json',
        'paletteOverrides': character.get('palette', {}),
        'rig': rig,
        'atlas': {
            'file': 'spritesheet.png',
            'columns': columns,
            'rows': rows,
            'width': columns * W,
            'height': rows * H,
        },
        'coats': [
            {
                'id': coat['id'],
                'label': coat['label'],
                'colors': coat.get('colors', {}),
            }
            for coat in coats
        ],
        'outfits': [{'id': outfit['id'], 'label': outfit['label']} for outfit in outfits],
        'emotions': character.get('emotions', []),
        'animations': {
            anim: {
                'frameCount': len(character['animations'][anim]['frames']),
                'loop': bool(character['animations'][anim]['loop']),
                'durationsMs': animation_durations(character, anim),
            }
            for anim in REQUIRED_ANIMATIONS
        },
        'variants': variants,
    }
    (out_dir / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    return {
        'species': character_id,
        'kind': 'declarative',
        'variants': len(variants),
        'frames': frame_count,
        'rows': rows,
    }
