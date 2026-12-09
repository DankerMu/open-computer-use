# SPDX-License-Identifier: FSL-1.1-Apache-2.0
# Copyright (c) 2026 Open Computer Use Contributors
"""Native Compose contracts plus parsed overlay and packaging guards."""

from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

try:
    import yaml
    from yaml.nodes import MappingNode, SequenceNode
except ImportError as exc:  # pragma: no cover - exercised by missing-dependency CI
    raise ImportError("PyYAML is required for parsed overlay checks") from exc

from interpolation import UnsupportedInterpolation, interpolate_value
from support import (
    CORE_OVERRIDE,
    DEFAULT_RELEASE_IMAGES,
    PROXY_COMPOSE,
    PROXY_DOCKERFILE,
    PROXY_DOCKERIGNORE,
    ROOT,
    RUNTIME_IMAGE_VARS,
    WEBUI_OVERRIDE,
)

SERVER_DIR = ROOT / "computer-use-server"
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))
from office import config as office_config

OFFICE_INPUTS = {
    "OCU_OFFICE_DOCSERVER_URL": "http://documentserver",
    "OCU_OFFICE_DOCSERVER_ORIGIN": "http://workbench.test:8083",
    "OCU_OFFICE_SELF_URL": "http://computer-use-server:8081",
    "OCU_OFFICE_JWT_SECRET": "native-office-jwt-canary",
}


REQUIRED_CORE_NAMES = (
    "OCU_INTERNAL_TOKEN",
    "OCU_WEBUI_ORIGIN",
    "OCU_WEBUI_AUTH_URL",
    "PUBLIC_BASE_URL",
    "OCU_SANDBOX_NETWORK",
    "OCU_SANDBOX_SUBNET",
    # Terminal Claude Code gateway mode (#656): OCU derives the ingress base URL from it.
    "OCU_SANDBOX_MESSAGES_ADDRESS",
)
REQUIRED_PROXY_INTERPOLATED = (
    "OCU_INTERNAL_TOKEN",
    "OCU_WEBUI_ORIGIN",
)
ADOPTED = (
    ROOT / "deploy" / "production-like-test" / "retention" / "Dockerfile",
    ROOT / "deploy" / "production-like-test" / "retention" / "stop-overage.sh",
    ROOT / "deploy" / "production-like-test" / "init" / "run-init.sh",
    ROOT / "openwebui" / "init.sh",
    ROOT / "openwebui" / "tools" / "computer_use_tools.py",
    ROOT / "openwebui" / "functions" / "computer_link_filter.py",
    ROOT / "openwebui" / "functions" / "video_production_filter.py",
    ROOT / "openwebui" / "functions" / "org_prompt_filter.py",
)
PUBLIC_COPY_SOURCES = (
    "render.py",
    "nginx.conf.in",
    "routes.json",
    "entrypoint.sh",
    "messages-ingress.conf",
)
# Operator-chosen model names (#686): interpolated from runtime.env, never fixed.
WEBUI_MODEL_NAMES = ("RAG_EMBEDDING_MODEL", "RAG_RERANKING_MODEL")
INIT_MODEL_NAME = "PRIMARY_CHAT_MODEL"
# Separate embedding and reranking endpoints (#688); chat stays on DMXAPI_*.
SHARED_URL = "http://shared.fixture/v1"
SHARED_KEY = "shared-key-fixture"
SHARED_EMBEDDING = (SHARED_URL, SHARED_KEY)
SHARED_RERANKING = (SHARED_URL + "/rerank", SHARED_KEY)
EMBEDDING_URL = "http://embedding.fixture/v1"
EMBEDDING_KEY = "embedding-key-fixture"
RERANKER_URL = "http://reranker.fixture/v1/rerank"
RERANKER_KEY = "reranker-key-fixture"
MESSAGES_CONFIG = "/opt/ocu-proxy/messages-ingress.conf"
MESSAGES_ENTRYPOINT = ["nginx", "-e", "stderr", "-p", "/var/lib/nginx/", "-c", MESSAGES_CONFIG]
# up.sh exports the host's zone name as OCU_HOST_TZ (#708).
HOST_ZONE = "Asia/Shanghai"
OVERLAYS = {"core": CORE_OVERRIDE, "webui": WEBUI_OVERRIDE, "proxy": PROXY_COMPOSE}
# The WebUI uploaded-skill registry on the control-plane bridge (#753).
REGISTRY_URL = "http://open-webui:8080/api/v1/ocu/skills"
# Employee workspace permissions (open-webui Plan 3, #1046): exactly these nine.
WORKSPACE_PERMISSIONS = (
    "USER_PERMISSIONS_WORKSPACE_MODELS_ACCESS",
    "USER_PERMISSIONS_WORKSPACE_KNOWLEDGE_ACCESS",
    "USER_PERMISSIONS_WORKSPACE_SKILLS_ACCESS",
    "USER_PERMISSIONS_WORKSPACE_MODELS_ALLOW_SHARING",
    "USER_PERMISSIONS_WORKSPACE_KNOWLEDGE_ALLOW_SHARING",
    "USER_PERMISSIONS_WORKSPACE_SKILLS_ALLOW_SHARING",
    "USER_PERMISSIONS_WORKSPACE_MODELS_ALLOW_PUBLIC_SHARING",
    "USER_PERMISSIONS_WORKSPACE_KNOWLEDGE_ALLOW_PUBLIC_SHARING",
    "USER_PERMISSIONS_WORKSPACE_SKILLS_ALLOW_PUBLIC_SHARING",
)


class ComposeLoader(yaml.SafeLoader):
    pass


def override(loader, node):
    if isinstance(node, SequenceNode):
        value = loader.construct_sequence(node)
    elif isinstance(node, MappingNode):
        value = loader.construct_mapping(node)
    else:
        raise ValueError("unexpected !override value")
    return {"__override__": True, "value": value}


ComposeLoader.add_constructor("!override", override)


def parsed(path: Path) -> dict:
    return yaml.load(path.read_text(encoding="utf-8"), Loader=ComposeLoader)


def override_value(node):
    if not isinstance(node, dict) or node.get("__override__") is not True:
        raise AssertionError("expected Compose !override node")
    return node["value"]


def interpolated(value: str, name: str) -> bool:
    return isinstance(value, str) and value.startswith(f"${{{name}:?")


def interpolated_present(value: str, name: str) -> bool:
    return isinstance(value, str) and value.startswith(f"${{{name}?")


