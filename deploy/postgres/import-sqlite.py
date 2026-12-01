#!/usr/bin/env python3
"""Stream a consistent SQLite snapshot as a transactional psql import."""
import argparse
from collections import defaultdict
from itertools import groupby
from pathlib import Path
import re
import sqlite3
import sys

from convert_trigger import convert_trigger, identifier as ident


TOKEN = re.compile(r"""'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|/\*.*?\*/|\bCHECK\b|[()]""", re.I | re.S)
TYPES = {"TEXT": "text", "INTEGER": "bigint", "REAL": "double precision", "BLOB": "bytea"}
SQLITE_NOW = "to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')"


def checks(ddl):
    depth = 0
    start = None
    pending = False
    for token in TOKEN.finditer(ddl):
        value = token[0].upper()
        if value == "CHECK":
            pending = True
        elif value == "(":
            depth += 1
            if pending:
                start = (depth, token.start())
                pending = False
        elif value == ")":
            if start and start[0] == depth:
                expression = re.sub(
                    r'\b(json_valid|json_type)\(\s*([a-z_]\w*|"(?:""|[^"])*")\s*\)',
                    lambda match: (
                        f"({match[2]} IS JSON)" if match[1].lower() == "json_valid"
                        else f"jsonb_typeof({match[2]}::jsonb)"
                    ),
                    ddl[start[1]:token.end()],
                    flags=re.I,
                )
                expression = re.sub(
                    r"\btypeof\(([a-z_]\w*)\)\s*=\s*'integer'",
                    r"(\1 IS NOT NULL)",
                    expression,
                    flags=re.I,
                )
                expression = re.sub(
                    r"\bjson_extract\(([a-z_]\w*),\s*'\$\.([a-z_]\w*)'\)\s*=\s*('(?:[^']|'')*'|-?\d+)",
                    lambda match: (
                        f"({match[1]}::jsonb -> '{match[2]}' = "
                        f"to_jsonb({match[3]}{'::text' if match[3].startswith(chr(39)) else '::numeric'}))"
                    ),
                    expression,
                    flags=re.I,
                )
                expression = re.sub(
                    r"\b([a-z_]\w*)\s+NOT\s+GLOB\s+'\*\[\^0-9a-f\]\*'",
                    r"(\1 !~ '[^0-9a-f]')",
                    expression,
                    flags=re.I,
                )
                expression = re.sub(r"\binstr\s*\(", "strpos(", expression, flags=re.I)
                expression = re.sub(r"\bchar\((\d+)\)", r"chr(\1)", expression, flags=re.I)
                expression = re.sub(r"\bjson_array_length\(([a-z_]\w*)\)", r"jsonb_array_length(\1::jsonb)", expression, flags=re.I)
                expression = re.sub(
                    r"\bdate\(([a-z_]\w*)(?:,\s*'\+0 days')?\)\s+IS\s+\1\b",
                    lambda match: (
                        f"(CASE WHEN {match[1]} IS NULL THEN true "
                        f"WHEN pg_input_is_valid({match[1]}, 'date') "
                        f"THEN to_char({match[1]}::date, 'YYYY-MM-DD') = {match[1]} ELSE false END)"
                    ),
                    expression,
                    flags=re.I,
                )
                yield expression
                start = None
            depth -= 1


def default_sql(value):
    if value.upper() == "CURRENT_TIMESTAMP" or re.fullmatch(r"datetime\('now'\)", value, re.I):
        return SQLITE_NOW
    if re.fullmatch(r"strftime\('%Y-%m-%dT%H:%M:%fZ',\s*'now'\)", value, re.I):
        return """to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')"""
    if re.fullmatch(r"""NULL|TRUE|FALSE|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|'(?:[^']|'')*'""", value, re.I):
        return value
    if re.fullmatch(r'"(?:[^"]|"")*"', value):
        return "'" + value[1:-1].replace('""', '"').replace("'", "''") + "'"
    raise ValueError(f"Unsupported SQLite default expression: {value}")


def copy_value(value):
    if value is None:
        return r"\N"
    if isinstance(value, bytes):
        value = r"\x" + value.hex()
    elif isinstance(value, str) and "\0" in value:
        raise ValueError("PostgreSQL text cannot preserve an embedded NUL")
    return str(value).replace("\\", r"\\").replace("\t", r"\t").replace("\r", r"\r").replace("\n", r"\n")


def copy_table(db, table, names, expected_count):
    selection = ", ".join(ident(name) for name in names)
    print(f"COPY {ident(table)} ({selection}) FROM STDIN;")
    count = 0
    for row in db.execute(f"SELECT {selection} FROM {ident(table)}"):
        print("\t".join(map(copy_value, row)))
        count += 1
    print(r"\.")
    if count != expected_count:
        raise ValueError(f"Unexpected row count for {table}")
    print(f"DO $$ BEGIN IF (SELECT count(*) FROM {ident(table)}) <> {count} "
          "THEN RAISE EXCEPTION 'Imported row count mismatch'; END IF; END $$;")


