#!/usr/bin/env python3
"""Validate the final fnOS store FPK, not just its intermediate directory."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
import ssl
import struct
import sys
import tarfile
from pathlib import Path


class PackageError(RuntimeError):
    pass


def require(condition: bool, message: str) -> None:
    if not condition:
        raise PackageError(message)


def parse_manifest(data: bytes) -> dict[str, str]:
    result: dict[str, str] = {}
    for raw_line in data.decode("utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        require("=" in line, f"Invalid manifest line: {raw_line}")
        key, value = line.split("=", 1)
        result[key.strip()] = value.strip()
    return result


def png_dimensions(data: bytes, name: str) -> tuple[int, int]:
    require(data.startswith(b"\x89PNG\r\n\x1a\n"), f"{name} is not PNG")
    require(len(data) >= 24, f"{name} is truncated")
    require(data[12:16] == b"IHDR", f"{name} has no IHDR")
    return struct.unpack(">II", data[16:24])


def verify_icon(data: bytes, name: str, expected: tuple[int, int]) -> None:
    require(len(data) <= 1024 * 1024, f"{name} exceeds 1024 KB")
    require(png_dimensions(data, name) == expected, f"{name} must be {expected[0]}x{expected[1]}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fpk", type=Path)
    parser.add_argument("--app-name", required=True)
    parser.add_argument("--gateway-name", required=True)
    parser.add_argument("--arch", choices=("x86", "arm"), required=True)
    parser.add_argument("--source-manifest", type=Path, required=True)
    parser.add_argument("--allow-unsigned", action="store_true")
    parser.add_argument("--runtime", choices=("socket", "cgi"), default="socket")
    parser.add_argument("--allow-root", action="store_true")
    parser.add_argument("--expected-version")
    args = parser.parse_args()

    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", args.app_name) is not None, "Invalid registered appname")
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*", args.gateway_name) is not None, "Gateway appname must be URL-safe and contain no dots")
    require(args.fpk.is_file(), f"Missing package: {args.fpk}")

    with tarfile.open(args.fpk, "r:gz") as outer:
        outer_names = set(outer.getnames())

        def outer_bytes(name: str) -> bytes:
            require(name in outer_names, f"FPK is missing {name}")
            member = outer.getmember(name)
            require(member.isfile(), f"FPK entry is not a file: {name}")
            stream = outer.extractfile(member)
            require(stream is not None, f"Cannot read {name}")
            return stream.read()

        manifest = parse_manifest(outer_bytes("manifest"))
        source_manifest = parse_manifest(args.source_manifest.read_bytes())
        require(manifest.get("appname") == args.app_name, "manifest.appname does not match the registered application")
        expected_version = args.expected_version or source_manifest.get("version")
        require(manifest.get("version") == expected_version, "FPK version differs from the expected package version")
        require(manifest.get("platform") == args.arch, f"FPK platform must be {args.arch}")
        require(manifest.get("source") == "thirdparty", "source must be thirdparty")
        require(manifest.get("desktop_uidir") == "ui", "desktop_uidir must be ui")
        require(manifest.get("disable_authorization_path") == "false", "User directory authorization must remain available")
        for field in ("display_name", "desc", "maintainer", "maintainer_url", "os_min_version"):
            require(bool(manifest.get(field)), f"manifest.{field} is required")

        privilege = json.loads(outer_bytes("config/privilege"))
        actual_runtime_user = privilege.get("defaults", {}).get("run-as")
        if args.allow_root:
            require(actual_runtime_user == "root", "Root CGI variant must explicitly run as root")
        else:
            require(actual_runtime_user == "package", "Store package must run as package, not root")
        resource = json.loads(outer_bytes("config/resource"))
        scopes = set(resource.get("api-scope", []))
        require({"trim.file.userAccess", "trim.file.userAcl", "trim.file.path"} <= scopes, "Required file authorization scopes are missing")

        verify_icon(outer_bytes("ICON.PNG"), "ICON.PNG", (64, 64))
        verify_icon(outer_bytes("ICON_256.PNG"), "ICON_256.PNG", (256, 256))

        app_tgz = outer_bytes("app.tgz")
        with tarfile.open(fileobj=io.BytesIO(app_tgz), mode="r:gz") as app:
            app_names = set(app.getnames())

            def app_bytes(name: str) -> bytes:
                require(name in app_names, f"app.tgz is missing {name}")
                member = app.getmember(name)
                require(member.isfile(), f"app.tgz entry is not a file: {name}")
                stream = app.extractfile(member)
                require(stream is not None, f"Cannot read app.tgz:{name}")
                return stream.read()

            ui_config_raw = app_bytes("ui/config")
            ui_config = json.loads(ui_config_raw)
            entry_id = manifest.get("desktop_applaunchname")
            require(entry_id == f"{args.app_name}.main", "desktop_applaunchname must retain the registered appname prefix")
            entries = ui_config.get(".url", {})
            require(entry_id in entries, "desktop_applaunchname does not match app/ui/config")
            require(len(entries) == 1, "The store package should expose exactly one editor entry")
            entry = entries[entry_id]
            if args.runtime == "socket":
                expected_prefix = f"/app/{args.gateway_name}"
                require(entry.get("gatewayPrefix") == expected_prefix, "gatewayPrefix must use the URL-safe gateway name")
                require(entry.get("url") == expected_prefix, "Entry url must use the URL-safe gateway name")
                require("." not in expected_prefix, "Public gateway path must not contain dots")
                require(entry.get("gatewaySocket") == "app.sock", "gatewaySocket must be app.sock")
            else:
                expected_prefix = f"/cgi/ThirdParty/{args.app_name}"
                require(entry.get("url") == expected_prefix + "/index.cgi/", "CGI entry url must use index.cgi/")
                require("gatewayPrefix" not in entry and "gatewaySocket" not in entry, "CGI entry must not register a gateway socket")
                require(manifest.get("ctl_stop") == "false", "On-demand CGI package must hide resident-service controls")
            require(entry.get("type") == "iframe", "Desktop entry must remain an iframe")
            require(entry.get("title") == "文档编辑器", "Unexpected store display title")
            require(entry.get("allUsers") is True, "The per-user editor entry should be available to all users")
            require(entry.get("icon") == "images/icon_{0}.png", "Unexpected entry icon pattern")
            require(isinstance(entry.get("fileTypes"), list) and entry["fileTypes"], "fileTypes must not be empty")

            for size in (64, 256):
                icon = f"ui/images/icon_{size}.png"
                verify_icon(app_bytes(icon), icon, (size, size))
                # fnOS may request entry icons through the public gateway. Keep
                # the official UI files and their routed static copies in sync.
                routed_icon = f"ui/dist/ui/images/icon_{size}.png"
                verify_icon(app_bytes(routed_icon), routed_icon, (size, size))
                require(app_bytes(icon) == app_bytes(routed_icon), f"Routed icon differs from {icon}")

            require(b"<div id=\"root\"></div>" in app_bytes("ui/dist/index.html"), "Frontend index.html is incomplete")
            scripts = b"\n".join(app_bytes(name) for name in sorted(app_names) if name.startswith("ui/dist/assets/") and name.endswith(".js"))
            if args.runtime == "socket":
                require(args.gateway_name.encode() in scripts, "Compiled frontend does not contain the safe gateway name")
            else:
                require(expected_prefix.encode() in scripts, "Compiled frontend does not contain the CGI application path")
                for cgi in ("index.cgi", "api.cgi"):
                    require(bool(app.getmember(f"ui/{cgi}").mode & 0o111), f"ui/{cgi} must be executable")
                    require(b"-cgi" in app_bytes(f"ui/{cgi}"), f"ui/{cgi} does not invoke on-demand mode")
            old_public_route = f"/app/{args.app_name}".encode()
            if b"." in args.app_name.encode():
                require(old_public_route not in scripts, "Compiled frontend still contains the old dotted public route")
                require(old_public_route not in ui_config_raw, "UI config still contains the old dotted public route")

            server = app_bytes("server")
            require(server[:4] == b"\x7fELF", "app/server must be an ELF binary")
            require(len(server) > 20 and server[4] == 2, "app/server must be 64-bit")
            machine = struct.unpack("<H", server[18:20])[0]
            expected_machine = 62 if args.arch == "x86" else 183
            require(machine == expected_machine, f"app/server architecture does not match {args.arch}")
            require(bool(app.getmember("server").mode & 0o111), "app/server must be executable")

        for command in ("main", "install_init", "install_callback", "upgrade_init", "upgrade_callback", "uninstall_init", "uninstall_callback", "config_init", "config_callback"):
            name = f"cmd/{command}"
            require(name in outer_names, f"Missing lifecycle script {name}")
            require(bool(outer.getmember(name).mode & 0o111), f"Lifecycle script must be executable: {name}")

        forbidden = {"developer.key", "developer.csr", "id_rsa", "id_ed25519", ".env"}
        for name in outer_names:
            require(Path(name).name.lower() not in forbidden, f"Sensitive file must not be packaged: {name}")
            require(not name.endswith(".key"), f"Private key must not be packaged: {name}")

        checksums = json.loads(outer_bytes("META-INF/checksums.json"))
        require(checksums.get("hash") == "sha256", "Only SHA256 package checksums are accepted")
        files = checksums.get("files", [])
        require(bool(files), "Package checksum list is empty")
        for item in files:
            data = outer_bytes(item["path"])
            actual = hashlib.sha256(data).hexdigest()
            require(actual == item.get("sha256"), f"Checksum mismatch: {item['path']}")

        signed = "META-INF/signature.json" in outer_names and "META-INF/developer.crt" in outer_names
        if not args.allow_unsigned:
            require(signed, "Formal store package must include signature.json and developer.crt")
        if signed:
            signature = json.loads(outer_bytes("META-INF/signature.json"))
            require(signature.get("algorithm") == "RSA-SHA256", "Unexpected package signature algorithm")
            require(bool(signature.get("signature")), "Package signature is empty")
            certificate = outer_bytes("META-INF/developer.crt")
            der = ssl.PEM_cert_to_DER_cert(certificate.decode("ascii"))
            fingerprint = hashlib.sha256(der).hexdigest()
            require(signature.get("certificate_sha256") == fingerprint, "Signature certificate fingerprint mismatch")

    print(
        f"OK {args.arch}: app={args.app_name}, version={manifest['version']}, runtime={args.runtime}, "
        f"icons=64/256+routed, "
        f"checksums={len(files)}, signed={signed}, bytes={args.fpk.stat().st_size}"
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (PackageError, KeyError, json.JSONDecodeError, tarfile.TarError, OSError) as error:
        print(f"FPK verification failed: {error}", file=sys.stderr)
        raise SystemExit(1)
