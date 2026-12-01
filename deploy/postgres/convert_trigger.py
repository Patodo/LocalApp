"""Translate the SQLite row triggers used by LocalApp during a database import."""

import re


TRIGGER = re.compile(
    r"\s*CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?(?P<name>[a-z_]\w*)\s+"
    r"(?P<timing>BEFORE|AFTER)\s+(?P<event>INSERT|UPDATE|DELETE)"
    r"(?:\s+OF\s+(?P<columns>[a-z_]\w*(?:\s*,\s*[a-z_]\w*)*))?"
    r"\s+ON\s+(?P<table>[a-z_]\w*)"
    r"(?:\s+FOR\s+EACH\s+ROW)?"
    r"(?:\s+WHEN\s+(?P<condition>.*?))?\s+BEGIN\s+(?P<body>.*?)\s+END\s*;?\s*",
    re.I | re.S | re.ASCII,
)

SQLITE_TIME = re.compile(r"\bstrftime\('%Y-%m-%dT%H:%M:%fZ',\s*'now'\)", re.I)
SQLITE_DATETIME = re.compile(r"\bdatetime\(\s*'now'\s*\)", re.I)
IS_COMPARISON = re.compile(
    r"\bIS\s+(?:(NOT)\s+)?(?=(?:OLD|NEW)\.[a-z_]\w*|'(?:[^']|'')*')",
    re.I | re.ASCII,
)
UNSUPPORTED = re.compile(
    r"\b(?:json_extract|json_each|strftime|datetime|rowid|raise)\b|\bINSERT\s+OR\b",
    re.I,
)


def identifier(value):
    return '"' + value.replace('"', '""') + '"'


def convert_is_comparisons(sql):
    return IS_COMPARISON.sub(
        lambda match: "IS DISTINCT FROM " if match[1] else "IS NOT DISTINCT FROM ",
        sql,
    )


def convert_trigger(sql, schema):
    match = TRIGGER.fullmatch(sql)
    if not match:
        raise ValueError("Unsupported SQLite trigger declaration")
    trigger = match.groupdict()
    event = trigger["event"].upper()
    return_row = "OLD" if event == "DELETE" else "NEW"
    table = f'{identifier(schema)}.{identifier(trigger["table"])}'
    function_name = f'{identifier(schema)}.{identifier("_trigger_" + trigger["name"])}'
    name = identifier(trigger["name"])
    where = trigger["condition"]

    if trigger["columns"]:
        event += " OF " + ", ".join(identifier(col.strip()) for col in trigger["columns"].split(","))
    if where:
        where = convert_is_comparisons(where)

    body = SQLITE_TIME.sub(
        lambda _: """to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')""",
        convert_is_comparisons(trigger["body"]),
    )
    body = SQLITE_DATETIME.sub(
        lambda _: "to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')",
        body,
    )
    body = re.sub(
        r"\bSELECT\s+RAISE\(ABORT,\s*('(?:[^']|'')*')\);",
        r"RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = \1;",
        body,
        flags=re.I,
    )
    if trigger["name"] in {"initial_subtask_progress", "subtask_history_changed"}:
        body = convert_subtask_history(body)
    if trigger["name"] == "trg_work_item_stage_collaboration_commands":
        body = re.sub(r"\browid\b", "_sqlite_rowid", body, flags=re.I)
        body = re.sub(r"\bMIN\s*\(", "LEAST(", body, flags=re.I)
        body = re.sub(r"\bMAX\s*\(", "GREATEST(", body, flags=re.I)
        body = convert_round(body)
    unsupported_body = UNSUPPORTED.sub(lambda token: "" if token[0].upper() == "RAISE" else token[0], body)
    if UNSUPPORTED.search(unsupported_body) or re.search(r"\bRAISE\s*\(", body, re.I):
        raise ValueError(f'{trigger["name"]}: requires a PostgreSQL trigger translation')
    if "$localapp_trigger$" in body or (where and "$localapp_trigger$" in where):
        raise ValueError("Unexpected PostgreSQL dollar quote in SQLite trigger")

    # PostgreSQL trigger WHEN does not permit subqueries. Keeping the condition
    # inside the function preserves checks such as the issue parent lookup.
    if where:
        body = f"IF {where} THEN\n{body}\nEND IF;"
    return f"""CREATE FUNCTION {function_name}() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog, {identifier(schema)} AS $localapp_trigger$
BEGIN
{body}
RETURN {return_row};
END;
$localapp_trigger$;
REVOKE ALL ON FUNCTION {function_name}() FROM PUBLIC;
CREATE TRIGGER {name} {trigger["timing"].upper()} {event} ON {table}
FOR EACH ROW EXECUTE FUNCTION {function_name}();
"""


def convert_subtask_history(body):
    def extract(match):
        source, field = match.groups()
        value = f"({source} ->> '{field}')"
        # The SQLite source stores JSON booleans and compares missing values
        # as NULL. PostgreSQL needs a boolean when evaluating CASE predicates.
        return f"{value}::boolean" if field == "done" else value

    body = re.sub(
        r"json_extract\(((?:[a-z_]\w*\.)?value),\s*'\$\.(id|title|done)'\)",
        extract,
        body,
        flags=re.I,
    )
    body = re.sub(r"json_each\((NEW|OLD)\.subtasks\)", r"jsonb_array_elements(\1.subtasks::jsonb)", body)
    body = re.sub(r"(\(o\.value ->> 'done'\)::boolean),\s*0\)", r"\1, false)", body)
    return body


def convert_round(body):
    # SQLite accepts round(real, digits). PostgreSQL requires the first
    # argument of that overload to be numeric.
    parts = []
    start = 0
    tokens = re.compile(r"'(?:[^']|'')*'|\bROUND\s*\(|[(),]", re.I)
    call_depths = []
    depth = 0
    for token in tokens.finditer(body):
        text = token[0]
        if text.upper().startswith("ROUND"):
            depth += 1
            call_depths.append(depth)
            parts.append(body[start:token.end()] + "(")
            start = token.end()
        elif text == "(":
            depth += 1
        elif text == ")":
            depth -= 1
        elif text == "," and call_depths and depth == call_depths[-1]:
            parts.append(body[start:token.start()] + ")::numeric")
            start = token.start()
            call_depths.pop()
    return "".join(parts) + body[start:]