def native_environment(directory: Path, flag: str, extra: dict[str, str] | None = None) -> dict:
    """Fake values for every name the three stacks interpolate; no daemon is reachable."""
    environment = {
        "PATH": os.environ["PATH"], "HOME": str(directory),
        "DOCKER_CONFIG": str(directory), "COMPOSE_DISABLE_ENV_FILE": "1",
        "DOCKER_HOST": "unix://" + str(directory / "no-daemon.sock"),
        "OCU_PRIVATE_NETWORK": "ocu-test-private", "OCU_PRIVATE_SUBNET": "172.30.0.0/24",
        "OCU_PRIVATE_GATEWAY": "172.30.0.1", "OCU_SANDBOX_NETWORK": "ocu-sandbox",
        "OCU_SANDBOX_SUBNET": "172.31.0.0/24", "OCU_SANDBOX_GATEWAY": "172.31.0.1",
        "OCU_SANDBOX_DNS": "8.8.8.8", "OCU_PROXY_PORT": "8082",
        "OCU_HOST_TZ": HOST_ZONE,
        "OCU_SANDBOX_MESSAGES_ADDRESS": "172.31.0.254",
        "OCU_OFFICE_PROXY_PORT": "8083",
        "OCU_WEBUI_ORIGIN": "http://workbench.test:8082",
        "OCU_WEBUI_AUTH_URL": "http://open-webui:8080/api/v1/ocu/auth",
        "PUBLIC_BASE_URL": "http://workbench.test:8082/ocu",
        "OCU_CHAT_DATA_DIR": str(directory / "chat"),
        "OCU_SKILLS_CACHE_DIR": str(directory / "skills"),
        "OCU_RELEASE_FONTS_DIR": str(directory.parent / "release-fonts"),
        "OCU_OFFICE_FONTS_DIR": str(directory.parent / "operator-fonts"),
        "OCU_PROMPTS_DIR": str(directory.parent / "prompts"),
        "CONTAINER_MEM_LIMIT": "4g", "CONTAINER_CPU_LIMIT": "2.0",
        "CONTAINER_IDLE_TIMEOUT": "259200", "COMMAND_TIMEOUT": "120",
        "SUB_AGENT_TIMEOUT": "3600", "RETENTION_CHECK_INTERVAL_SECONDS": "3600",
        "ADMIN_EMAIL": "admin@fixture.test", "DMXAPI_BASE_URL": "http://provider.fixture/v1",
        "ENABLE_OCU_OFFICE_EDIT": flag, **OFFICE_INPUTS,
    }
    for name in ("MCP_API_KEY", "OCU_INTERNAL_TOKEN", "WEBUI_SECRET_KEY",
                 "POSTGRES_PASSWORD", "ADMIN_PASSWORD", "DMXAPI_API_KEY"):
        environment[name] = "native-fixture-" + name.lower()
    environment.update({name: DEFAULT_RELEASE_IMAGES[role]
                        for role, name in RUNTIME_IMAGE_VARS.items()})
    environment.update(extra or {})
    return environment


def resolved_stacks(directory: Path, flag: str, source: Path | None = None,
                    extra: dict[str, str] | None = None) -> dict:
    source = source or ROOT
    directory.mkdir(parents=True, exist_ok=True)
    empty = directory / "empty.env"
    empty.write_text("", encoding="utf-8")
    environment = native_environment(directory, flag, extra)
    standalone = shutil.which("docker-compose")
    command = [standalone] if standalone else ["docker", "compose"]
    overlay = source / "deploy/production-like-test"
    documents = {}
    for name, project, files in (
        ("core", source, (source / "docker-compose.yml", overlay / "compose.core.override.yml")),
        ("webui", source, (source / "docker-compose.webui.yml", overlay / "compose.webui.override.yml")),
        ("proxy", overlay, (overlay / "compose.proxy.yml",)),
    ):
        argv = [*command, "-p", "ocu-test", "--project-directory", str(project),
                "--env-file", str(empty)]
        for path in files:
            argv.extend(("-f", str(path)))
        result = subprocess.run(
            [*argv, "config", "--format", "json", "--no-env-resolution"],
            cwd=source, env=environment, capture_output=True, text=True, timeout=30,
        )
        if result.returncode:
            raise AssertionError(f"native Compose v2 resolution failed: {result.stderr}")
        # An interpolated name a runtime.env may lack must not warn on every command.
        if "is not set" in result.stderr:
            raise AssertionError(f"native Compose v2 resolution warned: {result.stderr}")
        document = json.loads(result.stdout)
        if any(service.get("env_file") for service in document["services"].values()):
            raise AssertionError("native resolver must not omit service env_file inputs")
        documents[name + ".json"] = document
    return documents


