#!/usr/bin/env python3
"""Provision password and request-signing credentials for an isolated import."""
import argparse
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import tempfile


def literal(value):
    return "'" + value.replace("'", "''") + "'"


def scram(password):
    salt = secrets.token_bytes(16)
    salted = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 4096)
    client = hmac.digest(salted, b"Client Key", "sha256")
    stored = hashlib.sha256(client).digest()
    server = hmac.digest(salted, b"Server Key", "sha256")
    return f"SCRAM-SHA-256$4096:{b64(salt)}${b64(stored)}:{b64(server)}"


def b64(value):
    return base64.b64encode(value).decode("ascii")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--port", type=int, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    apps = []
    app_sql = ["BEGIN;"]
    for line in args.manifest.read_text().splitlines():
        app, schema = line.split("\t")
        owner, name = app.split("/", 1)
        if not re.fullmatch(r"app_[a-z0-9_]{1,48}", schema):
            raise ValueError("Invalid PostgreSQL application schema")
        role = schema + "_run"
        password = secrets.token_urlsafe(32)
        identity = secrets.token_hex(32)
        apps.append({"owner": owner, "app": name, "schema": schema, "password": password, "identityKey": identity})
        app_sql.extend([
            f"ALTER ROLE {role} PASSWORD {literal(scram(password))};",
            f"GRANT USAGE ON SCHEMA localapp_identity TO {role};",
            f"GRANT EXECUTE ON FUNCTION localapp_identity.user_id() TO {role};",
            "INSERT INTO localapp_identity.signing_keys (role_name, signing_key) "
            f"VALUES ({literal(role)}, decode({literal(identity)}, 'hex')) "
            "ON CONFLICT (role_name) DO UPDATE SET signing_key = EXCLUDED.signing_key;",
        ])
    app_sql.append("COMMIT;")
    platform_password = secrets.token_urlsafe(32)
    app_sql.insert(-1, f"ALTER ROLE localapp_platform PASSWORD {literal(scram(platform_password))};")
    config = {
        "applications": {
            "connectionString": f"postgresql://127.0.0.1:{args.port}/localapp_apps",
            "apps": apps,
        },
        "platformConnectionString": (
            f"postgresql://localapp_platform:{platform_password}@127.0.0.1:{args.port}/localapp_platform"
        ),
    }

    # Persist credentials privately before executing SQL. A lost connection
    # after COMMIT leaves the staged file available for recovery.
    args.output.parent.mkdir(parents=True, exist_ok=True)
    if args.output.exists():
        raise FileExistsError("Choose a different output path to rotate database credentials")
    with tempfile.NamedTemporaryFile(
        mode="w", dir=args.output.parent, prefix=".postgres-credentials-", delete=False,
    ) as output:
        json.dump(config, output)
        output.write("\n")
        output.flush()
        os.fsync(output.fileno())
        staged = Path(output.name)
    subprocess.run(
        ["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", "localapp_apps"],
        input="\n".join(app_sql), text=True, check=True,
    )
    staged.rename(args.output)
    print(f"Configured {len(apps)} application database roles")


if __name__ == "__main__":
    main()
