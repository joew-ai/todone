"""Character Studio API helpers: declarative rendering, saving, and OpenRouter edits."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import re
import urllib.error
import urllib.request
from pathlib import Path

import character_kit as kit

ROOT = Path(__file__).resolve().parents[2]
OPENROUTER_DEFAULT_MODEL = 'deepseek/deepseek-v4.1-flash-1214'
OPENROUTER_DEFAULT_BASE = 'https://openrouter.ai/api/v1'
STUDIO_FRAME_CACHE: dict[str, dict] = {}
MAX_CACHE_ENTRIES = 240

SYSTEM_PROMPT = """You edit declarative pixel-pet character definitions for Field Companion's Character Studio.
If an `update_character` tool is available, call it with exactly two arguments: `character` (the full updated character definition) and `summary` (one short sentence describing the change). Otherwise return ONLY one JSON object of the form:
{"character": <full updated character definition>, "summary": "<one short sentence describing the change>"}
No markdown fences, no extra commentary, and never omit the full character object. Output the JSON compactly on one line with no indentation or unnecessary whitespace. Do not include reasoning or analysis in the content.

Character schema contract:
- Keep schemaVersion = 1 and keep the same id. label, defaultName, theme, greetings, defaultCoat, defaultOutfit are top-level.
- parameters: object of named numeric controls. Each has label, value, min, max, step, optional group, optional description. Always keep width, height, stance, head within their existing bounds. When the user asks for a new tunable feature or shape adjustment, add a parameter here and use its name in coordinate expressions so a slider appears automatically.
- palette: extra hex color slots (#rrggbb); coats: 1-4 {id,label,colors} entries; outfits: 1-6 {id,label}; emotions: 1-8 {id,label} and must include neutral.
- shapes: ordered back-to-front list (1-240). Each shape has type poly|ellipse|line|rect, fill (palette slot name from global palette, character palette, or coat colors), outline selective|dark|none (default selective), optional part (body|head|tail|arm_l|arm_r|leg_l|leg_r|extra), and optional when {outfit: id or [ids], emotion: id or [ids], blink: true|false}.
  poly uses points: [[x,y],...]; ellipse uses bbox: [x0,y0,x1,y1]; line uses points; rect uses x0,y0,x1,y1.
  Coordinates are numbers or safe arithmetic expression strings using parameter names and + - * / parentheses, plus min, max, abs, round, clamp. Design space is 64x64 with feet baseline around y=60 (the renderer adds a 4px safety margin); stay inside roughly 4..68.
- animations: idle, greet, and dance are required; each has loop (bool) and frames (1-6). Each frame has durationMs (60-3000), optional emotion, blink, offset [dx,dy], and parts {partName:[dx,dy]} for whole-pixel motion. No rotation, scaling, opacity, gradients, anti-aliasing, external assets, SVG, HTML, code, or URLs.
- Global palette slot names available: ink0, ink1, ink2, white, cream0-3, ember0-3, marigold0-3, fern0-3, harbor0-3, dusk0-3, cedar0-3, stone0-3, teal0-2, rust0-2, berry0-1, saffron0-2, gold_hi. Character palette and coat colors may define additional slots.
- Keep existing features unless the user asks to remove them. Prefer parameterized shapes for repeatable visual changes. Preserve valid expressions and all required fields. If you add shapes in front of the face, order them after the base head/face so they are visible."""


def load_local_env() -> None:
    """Read only OpenRouter settings from repo .env.local when not already set."""
    path = ROOT / '.env.local'
    if not path.exists():
        return
    try:
        for raw_line in path.read_text().splitlines():
            line = raw_line.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            key, value = line.split('=', 1)
            key = key.strip()
            if key not in {'OPENROUTER_API_KEY', 'OPENROUTER_MODEL', 'OPENROUTER_BASE_URL'}:
                continue
            value = value.strip().strip('"').strip("'")
            if value and key not in os.environ:
                os.environ[key] = value
    except OSError:
        pass


def openrouter_config() -> dict:
    load_local_env()
    return {
        'api_key': os.environ.get('OPENROUTER_API_KEY', '').strip(),
        'model': os.environ.get('OPENROUTER_MODEL', OPENROUTER_DEFAULT_MODEL).strip()
        or OPENROUTER_DEFAULT_MODEL,
        'base_url': os.environ.get('OPENROUTER_BASE_URL', OPENROUTER_DEFAULT_BASE).strip()
        or OPENROUTER_DEFAULT_BASE,
    }


def studio_state_payload() -> dict:
    characters, errors = kit.load_characters()
    try:
        template = kit.default_template()
    except (OSError, ValueError) as error:
        template = None
        errors = errors + [{'file': '_template.json', 'error': str(error)}]
    config = openrouter_config()
    return {
        'characters': characters,
        'speciesOrder': sorted(characters.keys()),
        'template': template,
        'errors': errors,
        'ai': {
            'configured': bool(config['api_key']),
            'model': config['model'],
        },
    }


def studio_frames(params: dict) -> dict:
    character = params['character']
    animation = params['animation']
    coat = params.get('coat')
    outfit = params.get('outfit')
    emotion = params.get('emotion')
    cache_payload = json.dumps(
        [character, animation, coat, outfit, emotion],
        sort_keys=True,
        separators=(',', ':'),
    )
    cache_key = hashlib.sha256(cache_payload.encode('utf-8')).hexdigest()
    if cache_key in STUDIO_FRAME_CACHE:
        return STUDIO_FRAME_CACHE[cache_key]
    errors = kit.validate_character_definition(character, allow_reserved_id=True)
    if errors:
        raise kit.CharacterError('; '.join(errors))
    if animation not in character.get('animations', {}):
        raise kit.CharacterError(f'Unknown animation: {animation}')
    if coat not in {item['id'] for item in character.get('coats', [])}:
        coat = character['coats'][0]['id']
    outfits = character.get('outfits', [])
    if outfit not in {item['id'] for item in outfits}:
        outfit = outfits[0]['id'] if outfits else 'none'
    if emotion in (None, '', 'auto'):
        emotion = None
    frame_defs = character['animations'][animation]['frames']
    images = []
    for index in range(len(frame_defs)):
        image = kit.render_frame(
            character,
            animation,
            index,
            coat_id=coat,
            outfit_id=outfit,
            emotion_override=emotion,
        )
        buffer = io.BytesIO()
        image.save(buffer, 'PNG', optimize=False)
        images.append('data:image/png;base64,' + base64.b64encode(buffer.getvalue()).decode('ascii'))
    result = {
        'frames': images,
        'durationsMs': kit.animation_durations(character, animation),
        'frameCount': len(frame_defs),
        'animation': animation,
        'emotionOverride': emotion,
    }
    if len(STUDIO_FRAME_CACHE) >= MAX_CACHE_ENTRIES:
        STUDIO_FRAME_CACHE.pop(next(iter(STUDIO_FRAME_CACHE)))
    STUDIO_FRAME_CACHE[cache_key] = result
    return result


def _extract_json_text(text: str) -> str:
    value = text.strip()
    value = re.sub(r'^```(?:json)?\s*', '', value, flags=re.IGNORECASE)
    value = re.sub(r'\s*```$', '', value)
    try:
        json.loads(value)
        return value
    except ValueError:
        start = value.find('{')
        end = value.rfind('}')
        if start >= 0 and end > start:
            return value[start : end + 1]
    return value


def _message_text(message) -> str:
    if isinstance(message, str):
        return message
    if isinstance(message, list):
        chunks = []
        for part in message:
            if isinstance(part, str):
                chunks.append(part)
            elif isinstance(part, dict):
                text = part.get('text')
                if isinstance(text, str):
                    chunks.append(text)
                elif isinstance(text, (dict, list)):
                    chunks.append(_message_text(text))
                elif isinstance(part.get('content'), (str, list, dict)):
                    chunks.append(_message_text(part['content']))
        return ''.join(chunks)
    if isinstance(message, dict):
        text = message.get('text')
        if isinstance(text, str):
            return text
        content = message.get('content')
        if isinstance(content, (str, list, dict)):
            return _message_text(content)
        raise RuntimeError(
            'OpenRouter returned a message without text content. Try again or choose another model.'
        )
    raise RuntimeError(
        'OpenRouter returned no text content. The model may have produced only reasoning or hit a provider limit; try again.'
    )


def _openrouter_post(base_url: str, api_key: str, payload: dict) -> dict:
    request = urllib.request.Request(
        base_url.rstrip('/') + '/chat/completions',
        data=json.dumps(payload).encode('utf-8'),
        headers={
            'Authorization': f'Bearer {api_key}',
            'Content-Type': 'application/json',
            'HTTP-Referer': 'http://127.0.0.1',
            'X-Title': 'Todone Pet Studio',
        },
        method='POST',
    )
    with urllib.request.urlopen(request, timeout=180) as response:
        return json.loads(response.read().decode('utf-8'))


def _http_error_detail(error: urllib.error.HTTPError) -> str:
    try:
        raw = error.read().decode('utf-8', errors='replace')
        parsed = json.loads(raw)
        return str(parsed.get('error', {}).get('message', ''))[:400]
    except Exception:
        return ''


def _post_with_fallback(base_url: str, api_key: str, payload: dict) -> dict:
    """Post to OpenRouter, retrying without optional fields the provider rejects."""
    current = json.loads(json.dumps(payload))
    last_error = None
    for _attempt in range(6):
        try:
            return _openrouter_post(base_url, api_key, current)
        except urllib.error.HTTPError as error:
            detail = _http_error_detail(error)
            last_error = (error, detail)
            if error.code not in (400, 404, 422):
                break
            lower = detail.lower()
            changed = False
            if any(word in lower for word in ('tool', 'function')) and ('tools' in current or 'tool_choice' in current):
                current.pop('tools', None)
                current.pop('tool_choice', None)
                changed = True
            if 'response_format' in lower and 'response_format' in current:
                current.pop('response_format', None)
                changed = True
            if 'reasoning' in lower and 'reasoning' in current:
                current.pop('reasoning', None)
                changed = True
            if ('max_tokens' in lower or 'max_completion' in lower) and 'max_tokens' in current:
                lowered = max(2000, current['max_tokens'] // 2)
                if lowered < current['max_tokens']:
                    current['max_tokens'] = lowered
                    changed = True
            if not changed:
                for group in (('tools', 'tool_choice'), ('response_format',), ('reasoning',)):
                    if any(key in current for key in group):
                        for key in group:
                            current.pop(key, None)
                        changed = True
                        break
            if not changed:
                break
        except (urllib.error.URLError, TimeoutError, ValueError, OSError) as error:
            raise RuntimeError(f'Could not reach OpenRouter: {type(error).__name__}') from error
    error, detail = last_error if last_error else (None, '')
    code = error.code if error is not None else 'unknown'
    message = f'OpenRouter request failed (HTTP {code}).'
    if detail:
        message += ' ' + detail
    raise RuntimeError(message)


class _HarnessResponseError(RuntimeError):
    def __init__(self, message: str, *, kind: str, finish_reason=None, message_keys=()):
        super().__init__(message)
        self.kind = kind
        self.finish_reason = finish_reason
        self.message_keys = tuple(message_keys or ())


def _json_from_text(text: str):
    return json.loads(_extract_json_text(text))


def _parse_result_object(value, *, finish, keys):
    if isinstance(value, dict) and isinstance(value.get('character'), str):
        try:
            value = {**value, 'character': json.loads(value['character'])}
        except ValueError:
            pass
    if not isinstance(value, dict):
        raise _HarnessResponseError(
            'OpenRouter returned JSON without a character object.',
            kind='invalid',
            finish_reason=finish,
            message_keys=keys,
        )
    if 'character' in value:
        return value
    if 'schemaVersion' in value and 'shapes' in value:
        return {'character': value, 'summary': 'Character updated.'}
    raise _HarnessResponseError(
        'OpenRouter returned JSON that did not contain a character definition.',
        kind='invalid',
        finish_reason=finish,
        message_keys=keys,
    )


def _extract_result(data: dict):
    if not isinstance(data, dict):
        raise _HarnessResponseError('OpenRouter returned an unexpected response.', kind='invalid')
    if isinstance(data.get('error'), dict):
        detail = str(data['error'].get('message', ''))[:400]
        raise _HarnessResponseError(
            'OpenRouter returned an error.' + (f' {detail}' if detail else ''), kind='invalid'
        )
    choices = data.get('choices')
    if not isinstance(choices, list) or not choices:
        raise _HarnessResponseError('OpenRouter returned no choices.', kind='empty')
    choice = choices[0] if isinstance(choices[0], dict) else {}
    finish = choice.get('finish_reason')
    message_obj = choice.get('message')
    if not isinstance(message_obj, dict):
        raise _HarnessResponseError('OpenRouter returned a malformed message.', kind='invalid')
    keys = tuple(sorted(message_obj.keys()))

    # Preferred path: forced update_character tool call.
    tool_calls = message_obj.get('tool_calls')
    if isinstance(tool_calls, list):
        for call in tool_calls:
            if not isinstance(call, dict):
                continue
            function = call.get('function')
            if not isinstance(function, dict):
                continue
            arguments = function.get('arguments')
            try:
                parsed_args = json.loads(arguments) if isinstance(arguments, str) else arguments
            except ValueError:
                continue
            if isinstance(parsed_args, dict) and 'character' in parsed_args:
                return _parse_result_object(parsed_args, finish=finish, keys=keys), finish

    # Fallback path: plain JSON text in message.content.
    content = message_obj.get('content')
    if content is not None:
        try:
            text = _message_text(content)
        except RuntimeError as error:
            raise _HarnessResponseError(str(error), kind='empty', finish_reason=finish, message_keys=keys) from error
        if text.strip():
            try:
                parsed = _json_from_text(text)
            except ValueError as error:
                raise _HarnessResponseError(
                    'OpenRouter did not return valid JSON.', kind='length' if finish == 'length' else 'invalid',
                    finish_reason=finish, message_keys=keys,
                ) from error
            return _parse_result_object(parsed, finish=finish, keys=keys), finish

    # Some providers put the final answer in a reasoning field while leaving content null.
    for field in ('reasoning', 'reasoning_content', 'reasoning_details'):
        reasoning = message_obj.get(field)
        if reasoning is None:
            continue
        try:
            text = _message_text(reasoning)
        except RuntimeError:
            continue
        if not text.strip():
            continue
        try:
            parsed = _json_from_text(text)
            return _parse_result_object(parsed, finish=finish, keys=keys), finish
        except (ValueError, _HarnessResponseError):
            continue

    if finish == 'length':
        raise _HarnessResponseError(
            'The model ran out of tokens before returning the character.',
            kind='length',
            finish_reason=finish,
            message_keys=keys,
        )
    detail = f'finish_reason={finish}, message_fields={",".join(keys) or "none"}'
    raise _HarnessResponseError(
        f'OpenRouter returned no usable character output ({detail}). The model may have produced only reasoning; try again or choose another model.',
        kind='empty',
        finish_reason=finish,
        message_keys=keys,
    )


def ai_edit(character: dict, instruction: str) -> dict:
    config = openrouter_config()
    if not config['api_key']:
        raise RuntimeError(
            'OpenRouter is not configured. Add OPENROUTER_API_KEY to .env.local or the environment and restart the tuner.'
        )
    try:
        max_tokens = int(os.environ.get('OPENROUTER_MAX_TOKENS', '48000'))
    except ValueError:
        max_tokens = 48000
    max_tokens = max(2000, min(196000, max_tokens))
    reasoning_effort = os.environ.get('OPENROUTER_REASONING_EFFORT', 'low').strip().lower()
    user_prompt = (
        f'User instruction:\n{instruction.strip()}\n\n'
        'Current character JSON:\n' + json.dumps(character, separators=(',', ':'))
    )

    def make_payload(token_budget: int, mode: str, strict_note: str = '') -> dict:
        payload = {
            'model': config['model'],
            'messages': [
                {'role': 'system', 'content': SYSTEM_PROMPT + strict_note},
                {'role': 'user', 'content': user_prompt},
            ],
            'temperature': 0.2,
            'max_tokens': token_budget,
        }
        if mode == 'tools':
            payload['tools'] = [
                {
                    'type': 'function',
                    'function': {
                        'name': 'update_character',
                        'description': 'Return the complete updated declarative pixel-pet character definition and a short summary.',
                        'parameters': {
                            'type': 'object',
                            'properties': {
                                'summary': {'type': 'string', 'description': 'One short sentence describing the change.'},
                                'character': {
                                    'type': 'object',
                                    'description': 'The complete updated character JSON, preserving schemaVersion, id, parameters, palette, coats, outfits, emotions, shapes, and animations.',
                                },
                            },
                            'required': ['summary', 'character'],
                        },
                    },
                }
            ]
            payload['tool_choice'] = {'type': 'function', 'function': {'name': 'update_character'}}
            if reasoning_effort and reasoning_effort != 'none':
                payload['reasoning'] = {'effort': reasoning_effort}
        elif mode == 'json':
            payload['response_format'] = {'type': 'json_object'}
        return payload

    def attempt(mode: str, token_budget: int, strict_note: str = ''):
        data = _post_with_fallback(
            config['base_url'], config['api_key'], make_payload(token_budget, mode, strict_note)
        )
        result, finish = _extract_result(data)
        return result, finish, token_budget

    # Primary: forced tool call (model is tool-capable). Fall back to plain JSON, then bare chat.
    parsed_result = None
    last_error: _HarnessResponseError | None = None
    for mode in ('tools', 'json', 'bare'):
        token_budget = max_tokens
        for retry in range(2):
            try:
                parsed_result, _finish, token_budget = attempt(mode, token_budget)
                break
            except _HarnessResponseError as error:
                last_error = error
                if error.kind == 'length' and retry == 0 and token_budget < 96000:
                    token_budget = min(96000, token_budget * 2)
                    continue
                break
        if parsed_result is not None:
            break
    if parsed_result is None:
        if last_error is None:
            raise RuntimeError('OpenRouter did not return a usable response. Try again.')
        raise RuntimeError(str(last_error))

    try:
        result_character = parsed_result.get('character')
        if not isinstance(result_character, dict):
            raise RuntimeError('OpenRouter response did not contain a character object.')
        original_id = character.get('id')
        if isinstance(original_id, str):
            result_character['id'] = original_id
        errors = kit.validate_character_definition(result_character)
        if errors:
            raise RuntimeError('The harness returned an invalid character: ' + '; '.join(errors[:8]))
        summary = parsed_result.get('summary', '')
        if not isinstance(summary, str) or not summary.strip():
            summary = 'Character updated.'
        old_params = set(character.get('parameters', {}).keys())
        added = []
        params = result_character.get('parameters', {})
        if isinstance(params, dict):
            for name, spec in params.items():
                if name not in old_params:
                    label = spec.get('label', name) if isinstance(spec, dict) else name
                    added.append({'id': name, 'label': label})
    except RuntimeError:
        raise
    except Exception as error:
        raise RuntimeError(
            f'The harness returned a malformed character definition ({type(error).__name__}). Try again.'
        ) from error
    return {
        'character': result_character,
        'summary': summary.strip()[:300],
        'addedParameters': added,
        'model': config['model'],
    }