class OverlayStructureTests(unittest.TestCase):
    def test_native_documentserver_topology_and_consumer_contract(self):
        states = []
        with tempfile.TemporaryDirectory(prefix="ocu-native-compose-") as raw:
            for flag in ("false", "true"):
                documents = resolved_stacks(Path(raw) / flag, flag)
                core, webui, proxy = (documents[name + ".json"] for name in ("core", "webui", "proxy"))
                self.assertIn("documentserver", core["services"])
                service = core["services"]["documentserver"]
                self.assertEqual(sum("documentserver" in doc["services"]
                                     for doc in documents.values()), 1)
                self.assertEqual(service["image"], DEFAULT_RELEASE_IMAGES["documentserver"])
                self.assertNotIn("build", service)
                self.assertFalse(service.get("profiles"))
                self.assertFalse(service.get("ports"))
                self.assertFalse(service.get("network_mode"))
                self.assertEqual(set(service["networks"]), {"default"})
                self.assertEqual(core["networks"]["default"]["name"], "ocu-test-private")
                expected_mounts = {
                    "/var/www/onlyoffice/Data": "documentserver-data",
                    "/var/lib/onlyoffice": "documentserver-cache",
                    "/var/log/onlyoffice": "documentserver-logs",
                }
                mounts = [mount for mount in service["volumes"] if mount["type"] == "volume"]
                self.assertEqual({mount["target"]: mount["source"] for mount in mounts},
                                 expected_mounts)
                self.assertEqual(len(mounts), len(expected_mounts))
                for mount in mounts:
                    self.assertEqual(mount["type"], "volume")
                    self.assertIn(mount["source"], core["volumes"])
                binds = [mount for mount in service["volumes"] if mount["type"] == "bind"]
                self.assertEqual({mount["target"]: mount["source"] for mount in binds}, {
                    "/usr/share/fonts/truetype/ocu-release": str(Path(raw) / "release-fonts"),
                    "/usr/share/fonts/truetype/ocu-operator": str(Path(raw) / "operator-fonts"),
                })
                self.assertEqual(len(service["volumes"]), len(mounts) + 2)
                for mount in binds:
                    self.assertIs(mount.get("read_only", False), True)
                    # Compose omits false bind options from normalized JSON.
                    self.assertIs(mount["bind"].get("create_host_path", False), False)
                names = (
                    office_config.OCU_OFFICE_DOCSERVER_URL,
                    office_config.OCU_OFFICE_DOCSERVER_ORIGIN,
                    office_config.OCU_OFFICE_SELF_URL,
                    office_config.OCU_OFFICE_JWT_SECRET,
                )
                environment = core["services"]["computer-use-server"]["environment"]
                for name in names:
                    self.assertTrue(environment.get(name), name)
                    self.assertEqual(environment[name], OFFICE_INPUTS[name])
                jwt = service.get("environment", {})
                self.assertEqual(jwt.get("JWT_ENABLED"), "true")
                self.assertEqual(jwt.get("JWT_SECRET"),
                                 environment[office_config.OCU_OFFICE_JWT_SECRET])
                self.assertEqual(webui["services"]["open-webui"]["environment"]["ENABLE_OCU_OFFICE_EDIT"], flag)
                gateway = proxy["services"]["proxy"]
                self.assertEqual({(str(port["target"]), str(port["published"]))
                                  for port in gateway["ports"]},
                                 {("8082", "8082"), ("8083", "8083")})
                self.assertEqual(len(gateway["ports"]), 2)
                self.assertEqual(gateway["environment"]["OCU_OFFICE_PROXY_LISTEN"], "0.0.0.0:8083")
                self.assertEqual(gateway["environment"]["OCU_OFFICE_PROXY_UPSTREAM"],
                                 environment[office_config.OCU_OFFICE_DOCSERVER_URL])
                self.assertEqual(set(gateway["networks"]), {"default"})
                self.assertEqual(sorted(proxy["services"]), ["messages-ingress", "proxy"])
                ingress = proxy["services"]["messages-ingress"]
                self.assertEqual(ingress["image"], DEFAULT_RELEASE_IMAGES["proxy"])
                self.assertEqual(ingress["image"], gateway["image"])
                self.assertEqual(ingress["entrypoint"], MESSAGES_ENTRYPOINT)
                self.assertEqual(ingress["container_name"], "ocu-test-messages-ingress")
                self.assertEqual(ingress["labels"], {"ocu.role": "messages-ingress"})
                self.assertIn("http://127.0.0.1:8080/healthz", " ".join(ingress["healthcheck"]["test"]))
                self.assertFalse(ingress.get("ports"))
                self.assertEqual(ingress.get("environment"), {"TZ": HOST_ZONE})
                self.assertFalse(ingress.get("env_file"))
                self.assertNotIn("build", ingress)
                self.assertFalse(ingress.get("network_mode"))
                self.assertEqual(set(ingress["networks"]), {"default", "sandbox"})
                self.assertEqual(ingress["networks"]["sandbox"], {"ipv4_address": "172.31.0.254"})
                self.assertFalse((ingress["networks"]["default"] or {}).get("ipv4_address"))
                self.assertEqual(proxy["networks"]["sandbox"]["name"], "ocu-sandbox")
                self.assertIs(proxy["networks"]["sandbox"]["external"], True)
                self.assertEqual(proxy["networks"]["default"]["name"], "ocu-test-private")
                states.append((service, {name: core["volumes"][name] for name in expected_mounts.values()}))
        self.assertEqual(states[0], states[1])

    def test_parsed_overrides_and_local_build_mount_dependencies(self):
        core = parsed(CORE_OVERRIDE)
        webui = parsed(WEBUI_OVERRIDE)
        proxy = parsed(PROXY_COMPOSE)
        self.assertEqual(override_value(core["services"]["computer-use-server"]["ports"]), [])
        self.assertEqual(override_value(webui["services"]["open-webui"]["ports"]), [])
        core_env = override_value(core["services"]["computer-use-server"]["environment"])
        webui_env = override_value(webui["services"]["open-webui"]["environment"])
        for name in REQUIRED_CORE_NAMES:
            self.assertTrue(interpolated(core_env[name], name), name)
        self.assertTrue(interpolated(core_env["SANDBOX_HOST_BIND_IP"], "OCU_SANDBOX_GATEWAY"))
        self.assertEqual(core_env["OCU_PUBLIC_PREFIX"], "/ocu")
        self.assertEqual(core_env["OCU_SANDBOX_NO_AUTOSTART"], "1")
        self.assertTrue(interpolated_present(core_env["OCU_SANDBOX_DNS"], "OCU_SANDBOX_DNS"))
        self.assertEqual(interpolate_value(core_env["OCU_SANDBOX_DNS"], {"OCU_SANDBOX_DNS": ""}), "")
        with self.assertRaises(UnsupportedInterpolation):
            interpolate_value(core_env["OCU_SANDBOX_DNS"], {})
        # Unset defaults to 30; an explicit empty value reaches the server, which refuses it.
        retention = core_env["SANDBOX_RETENTION_DAYS"]
        self.assertEqual(interpolate_value(retention, {}), "30")
        self.assertEqual(interpolate_value(retention, {"SANDBOX_RETENTION_DAYS": ""}), "")
        self.assertEqual(interpolate_value(retention, {"SANDBOX_RETENTION_DAYS": "45"}), "45")
        self.assertTrue(interpolated(webui_env["OCU_INTERNAL_TOKEN"], "OCU_INTERNAL_TOKEN"))
        self.assertEqual(webui_env["ENABLE_OCU_WORKSPACE"], "true")
        # Every provider model is visible to ordinary users without per-model rows (#590).
        self.assertEqual(webui_env["BYPASS_MODEL_ACCESS_CONTROL"], "true")
        self.assertEqual(webui_env["OCU_INTERNAL_URL"], "http://computer-use-server:8081")
        self.assertEqual(webui_env["ORCHESTRATOR_URL"], "http://computer-use-server:8081")
        self.assertEqual(webui_env["OFFLINE_MODE"], "true")
        self.assertEqual(webui_env["ENABLE_VERSION_UPDATE_CHECK"], "false")
        self.assertEqual(webui_env["WHISPER_MODEL_AUTO_UPDATE"], "false")
        self.assertEqual(webui_env["RAG_EMBEDDING_MODEL_AUTO_UPDATE"], "false")
        self.assertEqual(webui_env["RAG_RERANKING_MODEL_AUTO_UPDATE"], "false")
        internal_provider = {"DMXAPI_BASE_URL": "http://lan-model:8000/v1"}
        for setting in ("OPENAI_API_BASE_URL", "RAG_OPENAI_API_BASE_URL"):
            self.assertEqual(interpolate_value(webui_env[setting], internal_provider), "http://lan-model:8000/v1")

        self.assertTrue(interpolated(core["networks"]["default"]["name"], "OCU_PRIVATE_NETWORK"))
        self.assertTrue(interpolated(core["networks"]["default"]["ipam"]["config"][0]["subnet"], "OCU_PRIVATE_SUBNET"))
        self.assertTrue(interpolated(core["networks"]["default"]["ipam"]["config"][0]["gateway"], "OCU_PRIVATE_GATEWAY"))
        self.assertTrue(interpolated(webui["networks"]["default"]["name"], "OCU_PRIVATE_NETWORK"))
        self.assertTrue(interpolated(webui["networks"]["default"]["ipam"]["config"][0]["subnet"], "OCU_PRIVATE_SUBNET"))
        self.assertTrue(interpolated(webui["networks"]["default"]["ipam"]["config"][0]["gateway"], "OCU_PRIVATE_GATEWAY"))
        self.assertTrue(interpolated(proxy["networks"]["default"]["name"], "OCU_PRIVATE_NETWORK"))
        for name in REQUIRED_PROXY_INTERPOLATED:
            self.assertTrue(interpolated(proxy["services"]["proxy"]["environment"][name], name), name)
        self.assertTrue(interpolated(proxy["services"]["proxy"]["image"], "OCU_PROXY_IMAGE"))
        self.assertEqual(proxy["services"]["proxy"]["environment"]["OCU_WEBUI_UPSTREAM"], "http://open-webui:8080")
        self.assertEqual(proxy["services"]["proxy"]["environment"]["OCU_PROXY_UPSTREAM"], "http://computer-use-server:8081")
        self.assertEqual(proxy["services"]["proxy"]["environment"]["OCU_PROXY_LISTEN"], "0.0.0.0:8082")
        age = core["services"]["retention-guard"]["environment"]["CONTAINER_MAX_AGE_HOURS"]
        self.assertEqual(interpolate_value(age, {}), "168")
        self.assertEqual(interpolate_value(age, {"CONTAINER_MAX_AGE_HOURS": ""}), "")
        self.assertEqual(interpolate_value(age, {"CONTAINER_MAX_AGE_HOURS": "24"}), "24")
        colon_default = "${CONTAINER_MAX_AGE_HOURS:-168}"
        self.assertEqual(interpolate_value(colon_default, {"CONTAINER_MAX_AGE_HOURS": ""}), "168")
        self.assertNotEqual(interpolate_value(age, {"CONTAINER_MAX_AGE_HOURS": ""}), "168")
        with self.assertRaises(UnsupportedInterpolation):
            interpolate_value("${CONTAINER_MAX_AGE_HOURS/foo/bar}", {})
        core_context = ROOT / core["services"]["retention-guard"]["build"]["context"]
        self.assertTrue((core_context / "Dockerfile").is_file())
        self.assertTrue((core_context / "stop-overage.sh").is_file())
        mounts = webui["services"]["open-webui-init"]["volumes"]
        self.assertTrue(any("init/run-init.sh:/bootstrap/run-init.sh:ro" in value for value in mounts))
        self.assertTrue(any(value.startswith("./openwebui:") for value in mounts))
        proxy_context = (PROXY_COMPOSE.parent / proxy["services"]["proxy"]["build"]["context"]).resolve()
        self.assertEqual(proxy_context, ROOT / "deploy" / "proxy")
        self.assertTrue((proxy_context / proxy["services"]["proxy"]["build"]["dockerfile"]).is_file())
        self.assertEqual(list(proxy["services"]), ["proxy", "messages-ingress"])
        ingress = proxy["services"]["messages-ingress"]
        self.assertTrue(interpolated(ingress["image"], "OCU_PROXY_IMAGE"))
        self.assertEqual(ingress["entrypoint"], MESSAGES_ENTRYPOINT)
        self.assertTrue(interpolated(ingress["networks"]["sandbox"]["ipv4_address"],
                                     "OCU_SANDBOX_MESSAGES_ADDRESS"))
        self.assertTrue(interpolated(proxy["networks"]["sandbox"]["name"], "OCU_SANDBOX_NETWORK"))
        self.assertIs(proxy["networks"]["sandbox"]["external"], True)
        self.assertNotIn("OCU_INTERNAL_TOKEN", json.dumps(ingress))
        self.assertNotIn("OCU_WEBUI_ORIGIN", json.dumps(ingress))

    def test_webui_overlay_names_no_model_or_provider_literal(self):
        text = WEBUI_OVERRIDE.read_text(encoding="utf-8")
        # ${DMXAPI_BASE_URL} and ${DMXAPI_API_KEY} stay; the provider host must not.
        offending = [line for line in text.splitlines()
                     if "qwen" in line.lower() or "dmxapi.cn" in line.lower()]
        self.assertEqual(offending, [])
        webui = parsed(WEBUI_OVERRIDE)
        webui_env = override_value(webui["services"]["open-webui"]["environment"])
        init_env = webui["services"]["open-webui-init"]["environment"]
        placeholders = {name: webui_env[name] for name in WEBUI_MODEL_NAMES}
        placeholders[INIT_MODEL_NAME] = init_env[INIT_MODEL_NAME]
        for name, value in placeholders.items():
            with self.subTest(name=name):
                # `:-` resolves a missing name silently; bare ${NAME} warns, ${NAME:?} refuses.
                self.assertEqual(value, f"${{{name}:-}}")
                self.assertEqual(interpolate_value(value, {name: "model-a"}), "model-a")
                self.assertEqual(interpolate_value(value, {name: ""}), "")
                self.assertEqual(interpolate_value(value, {}), "")
        provider = {"DMXAPI_BASE_URL": "http://lan-model:8000/v1"}
        self.assertEqual(webui_env["OPENAI_API_BASE_URL"], "${DMXAPI_BASE_URL}")
        self.assertEqual(webui_env["OPENAI_API_KEY"], "${DMXAPI_API_KEY}")
        for setting, expression in (
            ("RAG_OPENAI_API_BASE_URL", "${RAG_OPENAI_API_BASE_URL:-${DMXAPI_BASE_URL}}"),
            ("RAG_OPENAI_API_KEY", "${RAG_OPENAI_API_KEY:-${DMXAPI_API_KEY}}"),
            ("RAG_EXTERNAL_RERANKER_URL", "${RAG_EXTERNAL_RERANKER_URL:-${DMXAPI_BASE_URL}/rerank}"),
            ("RAG_EXTERNAL_RERANKER_API_KEY", "${RAG_EXTERNAL_RERANKER_API_KEY:-${DMXAPI_API_KEY}}"),
        ):
            self.assertEqual(webui_env[setting], expression)
        self.assertEqual(interpolate_value(webui_env["RAG_EXTERNAL_RERANKER_URL"], provider),
                         "http://lan-model:8000/v1/rerank")

    def test_native_compose_resolves_operator_models(self):
        cases = (
            ("absent", {}, {name: "" for name in (*WEBUI_MODEL_NAMES, INIT_MODEL_NAME)}),
            ("empty", {name: "" for name in (*WEBUI_MODEL_NAMES, INIT_MODEL_NAME)},
             {name: "" for name in (*WEBUI_MODEL_NAMES, INIT_MODEL_NAME)}),
            ("given", {"RAG_EMBEDDING_MODEL": "embed-a", "RAG_RERANKING_MODEL": "rerank-a",
                       "PRIMARY_CHAT_MODEL": "chat-a", "DMXAPI_BASE_URL": "http://lan-model:8000/v1"},
             {"RAG_EMBEDDING_MODEL": "embed-a", "RAG_RERANKING_MODEL": "rerank-a",
              "PRIMARY_CHAT_MODEL": "chat-a"}),
        )
        with tempfile.TemporaryDirectory(prefix="ocu-native-models-") as raw:
            for label, extra, expected in cases:
                with self.subTest(case=label):
                    # resolved_stacks refuses a non-zero exit and any "is not set" warning.
                    webui = resolved_stacks(Path(raw) / label, "false", extra=extra)["webui.json"]
                    webui_env = webui["services"]["open-webui"]["environment"]
                    init_env = webui["services"]["open-webui-init"]["environment"]
                    for name in WEBUI_MODEL_NAMES:
                        self.assertEqual(webui_env.get(name), expected[name], name)
                    self.assertEqual(init_env.get(INIT_MODEL_NAME), expected[INIT_MODEL_NAME])
                    base = extra.get("DMXAPI_BASE_URL", "http://provider.fixture/v1")
                    self.assertEqual(webui_env["OPENAI_API_BASE_URL"], base)
                    self.assertEqual(webui_env["RAG_OPENAI_API_BASE_URL"], base)
                    self.assertEqual(webui_env["RAG_EXTERNAL_RERANKER_URL"], base + "/rerank")

    def assert_model_endpoints(self, cases):
        overlay = override_value(parsed(WEBUI_OVERRIDE)["services"]["open-webui"]["environment"])
        with tempfile.TemporaryDirectory(prefix="ocu-native-endpoints-") as raw:
            for label, given, embedding, reranking in cases:
                with self.subTest(case=label):
                    env = {"DMXAPI_BASE_URL": SHARED_URL, "DMXAPI_API_KEY": SHARED_KEY, **given}
                    # resolved_stacks refuses a non-zero exit and any "is not set" warning.
                    webui = resolved_stacks(Path(raw) / label, "false", extra=env)["webui.json"]
                    resolved = webui["services"]["open-webui"]["environment"]
                    expected = {
                        "OPENAI_API_BASE_URL": SHARED_URL,
                        "OPENAI_API_KEY": SHARED_KEY,
                        "RAG_OPENAI_API_BASE_URL": embedding[0],
                        "RAG_OPENAI_API_KEY": embedding[1],
                        "RAG_EXTERNAL_RERANKER_URL": reranking[0],
                        "RAG_EXTERNAL_RERANKER_API_KEY": reranking[1],
                    }
                    for name, value in expected.items():
                        self.assertEqual(resolved.get(name), value, name)
                        # The fake's resolver must agree with real Compose on the same text.
                        self.assertEqual(interpolate_value(overlay[name], env), value, name)

    def test_native_compose_keeps_the_shared_provider_when_endpoints_are_not_given(self):
        empty = {"RAG_OPENAI_API_BASE_URL": "", "RAG_OPENAI_API_KEY": "",
                 "RAG_EXTERNAL_RERANKER_URL": "", "RAG_EXTERNAL_RERANKER_API_KEY": ""}
        self.assert_model_endpoints((
            ("absent", {}, SHARED_EMBEDDING, SHARED_RERANKING),
            ("empty", empty, SHARED_EMBEDDING, SHARED_RERANKING),
        ))

    def test_native_compose_gives_each_model_its_own_endpoint(self):
        embedding_pair = {"RAG_OPENAI_API_BASE_URL": EMBEDDING_URL,
                          "RAG_OPENAI_API_KEY": EMBEDDING_KEY}
        reranker_pair = {"RAG_EXTERNAL_RERANKER_URL": RERANKER_URL,
                         "RAG_EXTERNAL_RERANKER_API_KEY": RERANKER_KEY}
        self.assert_model_endpoints((
            ("all-four", {**embedding_pair, **reranker_pair},
             (EMBEDDING_URL, EMBEDDING_KEY), (RERANKER_URL, RERANKER_KEY)),
            ("embedding-pair", embedding_pair, (EMBEDDING_URL, EMBEDDING_KEY), SHARED_RERANKING),
            ("reranker-pair", reranker_pair, SHARED_EMBEDDING, (RERANKER_URL, RERANKER_KEY)),
            ("embedding-url", {"RAG_OPENAI_API_BASE_URL": EMBEDDING_URL},
             (EMBEDDING_URL, SHARED_KEY), SHARED_RERANKING),
            ("embedding-key", {"RAG_OPENAI_API_KEY": EMBEDDING_KEY},
             (SHARED_URL, EMBEDDING_KEY), SHARED_RERANKING),
            ("reranker-url", {"RAG_EXTERNAL_RERANKER_URL": RERANKER_URL},
             SHARED_EMBEDDING, (RERANKER_URL, SHARED_KEY)),
            ("reranker-key", {"RAG_EXTERNAL_RERANKER_API_KEY": RERANKER_KEY},
             SHARED_EMBEDDING, (SHARED_URL + "/rerank", RERANKER_KEY)),
        ))

    def test_tts_settings_reach_only_the_computer_use_server(self):
        core = parsed(CORE_OVERRIDE)
        core_env = override_value(core["services"]["computer-use-server"]["environment"])
        for name in ("TTS_BASE_URL", "TTS_MODEL", "TTS_VOICE", "TTS_API_KEY"):
            with self.subTest(name=name):
                # `:-` resolves a missing name silently; bare ${NAME} warns on every command.
                self.assertEqual(core_env[name], f"${{{name}:-}}")
                self.assertEqual(interpolate_value(core_env[name], {}), "")
                self.assertEqual(interpolate_value(core_env[name], {name: "given"}), "given")
        # Unset defaults to 120; an explicit empty value reaches the server, which refuses it.
        timeout = core_env["TTS_TIMEOUT_SECONDS"]
        self.assertEqual(timeout, "${TTS_TIMEOUT_SECONDS-120}")
        self.assertEqual(interpolate_value(timeout, {}), "120")
        self.assertEqual(interpolate_value(timeout, {"TTS_TIMEOUT_SECONDS": ""}), "")
        self.assertEqual(interpolate_value(timeout, {"TTS_TIMEOUT_SECONDS": "300"}), "300")
        webui = parsed(WEBUI_OVERRIDE)
        proxy = parsed(PROXY_COMPOSE)
        others = {f"core:{name}": service for name, service in core["services"].items()
                  if name != "computer-use-server"}
        others.update({f"webui:{name}": service for name, service in webui["services"].items()})
        others.update({f"proxy:{name}": service for name, service in proxy["services"].items()})
        for label, service in others.items():
            with self.subTest(service=label):
                self.assertNotIn("TTS_", json.dumps(service))
                self.assertNotIn("env_file", service)

    def test_native_compose_resolves_tts_settings(self):
        key = "tts-key-fixture-not-for-other-services"
        cases = (
            ("unset", {}, {"TTS_TIMEOUT_SECONDS": "120", "TTS_BASE_URL": "", "TTS_API_KEY": ""}),
            ("empty", {"TTS_TIMEOUT_SECONDS": ""}, {"TTS_TIMEOUT_SECONDS": ""}),
            ("set", {"TTS_TIMEOUT_SECONDS": "300", "TTS_BASE_URL": "http://tts.lan/v1",
                     "TTS_MODEL": "breeze-tts-2", "TTS_VOICE": "v", "TTS_API_KEY": key},
             {"TTS_TIMEOUT_SECONDS": "300", "TTS_BASE_URL": "http://tts.lan/v1",
              "TTS_MODEL": "breeze-tts-2", "TTS_VOICE": "v", "TTS_API_KEY": key}),
        )
        with tempfile.TemporaryDirectory(prefix="ocu-native-tts-") as raw:
            for label, extra, expected in cases:
                with self.subTest(case=label):
                    # resolved_stacks refuses a non-zero exit and any "is not set" warning.
                    stacks = resolved_stacks(Path(raw) / label, "false", extra=extra)
                    server = stacks["core.json"]["services"]["computer-use-server"]["environment"]
                    for name, value in expected.items():
                        self.assertEqual(server.get(name), value, name)
                    for document, body in stacks.items():
                        for service, definition in body["services"].items():
                            if (document, service) == ("core.json", "computer-use-server"):
                                continue
                            text = json.dumps(definition)
                            self.assertNotIn("TTS_", text, f"{document}:{service}")
                            self.assertNotIn(key, text, f"{document}:{service}")

    def test_registry_settings_reach_only_the_computer_use_server(self):
        # #753: the skill manager reads the WebUI registry with the shared internal token.
        core = parsed(CORE_OVERRIDE)
        core_env = override_value(core["services"]["computer-use-server"]["environment"])
        url = core_env["MCP_TOKENS_URL"]
        self.assertEqual(url, "${MCP_TOKENS_URL-http://open-webui:8080/api/v1/ocu/skills}")
        self.assertEqual(interpolate_value(url, {}), REGISTRY_URL)
        self.assertEqual(interpolate_value(url, {"MCP_TOKENS_URL": ""}), "")
        self.assertEqual(interpolate_value(url, {"MCP_TOKENS_URL": "http://x.example/y"}),
                         "http://x.example/y")
        self.assertTrue(interpolated(core_env["MCP_TOKENS_API_KEY"], "OCU_INTERNAL_TOKEN"))
        webui = parsed(WEBUI_OVERRIDE)
        proxy = parsed(PROXY_COMPOSE)
        others = {f"core:{name}": service for name, service in core["services"].items()
                  if name != "computer-use-server"}
        others.update({f"webui:{name}": service for name, service in webui["services"].items()})
        others.update({f"proxy:{name}": service for name, service in proxy["services"].items()})
        for label, service in others.items():
            with self.subTest(service=label):
                # By name: WebUI and the proxy legitimately carry OCU_INTERNAL_TOKEN.
                self.assertNotIn("MCP_TOKENS_", json.dumps(service))

    def test_native_compose_resolves_the_registry_settings(self):
        cases = (
            ("unset", {}, REGISTRY_URL),
            ("empty", {"MCP_TOKENS_URL": ""}, ""),
            ("set", {"MCP_TOKENS_URL": "http://x.example/y"}, "http://x.example/y"),
        )
        with tempfile.TemporaryDirectory(prefix="ocu-native-registry-") as raw:
            for label, extra, expected in cases:
                with self.subTest(case=label):
                    # resolved_stacks refuses a non-zero exit and any "is not set" warning.
                    stacks = resolved_stacks(Path(raw) / label, "false", extra=extra)
                    server = stacks["core.json"]["services"]["computer-use-server"]["environment"]
                    self.assertEqual(server.get("MCP_TOKENS_URL"), expected)
                    self.assertEqual(server.get("MCP_TOKENS_API_KEY"), "native-fixture-ocu_internal_token")
                    self.assertEqual(server["MCP_TOKENS_API_KEY"], server["OCU_INTERNAL_TOKEN"])
                    for document, body in stacks.items():
                        for service, definition in body["services"].items():
                            if (document, service) == ("core.json", "computer-use-server"):
                                continue
                            environment = definition.get("environment") or {}
                            for name in ("MCP_TOKENS_API_KEY", "MCP_TOKENS_URL"):
                                self.assertNotIn(name, environment, f"{document}:{service}")

    def test_native_compose_refuses_an_empty_internal_token(self):
        with (tempfile.TemporaryDirectory(prefix="ocu-native-no-token-") as raw,
              self.assertRaises(AssertionError) as raised):
            resolved_stacks(Path(raw), "false", extra={"OCU_INTERNAL_TOKEN": ""})
        self.assertIn("OCU_INTERNAL_TOKEN is required", str(raised.exception))

    def test_vision_settings_reach_no_service(self):
        # The deployment does not provide Vision (#720): a key passed to
        # computer-use-server would reach every sandbox's environment.
        core = parsed(CORE_OVERRIDE)
        core_env = override_value(core["services"]["computer-use-server"]["environment"])
        self.assertEqual([name for name in core_env if name.startswith("VISION_")], [])
        vision = {"VISION_API_KEY": "vision-key-fixture", "VISION_API_URL": "http://vision.lan/v1",
                  "VISION_MODEL": "vision-model-fixture"}
        with tempfile.TemporaryDirectory(prefix="ocu-native-vision-") as raw:
            stacks = resolved_stacks(Path(raw), "false", extra=vision)
        server = stacks["core.json"]["services"]["computer-use-server"]["environment"]
        self.assertEqual([name for name in server if name.startswith("VISION_")], [])
        for document, body in stacks.items():
            for service, definition in body["services"].items():
                text = json.dumps(definition)
                self.assertNotIn("VISION_", text, f"{document}:{service}")
                self.assertNotIn("vision-key-fixture", text, f"{document}:{service}")

    def test_every_overlay_service_requires_the_host_zone(self):
        services = {f"{stack}:{name}": body
                    for stack, path in OVERLAYS.items()
                    for name, body in parsed(path)["services"].items()}
        self.assertIn("core:cleanup", services)
        for label, body in services.items():
            with self.subTest(service=label):
                environment = body.get("environment")
                if isinstance(environment, dict) and environment.get("__override__"):
                    environment = override_value(environment)
                self.assertIsInstance(environment, dict)
                self.assertTrue(interpolated(environment.get("TZ"), "OCU_HOST_TZ"), environment.get("TZ"))
                with self.assertRaises(UnsupportedInterpolation):
                    interpolate_value(environment["TZ"], {})
                self.assertEqual(interpolate_value(environment["TZ"], {"OCU_HOST_TZ": HOST_ZONE}), HOST_ZONE)

    def test_native_compose_gives_every_service_the_host_zone(self):
        with tempfile.TemporaryDirectory(prefix="ocu-native-zone-") as raw:
            for zone in (HOST_ZONE, "Etc/UTC"):
                with self.subTest(zone=zone):
                    stacks = resolved_stacks(Path(raw) / zone.replace("/", "-"), "false",
                                             extra={"OCU_HOST_TZ": zone})
                    started = {f"{document}:{name}": body
                               for document, stack in stacks.items()
                               for name, body in stack["services"].items()}
                    self.assertEqual(set(started), {
                        "core.json:workspace", "core.json:computer-use-server",
                        "core.json:documentserver", "core.json:retention-guard",
                        "webui.json:open-webui", "webui.json:postgres", "webui.json:open-webui-init",
                        "proxy.json:proxy", "proxy.json:messages-ingress",
                    })
                    for label, body in started.items():
                        self.assertEqual(body["environment"].get("TZ"), zone, label)
                        # A bound /etc/localtime makes TZ=UTC return local time (#708 design).
                        targets = [mount.get("target") for mount in body.get("volumes") or []]
                        self.assertFalse([target for target in targets
                                          if target and target.startswith("/etc/localtime")], label)
                    # An initialized cluster keeps the zone initdb wrote; the command overrides it.
                    self.assertEqual(stacks["webui.json"]["services"]["postgres"]["command"], [
                        "postgres", "-c", f"timezone={zone}", "-c", f"log_timezone={zone}",
                    ])

    def test_open_webui_requires_the_prompts_directory(self):
        volumes = parsed(WEBUI_OVERRIDE)["services"]["open-webui"]["volumes"]
        self.assertEqual(len(volumes), 1)
        self.assertTrue(interpolated(volumes[0]["source"], "OCU_PROMPTS_DIR"), volumes[0])
        with self.assertRaises(UnsupportedInterpolation):
            interpolate_value(volumes[0]["source"], {})

    def test_open_webui_sets_exactly_the_nine_workspace_permissions(self):
        webui_env = override_value(parsed(WEBUI_OVERRIDE)["services"]["open-webui"]["environment"])
        permissions = {name: value for name, value in webui_env.items()
                       if name.startswith("USER_PERMISSIONS_")}
        # A dict, so an unquoted YAML true (a bool) fails as well as a missing or extra name.
        self.assertEqual(permissions, dict.fromkeys(WORKSPACE_PERMISSIONS, "true"))
        self.assertNotIn("USER_PERMISSIONS_WORKSPACE_TOOLS_ACCESS", webui_env)
        self.assertEqual([name for name in webui_env
                          if name.startswith("USER_PERMISSIONS_ACCESS_GRANTS_")], [])

    def test_native_compose_mounts_the_prompts_directory_read_only_and_never_config(self):
        with tempfile.TemporaryDirectory(prefix="ocu-native-prompts-") as raw:
            deploy_root = Path(raw) / "deploy-root"
            prompts = deploy_root / "prompts"
            config = deploy_root / "config"
            stacks = resolved_stacks(Path(raw) / "stack", "false",
                                     extra={"OCU_PROMPTS_DIR": str(prompts)})
            webui = stacks["webui.json"]["services"]["open-webui"]
            mounts = [m for m in webui["volumes"] if m["target"] == "/etc/ocu/prompts"]
            self.assertEqual([(m["type"], m["source"], m.get("read_only")) for m in mounts],
                             [("bind", str(prompts), True)])
            # Compose omits false bind options from normalized JSON.
            self.assertIs(mounts[0]["bind"].get("create_host_path", False), False)
            for document, stack in stacks.items():
                for name, body in stack["services"].items():
                    for mount in body.get("volumes") or []:
                        if mount["type"] != "bind":
                            continue
                        source = Path(mount["source"])
                        with self.subTest(service=f"{document}:{name}", source=str(source)):
                            self.assertNotEqual(source, config)
                            self.assertNotIn(config, source.parents)
                            self.assertNotEqual(source.name, "runtime.env")
                            if mount["target"] == "/etc/ocu/prompts":
                                self.assertEqual(f"{document}:{name}", "webui.json:open-webui")
            # Only the stack that mounts the file opts in to installing the filter.
            init_env = stacks["webui.json"]["services"]["open-webui-init"]["environment"]
            self.assertEqual(init_env.get("OCU_ORG_PROMPT_FILTER"), "install")
            self.assertNotIn("OCU_ORG_PROMPT_FILTER", webui.get("environment") or {})

    def test_adopted_local_dependencies_exist(self):
        for path in ADOPTED:
            self.assertTrue(path.is_file(), path)
        core = parsed(CORE_OVERRIDE)
        webui = parsed(WEBUI_OVERRIDE)
        self.assertEqual(
            core["services"]["retention-guard"]["build"]["context"],
            "./deploy/production-like-test/retention",
        )
        mounts = webui["services"]["open-webui-init"]["volumes"]
        self.assertTrue(any("./deploy/production-like-test/init/run-init.sh:/bootstrap/run-init.sh:ro" in value for value in mounts))

    def test_proxy_packaging_copies_only_public_sources(self):
        dockerfile = PROXY_DOCKERFILE.read_text(encoding="utf-8")
        dockerignore = PROXY_DOCKERIGNORE.read_text(encoding="utf-8")
        copies = [
            line.split()[1]
            for line in dockerfile.splitlines()
            if line.startswith("COPY ")
        ]
        self.assertEqual(copies, list(PUBLIC_COPY_SOURCES))
        self.assertTrue(any(line.strip() == "*" for line in dockerignore.splitlines()), dockerignore)
        for source in PUBLIC_COPY_SOURCES:
            self.assertIn(f"!{source}", dockerignore)
        self.assertIn("nginx.conf", dockerignore)
        self.assertIn("runtime/", dockerignore)
        self.assertNotIn("nginx.conf", copies)
        destinations = {
            line.split()[1]: line.split()[2]
            for line in dockerfile.splitlines()
            if line.startswith("COPY ")
        }
        self.assertEqual(destinations["messages-ingress.conf"], MESSAGES_CONFIG)
        self.assertEqual(MESSAGES_ENTRYPOINT[MESSAGES_ENTRYPOINT.index("-c") + 1], MESSAGES_CONFIG)

    def test_messages_ingress_maps_to_the_proxy_image_variable(self):
        deploy = str(ROOT / "deploy")
        if deploy not in sys.path:
            sys.path.insert(0, deploy)
        import release

        self.assertEqual(release.SERVICE_IMAGE_VARS["messages-ingress"], "OCU_PROXY_IMAGE")
        self.assertEqual(release.SERVICE_IMAGE_VARS["proxy"], "OCU_PROXY_IMAGE")

    def test_obsolete_private_binding_patch_is_absent(self):
        patch = ROOT / "deploy" / "production-like-test" / "patches" / "private-sandbox-port-bindings.patch"
        self.assertFalse(patch.exists())
        autostart = ROOT / "deploy" / "production-like-test" / "patches" / "disable-cli-autostart.patch"
        self.assertFalse(autostart.exists())
        claim = (ROOT / "deploy" / "production-like-test" / "scripts" / "write-deployed-version.sh").read_text(encoding="utf-8")
        self.assertNotIn("private-sandbox-port-bindings.patch", claim)

    def test_compose_files_use_no_env_file(self):
        # Compose folds env_file into environment in config output, so the snapshot's
        # hash would never equal the source's and every deploy/up.sh would refuse (#691).
        for path in (ROOT / "docker-compose.yml", ROOT / "docker-compose.webui.yml",
                     CORE_OVERRIDE, WEBUI_OVERRIDE, PROXY_COMPOSE):
            for name, service in parsed(path)["services"].items():
                with self.subTest(file=path.name, service=name):
                    self.assertNotIn("env_file", service)

    def test_single_pass_dollar_interpolation(self):
        env = {"TOKEN": "HOST_VALUE"}
        self.assertEqual(interpolate_value("$${TOKEN}", env), "${TOKEN}")
        self.assertEqual(interpolate_value("$$TOKEN", env), "$TOKEN")
        self.assertEqual(interpolate_value("${TOKEN}", env), "HOST_VALUE")
        self.assertEqual(interpolate_value("$TOKEN", env), "HOST_VALUE")

    def test_nested_default_interpolation(self):
        # Expected values observed from docker-compose v2.40 on the same expressions.
        self.assertEqual(interpolate_value("${A:-${B}}", {"B": "b"}), "b")
        self.assertEqual(interpolate_value("${A:-${B}}", {"A": "", "B": "b"}), "b")
        self.assertEqual(interpolate_value("${A:-${B}}", {"A": "a", "B": "b"}), "a")
        self.assertEqual(interpolate_value("${A-${B}}", {"A": "", "B": "b"}), "")
        self.assertEqual(interpolate_value("${A:-${B}/rerank}", {"B": "b"}), "b/rerank")
        self.assertEqual(interpolate_value("${A:-${B}/x${C:-z}}", {"B": "b"}), "b/xz")
        self.assertEqual(interpolate_value("${A:-${C:-${B}}}", {"B": "b"}), "b")
        self.assertEqual(interpolate_value("${A:-$${B}}", {"B": "b"}), "${B}")
        self.assertEqual(interpolate_value("x${A:-${B}}y${A:-${B}}z", {"B": "b"}), "xbybz")

    def test_nested_default_is_evaluated_even_when_the_outer_name_is_set(self):
        # Compose substitutes the default first, so a required inner name still refuses.
        with self.assertRaises(UnsupportedInterpolation):
            interpolate_value("${A:-${B:?required}}", {"A": "a"})
        with self.assertRaises(UnsupportedInterpolation):
            interpolate_value("${A:-${B/foo/bar}}", {"A": "a"})
        with self.assertRaises(UnsupportedInterpolation):
            interpolate_value("${A:-${B}", {"B": "b"})


if __name__ == "__main__":
    unittest.main()