def index_sql(db, table):
    for _, name, unique, origin, partial in db.execute(f"PRAGMA index_list({ident(table)})"):
        if origin == "pk":
            continue
        ddl = db.execute("SELECT sql FROM sqlite_master WHERE type='index' AND name=?", (name,)).fetchone()
        if ddl and ddl[0]:
            yield ddl[0].rstrip(";") + ";"
            continue
        columns = [row[2] for row in db.execute(f"PRAGMA index_info({ident(name)})")]
        if not unique or partial or any(col is None for col in columns):
            raise ValueError(f"Unsupported SQLite index: {name}")
        yield f"ALTER TABLE {ident(table)} ADD UNIQUE ({', '.join(map(ident, columns))});"


def foreign_keys(db, table):
    keys = db.execute(f"PRAGMA foreign_key_list({ident(table)})").fetchall()
    if not keys:
        return
    invalid = {row[3] for row in db.execute(f"PRAGMA foreign_key_check({ident(table)})")}
    for key, group in groupby(sorted(keys), key=lambda row: row[0]):
        rows = list(group)
        _, _, target, _, _, update, delete, match = rows[0]
        columns = ", ".join(ident(row[3]) for row in rows)
        targets = [row[4] for row in rows]
        target_cols = f" ({', '.join(map(ident, targets))})" if all(targets) else ""
        if match != "NONE":
            raise ValueError(f"Unsupported foreign key match rule: {match}")
        if key in invalid:
            print(f"Existing SQLite foreign key violations retained in {table} (key {key})", file=sys.stderr)
        validation = " NOT VALID" if key in invalid else ""
        yield (f"ALTER TABLE {ident(table)} ADD FOREIGN KEY ({columns}) "
               f"REFERENCES {ident(target)}{target_cols} ON UPDATE {update} ON DELETE {delete}{validation};")


def export(db, schema):
    db.execute("BEGIN")
    tables = db.execute(
        "SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name"
    ).fetchall()
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='view' LIMIT 1").fetchone():
        raise ValueError("SQLite views require a PostgreSQL definition before import")
    print("\\set ON_ERROR_STOP on\nBEGIN;\nSET LOCAL standard_conforming_strings TO on;")
    print(f"SET LOCAL search_path TO {ident(schema)}, pg_catalog;")
    for table, ddl in tables:
        if re.search(r"\b(?:VIRTUAL TABLE|WITHOUT ROWID|COLLATE|DEFERRABLE)\b", ddl, re.I):
            raise ValueError(f"Unsupported SQLite table option: {table}")
        columns = db.execute(f"PRAGMA table_xinfo({ident(table)})").fetchall()
        pk = [column[1] for column in sorted(columns, key=lambda column: column[5]) if column[5]]
        identity = pk[0] if len(pk) == 1 and any(c[1] == pk[0] and c[2].upper() == "INTEGER" for c in columns) else None
        defs = []
        for _, name, affinity, required, default, _, hidden in columns:
            if hidden or affinity.upper() not in {*TYPES, ""}:
                raise ValueError(f"Unsupported SQLite column: {table}.{name} ({affinity})")
            if not affinity:
                values = {r[0] for r in db.execute(f"SELECT DISTINCT typeof({ident(name)}) FROM {ident(table)}")} - {"null"}
                if not values <= {"text"}:
                    raise ValueError(f"SQLite column {table}.{name} needs an explicit type mapping: {sorted(values)}")
            datatype = TYPES.get(affinity.upper(), "text")
            definition = f"{ident(name)} {datatype}"
            if name == identity:
                definition += " GENERATED BY DEFAULT AS IDENTITY"
            elif default is not None:
                definition += " DEFAULT " + default_sql(default)
            if required:
                definition += " NOT NULL"
            defs.append(definition)
        if pk:
            defs.append(f"PRIMARY KEY ({', '.join(map(ident, pk))})")
        defs.extend("CHECK " + constraint for constraint in checks(ddl))
        if table == "work_item_stage_collaboration_commands":
            defs.append("_sqlite_rowid bigint GENERATED ALWAYS AS IDENTITY UNIQUE")
        print(f"CREATE TABLE {ident(table)} ({', '.join(defs)});")
        copy_table(db, table, [c[1] for c in columns], db.execute(f"SELECT count(*) FROM {ident(table)}").fetchone()[0])
        if identity:
            max_id = db.execute(f"SELECT max({ident(identity)}) FROM {ident(table)}").fetchone()[0] or 0
            if re.search(r"\bAUTOINCREMENT\b", ddl, re.I):
                row = db.execute("SELECT seq FROM sqlite_sequence WHERE name=?", (table,)).fetchone()
                if row:
                    max_id = max(max_id, row[0])
            print(f"ALTER TABLE {ident(table)} ALTER COLUMN {ident(identity)} RESTART WITH {max(1, max_id + 1)};")
        for sql in index_sql(db, table):
            print(sql)
    for table, _ in tables:
        for sql in foreign_keys(db, table):
            print(sql)
    for trigger, in db.execute("SELECT sql FROM sqlite_master WHERE type='trigger' ORDER BY rowid"):
        print(convert_trigger(trigger, schema))
    print("COMMIT;")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sqlite_file", type=Path)
    parser.add_argument("schema")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", args.schema):
        parser.error("schema must be a lowercase PostgreSQL identifier")
    database = args.sqlite_file.resolve().as_uri() + "?mode=ro"
    try:
        with sqlite3.connect(database, uri=True) as db:
            export(db, args.schema)
    except (ValueError, sqlite3.Error) as error:
        print(f"Import source could not be converted: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
