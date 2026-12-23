"""HA-hosted EVE chat; never expose the EVE token to the browser."""
from asyncio import Lock
from base64 import b64decode
from binascii import Error as Base64Error

from aiohttp import web
from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import HomeAssistantView
from homeassistant.components.http.const import KEY_HASS_USER

from .api import EveError
from .chat_panel_asset import JAVASCRIPT
from .const import DOMAIN

_STATIC_URL = "/eve_agent_assets/chat-panel.js"
_ENDPOINT = "/api/eve_agent/chat"
_REGISTERED = DOMAIN + "_chat_registered"
_MAX_DICTATION_BYTES = 60 * 16000 * 2
_ALLOWED = {
    "list": (),
    "create": (),
    "dictate": ("audio",),
    "read": ("conversation_id",),
    "send": ("conversation_id", "text", "request_id", "turn_id", "images", "files"),
    "avatar": (),
    "avatar_scene": (),
    "file": ("conversation_id", "asset_id", "turn_id", "index"),
    "asset": ("conversation_id", "asset_id", "turn_id", "index"),
    "status": ("conversation_id", "turn_id", "version"),
    "cancel": ("conversation_id", "turn_id"),
}


def relay_payload(user, entry_id, data):
    """Treat the signed-in HA user, not client JSON, as identity."""
    if user is None or not getattr(user, "is_active", False) or not getattr(user, "id", None):
        raise web.HTTPUnauthorized()
    if not isinstance(data, dict):
        raise web.HTTPBadRequest(text="Ungültige Chat-Anfrage.")
    action = data.get("action")
    if not isinstance(action, str) or action not in _ALLOWED:
        raise web.HTTPBadRequest(text="Unbekannte Chat-Aktion.")
    fields = {key: data[key] for key in _ALLOWED[action] if key in data}
    return dict(fields, action=action, entry_id=entry_id, user_id=user.id,
                display_name=str(user.name or "Home Assistant"))


class EveChatAssetView(HomeAssistantView):
    """Serve the bundled, non-user-specific JavaScript without a filesystem path."""
    url = _STATIC_URL
    name = "api:eve_agent:chat_asset"
    requires_auth = False

    async def get(self, request):
        return web.Response(body=JAVASCRIPT, content_type="text/javascript", charset="utf-8",
                            headers={"Cache-Control": "no-cache"})


class EveChatView(HomeAssistantView):
    url = _ENDPOINT
    name = "api:eve_agent:chat"
    requires_auth = True

    def __init__(self, hass):
        self.hass = hass

    async def post(self, request):
        user = request.get(KEY_HASS_USER)
        if user is None or not getattr(user, "is_active", False):
            raise web.HTTPUnauthorized()
        try:
            data = await (request.clone(client_max_size=25 * 1024 * 1024) if isinstance(request, web.Request) else request).json()
        except ValueError:
            return self.json({"error": "Erwartet wurde eine JSON-Anfrage."}, status_code=400)
        key = data.get("entry_id") if isinstance(data, dict) else None
        entry = self.hass.config_entries.async_get_entry(key) if isinstance(key, str) else None
        runtime = getattr(entry, "runtime_data", None)
        if entry is None or entry.domain != DOMAIN or runtime is None or runtime.info.get("chat_panel") is not True:
            return self.json({"error": "EVE-Chat ist für diese Integration nicht verfügbar."}, status_code=404)
        payload = relay_payload(user, entry.entry_id, data)
        languages = runtime.info.get("stt", {}).get("languages") or []
        if payload["action"] == "dictate":
            encoded = payload.get("audio")
            if not languages or not isinstance(encoded, str) or not encoded or len(encoded) > (_MAX_DICTATION_BYTES + 2) // 3 * 4:
                return self.json({"error": "Ungültige Audioaufnahme."}, status_code=400)
            try:
                pcm = b64decode(encoded, validate=True)
            except (Base64Error, ValueError):
                return self.json({"error": "Ungültige Audioaufnahme."}, status_code=400)
            if not pcm or len(pcm) % 2 or len(pcm) > _MAX_DICTATION_BYTES:
                return self.json({"error": "Ungültige Audioaufnahme."}, status_code=400)

            async def audio():
                yield pcm

            try:
                return self.json({"text": await runtime.client.transcribe(audio(), languages[0])})
            except EveError:
                return self.json({"error": "EVE konnte das Diktat nicht transkribieren."}, status_code=502)
        try:
            response = await runtime.client.request("POST", "chat", json=payload)
        except EveError:
            return self.json({"error": "EVE konnte die Chat-Anfrage nicht verarbeiten."}, status_code=502)
        if payload["action"] == "list" and runtime.info.get("chat_panel_avatar_scene") is True:
            response["avatar_scene_supported"] = True
        if payload["action"] == "list" and runtime.info.get("chat_panel_avatar") is True:
            response["avatar_supported"] = True
        if payload["action"] == "list" and runtime.info.get("chat_panel_images") is True:
            response = {**response, "images_supported": True}
        if payload["action"] == "list" and runtime.info.get("chat_panel_files") is True:
            response["files_supported"] = True
        if payload["action"] == "list" and languages:
            response["dictation_supported"] = True
        return self.json(response)


def _path(entry):
    return "eve-chat-" + entry.entry_id.lower()


async def setup_chat_panel(hass, entry):
    if entry.runtime_data.info.get("chat_panel") is not True:
        return
    async with hass.data.setdefault(_REGISTERED + "_lock", Lock()):
        if not hass.data.get(_REGISTERED):
            hass.http.register_view(EveChatAssetView())
            hass.http.register_view(EveChatView(hass))
            hass.data[_REGISTERED] = True
    await panel_custom.async_register_panel(
        hass, frontend_url_path=_path(entry), webcomponent_name="eve-agent-chat-panel",
        sidebar_title="EVE", sidebar_icon="mdi:chat-outline", module_url=_STATIC_URL + "?v=11",
        config={"entry_id": entry.entry_id}, require_admin=False,
    )


def unload_chat_panel(hass, entry):
    if entry.runtime_data.info.get("chat_panel") is True:
        frontend.async_remove_panel(hass, _path(entry))
