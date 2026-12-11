"""Real Home Assistant imports; no production HA instance."""
from types import SimpleNamespace
import json
import unittest
from unittest.mock import AsyncMock, Mock, patch

from aiohttp import web
from homeassistant.components.http.const import KEY_HASS_USER

from custom_components.eve_agent.chat_panel import EveChatView, relay_payload, setup_chat_panel, unload_chat_panel


class HAChatPanelTest(unittest.IsolatedAsyncioTestCase):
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
            hass.http.async_register_static_paths.assert_awaited_once()
            unload_chat_panel(hass,entry)
            remove.assert_called_once_with(hass,"eve-chat-abc")

    def test_inactive_accounts_are_rejected_and_actions_are_allowlisted(self):
        with self.assertRaises(web.HTTPUnauthorized):
            relay_payload(SimpleNamespace(id="u",is_active=False),"entry",{"action":"list"})
        with self.assertRaises(web.HTTPBadRequest):
            relay_payload(SimpleNamespace(id="u",is_active=True),"entry",{"action":"shell"})
