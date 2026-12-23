"""Real Home Assistant imports; no production HA instance."""
from types import SimpleNamespace
import json
from pathlib import Path
import unittest
from unittest.mock import AsyncMock, Mock, patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from homeassistant.components.http.const import KEY_HASS_USER

from custom_components.eve_agent.chat_panel import (
    EveChatAssetView, EveChatView, relay_payload, setup_chat_panel, unload_chat_panel,
)


class HAChatPanelTest(unittest.IsolatedAsyncioTestCase):
    async def test_exact_module_url_serves_javascript_even_without_installed_frontend_folder(self):
        view = EveChatAssetView()
        app = web.Application()
        app.router.add_get(view.url, view.get)
        async with TestClient(TestServer(app)) as client:
            response = await client.get(view.url + "?v=11")
            self.assertEqual(200, response.status)
            self.assertEqual("text/javascript", response.content_type)
            source = Path(__file__).resolve().parents[1] / "frontend/chat-panel.js"
            sources = ["vendor/neurocloud-webgl-v1.js", "vendor/marked.umd.js", "vendor/purify.min.js",
                       "chat-markdown.js", "brain-scene.js", "chat-panel.js"]
            self.assertEqual(b"\n".join((source.parent / name).read_bytes() for name in sources), await response.read())
            self.assertFalse((source.parents[1] / "custom_components/eve_agent/frontend/chat-panel.js").exists())

    async def test_real_view_uses_ha_user_and_never_relays_client_identity(self):
        client = SimpleNamespace(request=AsyncMock(return_value={"conversations":[]}))
        entry = SimpleNamespace(entry_id="entry", domain="eve_agent",
                                runtime_data=SimpleNamespace(client=client, info={"chat_panel":True}))
        hass = SimpleNamespace(config_entries=SimpleNamespace(async_get_entry=lambda key: entry if key == "entry" else None))
        view = EveChatView(hass)
        self.assertTrue(view.requires_auth)
        class Request(dict):
            async def json(self):
                return {"entry_id":"entry","action":"list","user_id":"forged","display_name":"forged","token":"bogus"}
        with self.assertRaises(web.HTTPUnauthorized):
            await view.post(Request())
        for ident, name in (("ha-stefan","Stefan"),("ha-sam","Sam")):
            result = await view.post(Request({KEY_HASS_USER:SimpleNamespace(id=ident,name=name,is_active=True)}))
            self.assertEqual({"conversations":[]},json.loads(result.body))
            client.request.assert_awaited_with("POST","chat",json={
                "entry_id":"entry","action":"list","user_id":ident,"display_name":name})

    async def test_file_relay_uses_authenticated_identity_and_advertises_feature(self):
        client = SimpleNamespace(request=AsyncMock(return_value={}))
        entry = SimpleNamespace(entry_id="entry", domain="eve_agent",
                                runtime_data=SimpleNamespace(client=client, info={
                                    "chat_panel": True, "chat_panel_files": True}))
        hass = SimpleNamespace(config_entries=SimpleNamespace(async_get_entry=lambda key: entry))
        view = EveChatView(hass)
        user = SimpleNamespace(id="real-user",name="Test",is_active=True)
        class Request(dict):
            async def json(self):
                return {"entry_id":"entry", **self["payload"], "user_id":"forged"}
        upload = {"filename":"notiz.txt","content":"data:application/octet-stream;base64,YQ=="}
        for payload in ({"action":"send","conversation_id":"chat","request_id":"r","files":[upload]},
                        {"action":"file","conversation_id":"chat","asset_id":"asset"},
                        {"action":"file","conversation_id":"chat","turn_id":"turn","index":0}):
            await view.post(Request({KEY_HASS_USER:user,"payload":payload}))
            client.request.assert_awaited_with("POST","chat",json={
                **payload,"entry_id":"entry","user_id":"real-user","display_name":"Test"})
        result = await view.post(Request({KEY_HASS_USER:user,"payload":{"action":"list"}}))
        self.assertEqual(json.loads(result.body), {"files_supported":True})

    async def test_dictation_uses_existing_stt_and_does_not_start_a_chat_turn(self):
        async def transcribe(stream, language):
            self.assertEqual(language, "de-DE")
            self.assertEqual([chunk async for chunk in stream], [b"\x00\x01"])
            return "EVE testet das Mikrofon."

        client = SimpleNamespace(request=AsyncMock(), transcribe=AsyncMock(side_effect=transcribe))
        entry = SimpleNamespace(entry_id="entry", domain="eve_agent",
                                runtime_data=SimpleNamespace(client=client, info={
                                    "chat_panel": True, "stt": {"languages": ["de-DE"]},
                                }))
        hass = SimpleNamespace(config_entries=SimpleNamespace(async_get_entry=lambda key: entry))
        view = EveChatView(hass)

        class Request(dict):
            async def json(self):
                return {"entry_id": "entry", "action": "dictate",
                        "audio": self["audio"], "language": "ignored", "user_id": "ignored"}

        with self.assertRaises(web.HTTPUnauthorized):
            await view.post(Request(audio="AAE="))
        user = SimpleNamespace(id="ha-user", is_active=True, name="Test")
        for bad in ("A===", "AA==", "", "a" * 2560004):
            self.assertEqual((await view.post(Request({KEY_HASS_USER: user}, audio=bad))).status, 400)
        result = await view.post(Request({KEY_HASS_USER: user}, audio="AAE="))
        self.assertEqual({"text": "EVE testet das Mikrofon."}, json.loads(result.body))
        client.transcribe.assert_awaited_once()
        client.request.assert_not_awaited()

    async def test_old_backend_keeps_assist_and_does_not_add_panel(self):
        hass=SimpleNamespace(data={},http=SimpleNamespace(async_register_static_paths=AsyncMock(),register_view=Mock()))
        info={}
        entry=SimpleNamespace(entry_id="ABC",runtime_data=SimpleNamespace(info=info))
        with patch("custom_components.eve_agent.chat_panel.panel_custom.async_register_panel", new_callable=AsyncMock) as panel, \
             patch("custom_components.eve_agent.chat_panel.frontend.async_remove_panel") as remove:
            await setup_chat_panel(hass,entry)
            panel.assert_not_awaited()
            info["chat_panel"]=True
            await setup_chat_panel(hass,entry)
            panel.assert_awaited_once()
            self.assertEqual("eve-chat-abc",panel.call_args.kwargs["frontend_url_path"])
            self.assertFalse(panel.call_args.kwargs["require_admin"])
            registered = [type(call.args[0]) for call in hass.http.register_view.call_args_list]
            self.assertEqual([EveChatAssetView, EveChatView], registered)
            self.assertTrue(panel.call_args.kwargs["module_url"].endswith("?v=11"))
            hass.http.async_register_static_paths.assert_not_awaited()
            unload_chat_panel(hass,entry)
            remove.assert_called_once_with(hass,"eve-chat-abc")

    def test_inactive_accounts_are_rejected_and_actions_are_allowlisted(self):
        with self.assertRaises(web.HTTPUnauthorized):
            relay_payload(SimpleNamespace(id="u",is_active=False),"entry",{"action":"list"})
        with self.assertRaises(web.HTTPBadRequest):
            relay_payload(SimpleNamespace(id="u",is_active=True),"entry",{"action":"shell"})
