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
Return ONLY one JSON object of the form:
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
    with urllib.request.urlopen(request, timeout=120) as response:
        return json.loads(response.read().decode('utf-8'))


def _http_error_detail(error: urllib.error.HTTPError) -> str:
    try:
        raw = error.read().decode('utf-8', errors='replace')
        parsed = json.loads(raw)
        return str(parsed.get('error', {}).get('message', ''))[:400]
    except Exception:
        return ''


def _post_with_fallback(base_url: str, api_key: str, payload: dict) -> tuple[dict, dict | None, str | None]:
    """Post to OpenRouter, retrying once without unsupported optional parameters."""
    current = json.loads(json.dumps(payload))
    last_error = None
    for attempt in range(4):
        try:
            data = _openrouter_post(base_url, api_key, current)
            break
        except urllib.error.HTTPError as error:
            detail = _http_error_detail(error)
            last_error = (error, detail)
            lower = detail.lower()
            if error.code not in (400, 404, 422):
                break
            changed = False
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
                # Optional parameters may be rejected without naming them.
                stripped = False
                for key in ('reasoning', 'response_format'):
                    if key in current:
                        current.pop(key, None)
                        stripped = True
                        changed = True
                        break
                if not stripped:
                    break
            continue
        except (urllib.error.URLError, TimeoutError, ValueError, OSError) as error:
            raise RuntimeError(f'Could not reach OpenRouter: {type(error).__name__}') from error
    else:
        data = None
    if 'data' not in locals() or data is None:
        error, detail = last_error if last_error else (None, '')
        code = error.code if error is not None else 'unknown'
        message = f'OpenRouter request failed (HTTP {code}).'
        if detail:
            message += ' ' + detail
        raise RuntimeError(message)
    return data, current.get('reasoning'), current.get('response_format', {}).get('type') if isinstance(current.get('response_format'), dict) else None


def _extract_choice(data: dict) -> tuple[dict, str | None, str]:
    if not isinstance(data, dict):
        raise RuntimeError('OpenRouter returned an unexpected response.')
    if isinstance(data.get('error'), dict):
        detail = str(data['error'].get('message', ''))[:400]
        raise RuntimeError('OpenRouter returned an error.' + (f' {detail}' if detail else ''))
    choices = data.get('choices')
    if not isinstance(choices, list) or not choices:
        raise RuntimeError('OpenRouter returned no choices. Try again.')
    choice = choices[0] if isinstance(choices[0], dict) else {}
    finish = choice.get('finish_reason')
    message_obj = choice.get('message')
    if not isinstance(message_obj, dict):
        raise RuntimeError('OpenRouter returned a malformed message. Try again.')
    content = message_obj.get('content')
    if content is None:
        if finish == 'length':
            raise RuntimeError(
                'The model ran out of tokens before returning the character. Try a shorter instruction or raise OPENROUTER_MAX_TOKENS.'
            )
        raise RuntimeError(
            'OpenRouter returned no text content (the model may have produced only reasoning). Try again or choose another model.'
        )
    text = _message_text(content)
    if not text.strip():
        raise RuntimeError('OpenRouter returned empty content. Try again.')
    return choice, finish, text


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

    def payload_for(token_budget: int, strict_note: str = '') -> dict:
        system = SYSTEM_PROMPT + strict_note
        payload = {
            'model': config['model'],
            'messages': [
                {'role': 'system', 'content': system},
                {'role': 'user', 'content': user_prompt},
            ],
            'temperature': 0.2,
            'max_tokens': token_budget,
            'response_format': {'type': 'json_object'},
        }
        if reasoning_effort and reasoning_effort != 'none':
            payload['reasoning'] = {'effort': reasoning_effort, 'exclude': True}
        return payload

    data, _reasoning_mode, _json_mode = _post_with_fallback(
        config['base_url'], config['api_key'], payload_for(max_tokens)
    )
    try:
        choice, finish, text = _extract_choice(data)
    except RuntimeError as error:
        if 'ran out of tokens' in str(error) and max_tokens < 96000:
            retry_budget = min(96000, max_tokens * 2)
            data, _reasoning_mode, _json_mode = _post_with_fallback(
                config['base_url'],
                config['api_key'],
                payload_for(
                    retry_budget,
                    '\nIMPORTANT: The previous response was truncated before the JSON closed. Return only the complete compact JSON object with no reasoning and no extra text.',
                ),
            )
            choice, finish, text = _extract_choice(data)
            max_tokens = retry_budget
        else:
            raise

    if finish == 'length':
        if max_tokens < 96000:
            retry_budget = min(96000, max_tokens * 2)
            data, _reasoning_mode, _json_mode = _post_with_fallback(
                config['base_url'],
                config['api_key'],
                payload_for(
                    retry_budget,
                    '\nIMPORTANT: The previous response was truncated before the JSON closed. Return only the complete compact JSON object with no reasoning and no extra text.',
                ),
            )
            choice, finish, text = _extract_choice(data)
            max_tokens = retry_budget
        if finish == 'length':
            raise RuntimeError(
                'The model ran out of tokens before finishing the character JSON. Try a shorter instruction, raise OPENROUTER_MAX_TOKENS, or choose a less verbose model.'
            )
    try:
        parsed = json.loads(_extract_json_text(text))
    except ValueError as error:
        suffix = ' (finish_reason=length)' if finish == 'length' else ''
        raise RuntimeError(
            f'OpenRouter did not return valid JSON{suffix}. Try rephrasing the instruction or choose another model.'
        ) from error

    try:
        result_character = (
            parsed.get('character')
            if isinstance(parsed, dict) and 'character' in parsed
            else parsed
        )
        if not isinstance(result_character, dict):
            raise RuntimeError('OpenRouter response did not contain a character object.')
        original_id = character.get('id')
        if isinstance(original_id, str):
            result_character['id'] = original_id
        errors = kit.validate_character_definition(result_character)
        if errors:
            raise RuntimeError('The harness returned an invalid character: ' + '; '.join(errors[:8]))
        summary = parsed.get('summary') if isinstance(parsed, dict) else ''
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
