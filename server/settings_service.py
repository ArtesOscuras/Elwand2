"""Native Elwand settings persistence for the React UI.

Reads and writes the same ``llm.json`` and ``settings.json`` files used by the
vendored Elwand engine so the Prompts, Safety, Console and Models tabs remain
compatible with the CLI/agent side.
"""

from __future__ import annotations

import json
import os
import threading
import urllib.request
from pathlib import Path


SAFETY_DEFAULTS = {
    "agent_default_shell_access": False,
    "agent_write_exec_outside": False,
    "record_bash_http": True,
    "browser_headless": False,
}
CONSOLE_DEFAULTS = {
    "console_markdown": True,
}
PREFERENCE_DEFAULTS = {**SAFETY_DEFAULTS, **CONSOLE_DEFAULTS}
UI_PREFERENCE_KEYS = {
    "scheme",
    "text_scale",
    "inspector_open",
    "terminal_open",
    "inspector_width",
    "terminal_height",
    "graph_hidden_status_codes",
    "graph_hidden_size_range",
    "window_width",
    "window_height",
}


class SettingsService:
    def __init__(self, store=None):
        self.store = store
        self.agent = None
        self._lock = threading.RLock()
        self._config = None
        with self._lock:
            try:
                from src import settings as app_settings
                app_settings.load()
            except Exception:
                pass

    def _cached_llm_config(self):
        if self._config is None:
            self._config = self._llm_mod().load()
        return self._config

    def _save_llm_config(self):
        self._llm_mod().save(self._cached_llm_config())

    @staticmethod
    def _settings_mod():
        from src import settings as app_settings
        return app_settings

    @staticmethod
    def _llm_mod():
        from src.llm import config as llm_config
        return llm_config

    @staticmethod
    def _models_payload(config):
        return {
            "providers": config.get("providers") or {},
            "active_provider": str(config.get("active_provider") or ""),
            "active_models": config.get("active_models") or {},
        }

    def snapshot(self):
        with self._lock:
            app_settings = self._settings_mod()
            app_settings.load()
            config = self._cached_llm_config()
            default_recurrent = getattr(
                app_settings, "DEFAULT_RECURRENT_PROMPT", ""
            )
            recurrent = app_settings.get("recurrent_prompt")
            if not isinstance(recurrent, dict):
                recurrent = {
                    "enabled": True,
                    "text": default_recurrent,
                }
            else:
                recurrent = {
                    "enabled": bool(recurrent.get("enabled", True)),
                    "text": str(
                        recurrent.get("text", default_recurrent) or ""
                    ),
                }
            prompts = config.get("prompts") or {}
            return {
                "models": self._models_payload(config),
                "prompts": {
                    "system": str(prompts.get("system") or ""),
                    "recurrent": recurrent,
                },
                "safety": {
                    key: bool(app_settings.get(key, default))
                    for key, default in SAFETY_DEFAULTS.items()
                },
                "console": {
                    key: bool(app_settings.get(key, default))
                    for key, default in CONSOLE_DEFAULTS.items()
                },
                "search_engines": self._search_payload(config),
            }

    @staticmethod
    def _search_mod():
        from src.llm import search_engines

        return search_engines

    def _search_payload(self, config=None):
        try:
            return self._search_mod().settings_payload(
                config if config is not None else self._cached_llm_config()
            )
        except Exception:
            return {"engines": []}

    @staticmethod
    def _skills_mod():
        from src.llm import skills

        return skills

    def skills_payload(self):
        with self._lock:
            try:
                self._settings_mod().load()
            except Exception:
                pass
            return self._skills_mod().profiles_payload()

    def skills_action(self, body):
        action = str(body.get("action") or "").strip().lower()
        if not action:
            raise ValueError("action is required.")
        with self._lock:
            try:
                self._settings_mod().load()
            except Exception:
                pass
            agent = getattr(self, "agent", None)
            if agent is not None:
                try:
                    agent.ensure_context_baseline()
                except Exception:
                    pass
            payload = self._skills_mod().profile_action(action, body)
            if agent is not None:
                try:
                    agent.on_skills_changed()
                except Exception:
                    pass
            return payload

    def save_search_engines(self, body):
        engines = body.get("engines")
        if not isinstance(engines, dict):
            raise ValueError("engines object is required.")
        with self._lock:
            self._search_mod().save_config(engines)
            return self.snapshot()

    def test_search_engine(self, body):
        engine = str(body.get("engine") or "").strip().lower()
        if not engine:
            raise ValueError("engine is required.")
        query = str(body.get("query") or "").strip() or "OpenCode AI coding agent"
        key_override = body.get("api_key") if isinstance(body.get("api_key"), str) else None
        with self._lock:
            mod = self._search_mod()
            config = mod.load_config()
            llm_config = self._cached_llm_config()
            status = mod.engine_status(engine, config, llm_config) if engine in mod.ENGINE_DEF_MAP else {}
            try:
                results = mod.execute_engine(
                    engine,
                    query,
                    5,
                    config,
                    llm_config,
                    key_override=key_override,
                )
            except mod.SearchError as exc:
                return {
                    "ok": False,
                    "engine": engine,
                    "error": str(exc),
                    "mode": status.get("mode", ""),
                }
            except Exception as exc:  # noqa: BLE001
                return {
                    "ok": False,
                    "engine": engine,
                    "error": f"unexpected error: {exc}",
                    "mode": status.get("mode", ""),
                }
            preview = [
                {
                    "title": str(item.get("title") or item.get("url") or ""),
                    "url": str(item.get("url") or ""),
                    "description": str(item.get("description") or "")[:240],
                }
                for item in results[:5]
            ]
            return {
                "ok": True,
                "engine": engine,
                "count": len(results),
                "results": preview,
                "mode": status.get("mode", ""),
                "detail": status.get("detail", ""),
            }

    def save_prompts(self, body):
        system = str(body.get("system") or "").strip()
        recurrent = body.get("recurrent")
        if not isinstance(recurrent, dict):
            recurrent = {}
        enabled = bool(recurrent.get("enabled", True))
        text = str(recurrent.get("text") or "").rstrip()
        with self._lock:
            config = self._cached_llm_config()
            prompts = config.setdefault("prompts", {})
            prompts["system"] = system
            self._save_llm_config()

            app_settings = self._settings_mod()
            app_settings.load()
            app_settings.set(
                "recurrent_prompt",
                {"enabled": enabled, "text": text},
            )
            app_settings.save()
        return self.snapshot()

    def set_preference(self, body):
        key = str(body.get("key") or "").strip()
        if key not in PREFERENCE_DEFAULTS:
            raise ValueError(f"Unknown setting: {key}")
        raw = body.get("value")
        if isinstance(raw, str):
            value = raw.strip().lower() in {
                "1", "true", "yes", "on",
            }
        else:
            value = bool(raw)
        with self._lock:
            app_settings = self._settings_mod()
            app_settings.load()
            app_settings.set(key, value)
            app_settings.save()
        return {"key": key, "value": value}

    # ── UI preferences (shared across origins/ports) ────────────────────

    def _ui_preferences_path(self) -> Path:
        home = getattr(self.store, "home", None) if self.store is not None else None
        if home is None:
            home = (
                os.environ.get("ELWAND_HOME")
                or (Path.home() / ".local" / "share" / "elwand")
            )
        return Path(home) / "ui_preferences.json"

    @staticmethod
    def _valid_ui_preference(key: str, value):
        if key == "scheme":
            return value if value in ("light", "dark") else None
        if key == "text_scale":
            try:
                number = float(value)
            except (TypeError, ValueError):
                return None
            if not (0.5 <= number <= 2.0):
                return None
            return round(number, 4)
        if key in ("inspector_open", "terminal_open"):
            return value if isinstance(value, bool) else None
        if key in ("inspector_width", "terminal_height"):
            try:
                number = int(round(float(value)))
            except (TypeError, ValueError):
                return None
            if key == "inspector_width" and not (160 <= number <= 1200):
                return None
            if key == "terminal_height" and not (80 <= number <= 1200):
                return None
            return number
        if key in ("window_width", "window_height"):
            try:
                number = int(round(float(value)))
            except (TypeError, ValueError):
                return None
            if key == "window_width" and not (400 <= number <= 10000):
                return None
            if key == "window_height" and not (300 <= number <= 10000):
                return None
            return number
        if key == "graph_hidden_status_codes":
            if not isinstance(value, list):
                return None
            codes = []
            for item in value:
                try:
                    code = int(item)
                except (TypeError, ValueError):
                    continue
                if 100 <= code <= 599 and code not in codes:
                    codes.append(code)
            return codes
        if key == "graph_hidden_size_range":
            return value if isinstance(value, str) else None
        return None

    def load_ui_preferences(self) -> dict:
        with self._lock:
            path = self._ui_preferences_path()
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                return {}
            if not isinstance(data, dict):
                return {}
            result = {}
            for key in UI_PREFERENCE_KEYS:
                if key not in data:
                    continue
                value = self._valid_ui_preference(key, data[key])
                if value is not None:
                    result[key] = value
            return result

    def save_ui_preferences(self, body: dict) -> dict:
        if not isinstance(body, dict):
            raise ValueError("Preferences object is required.")
        with self._lock:
            current = self.load_ui_preferences()
            for key in UI_PREFERENCE_KEYS:
                if key not in body:
                    continue
                value = self._valid_ui_preference(key, body[key])
                if value is not None:
                    current[key] = value
            path = self._ui_preferences_path()
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(path.suffix + ".tmp")
            tmp.write_text(
                json.dumps(current, indent=2, ensure_ascii=False),
                encoding="utf-8",
            )
            os.replace(tmp, path)
            return current

    def save_provider(self, body):
        name = str(body.get("name") or "").strip()
        original = str(body.get("original_name") or "").strip()
        if not name:
            raise ValueError("Provider name is required.")
        base_url = str(body.get("base_url") or "").strip()
        api_key = str(body.get("api_key") or "").strip()
        selected = str(body.get("selected_model") or "").strip()
        raw_models = body.get("models")
        models: list[str] = []
        if isinstance(raw_models, list):
            for item in raw_models:
                value = str(item).strip()
                if value and value not in models:
                    models.append(value)
        if selected and selected not in models:
            models.append(selected)
        with self._lock:
            config = self._cached_llm_config()
            providers = config.setdefault("providers", {})
            active_models = config.setdefault("active_models", {})
            if original:
                if original not in providers:
                    raise ValueError(f"Provider not found: {original}")
                if name != original and name in providers:
                    raise ValueError("Name already exists.")
                if name != original:
                    providers[name] = providers.pop(original)
                    if config.get("active_provider") == original:
                        config["active_provider"] = name
                    if original in active_models:
                        active_models[name] = active_models.pop(original)
            elif name in providers:
                raise ValueError("Name already exists.")
            entry = {
                "base_url": base_url,
                "api_key": api_key,
                "models": models,
            }
            ctx_raw = body.get("context_limit")
            if ctx_raw not in (None, ""):
                try:
                    ctx = int(ctx_raw)
                except (TypeError, ValueError):
                    ctx = 0
                if ctx > 0:
                    entry["context_limit"] = ctx
            providers[name] = entry
            if selected:
                active_models[name] = selected
            config["providers"] = providers
            config["active_models"] = active_models
            config["active_provider"] = name
            self._save_llm_config()
            return self._models_payload(config)

    def delete_provider(self, body):
        name = str(body.get("name") or "").strip()
        if not name:
            raise ValueError("Provider name is required.")
        with self._lock:
            config = self._cached_llm_config()
            providers = config.setdefault("providers", {})
            if name not in providers:
                raise ValueError(f"Provider not found: {name}")
            if len(providers) <= 1:
                raise ValueError("Cannot delete the last provider.")
            del providers[name]
            active_models = config.setdefault("active_models", {})
            active_models.pop(name, None)
            if config.get("active_provider") == name:
                config["active_provider"] = next(iter(providers))
            config["providers"] = providers
            self._save_llm_config()
            return self._models_payload(config)

    def set_active_provider(self, body):
        name = str(body.get("name") or "").strip()
        with self._lock:
            config = self._cached_llm_config()
            providers = config.get("providers") or {}
            if name not in providers:
                raise ValueError(f"Provider not found: {name}")
            config["active_provider"] = name
            self._save_llm_config()
            return self._models_payload(config)

    def save_models(self, body):
        with self._lock:
            config = self._cached_llm_config()
            if isinstance(body.get("providers"), dict):
                config["providers"] = body["providers"]
            if isinstance(body.get("active_provider"), str):
                config["active_provider"] = body["active_provider"]
            if isinstance(body.get("active_models"), dict):
                config["active_models"] = body["active_models"]
            self._save_llm_config()
            return self._models_payload(config)

    def detect_models(self, body):
        base_url = str(body.get("base_url") or "").strip()
        api_key = str(body.get("api_key") or "").strip()
        provider = str(body.get("provider") or "").strip()
        if not base_url:
            raise ValueError("Base URL is required.")
        try:
            from src.llm import ollama as ollama_mod
            if ollama_mod.is_ollama_base(base_url, provider):
                ids = list(
                    ollama_mod.list_models(base_url, timeout=5) or []
                )
                context = None
                source = None
                if ids:
                    try:
                        source, value = ollama_mod.resolve_context(
                            base_url, ids[0], timeout=5
                        )
                        context = value
                    except Exception:
                        pass
                return {
                    "models": ids,
                    "context_limit": context,
                    "context_source": source,
                }
        except Exception:
            pass
        url = base_url.rstrip("/") + "/models"
        request = urllib.request.Request(
            url,
            headers={
                "Authorization": f"Bearer {api_key or 'none'}",
                "Accept": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=8) as response:
                data = json.loads(response.read().decode("utf-8", "replace"))
        except Exception as exc:  # noqa: BLE001
            raise ValueError(f"Detection failed: {exc}") from exc
        items = data.get("data") if isinstance(data, dict) else None
        ids = []
        if isinstance(items, list):
            for item in items:
                if not isinstance(item, dict):
                    continue
                model_id = item.get("id") or item.get("name")
                if model_id:
                    ids.append(str(model_id))
        return {
            "models": ids,
            "context_limit": None,
            "context_source": None,
        }
