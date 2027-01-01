"""GitHub-hosted PR DB job only. Runs between local startup and the normal full reset."""
import hashlib
import os
from pathlib import Path
import re
import subprocess

PINS = {
    "migrations/0518_sterile_item_used_up.sql": "662dac72961da7e022b56412aecb72b6a0c4f704a72209b3f60faa822edae902",
    "rollbacks/0518_sterile_item_used_up.down.sql": "fcc40f9ffb6d4c0ae9790a1e16e64a5eb325bdc2fe374ea0cec9c1bfb2b26501",
    "migrations/0547_chart_write_preconditions.sql": "26858719332c2b8eac55b3731b5d9436f040e5d8a352bba88057bbfb315a39c7",
    "rollbacks/0547_chart_write_preconditions.down.sql": "a6a06d036cacb1647bd2bbcc06fd4bbcaf6a16ba7f3112f7bae7485900d19873",
    "migrations/0558_chart_completion_state.sql": "5c3c8a6b5b9623d4c36e3487a0b94093e073d0ade76fc904c2d1e4dd2d1062eb",
    "rollbacks/0558_chart_completion_state.down.sql": "1ffbd453d2ae68320b5985c30aa6de869eebfe95d134d534246ad0c3ec10e7f8",
}
PROBES = {
    "0518": "to_regprocedure('public.set_sterile_item_used_up(uuid,uuid,boolean)') is not null",
    "0547": "to_regprocedure('public.set_next_session_note(uuid,uuid,text,text)') is not null",
    "0558": """to_regclass('public.session_chart_events') is not null
        and exists (select from information_schema.columns where table_schema='public'
                    and table_name='sessions' and column_name='chart_completion_tracked')""",
}


def require(ok, reason):
    if not ok:
        raise SystemExit("HOLD " + reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def command(*args, data=b''):
    return subprocess.run(args, input=data, stdout=subprocess.PIPE,
                          timeout=55, check=True).stdout


def plan(files):
    steps = []
    for version in PROBES:
        paths = [p for p in PINS if Path(p).name.startswith(version + '_')]
        matches = {p for p in files if Path(p).name.startswith(version + '_')}
        if not matches:
            continue
        require(matches == set(paths), 'missing pair or version collision ' + version)
        for p in paths:
            require(digest(files[p]) == PINS[p], 'changed SQL ' + p)
        steps.append((version, files[paths[0]], files[paths[1]]))
    return steps


def rehearse(steps, sql, fingerprint):
    def probe(version, expected):
        require(sql("select " + PROBES[version]) == expected, 'state ' + version)
    before = fingerprint()
    for version, _, down in reversed(steps):
        probe(version, 't')
        sql(down)
        probe(version, 'f')
        if version == '0558':
            require(sql("select to_regclass('public.session_chart_events') is null and "
                        "not exists (select from information_schema.columns where "
                        "table_schema='public' and table_name='sessions' and "
                        "column_name='chart_completion_tracked')") == 't', 'partial rollback')
    for version, up, _ in steps:
        sql(up)
        probe(version, 't')
    require(before == fingerprint(), 'restored schema or privileges differ')
    return before


def main():
    env = os.environ
    for key, expected in {
        'GITHUB_ACTIONS': 'true', 'QUALIFY_RUNNER': 'github-hosted',
        'RUNNER_OS': 'Linux', 'GITHUB_EVENT_NAME': 'pull_request',
        'GITHUB_REPOSITORY': 'SaiSamyukthVemuri/Hone',
    }.items():
        require(env.get(key) == expected, key)
    require(not any(env.get(k) for k in ('DOCKER_HOST', 'DOCKER_CONTEXT', 'SUPABASE_ACCESS_TOKEN',
                                         'SUPABASE_DB_PASSWORD', 'PGSERVICE')), 'external environment')
    head = env['QUALIFY_HEAD']
    merge = env['GITHUB_SHA']
    require(all(re.fullmatch('[a-f0-9]{40}', s) for s in (head, merge)), 'commit format')
    require(command('git', 'rev-parse', 'HEAD').decode().strip() == merge, 'checkout drift')
    parents = command('git', 'cat-file', 'commit', merge).split(b'\n\n', 1)[0].splitlines()
    require([p for p in parents if p.startswith(b'parent ')][1:] == [b'parent '+head.encode()],
            'unexpected PR merge parent')
    root = Path('supabase')
    files = {}
    for folder in ('migrations', 'rollbacks'):
        directory = root / folder
        require(directory.resolve() == Path.cwd() / directory, 'symlinked directory')
        for path in directory.glob('*.sql'):
            require(path.is_file() and not path.is_symlink(), 'SQL path')
            files[str(path.relative_to(root))] = path.read_bytes()
    steps = plan(files)
    if not steps:
        print('No registered migration pair in this checkout')
        return
    require(not (root / '.temp/project-ref').exists(), 'linked workspace')
    docker = ('docker', '--host=unix:///var/run/docker.sock')
    cid = command(*docker, 'inspect', '--type=container', '-f', '{{.Id}}',
                  'supabase_db_Hone-0162').decode().strip()
    require(re.fullmatch('[0-9a-f]{64}', cid), 'container identity')
    local = (*docker, 'exec', '-i', cid)

    def sql(statement):
        return command(*local, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres',
                       '-h', '/var/run/postgresql', '-d', 'postgres',
                       data=statement.encode() if isinstance(statement, str) else statement).decode().strip()

    def fingerprint():
        dump = command(*local, 'pg_dump', '-U', 'postgres', '-h', '/var/run/postgresql',
                       '-d', 'postgres', '--schema-only', '-n', 'public')
        require(b'CREATE TABLE public.sessions' in dump, 'empty dump')
        return digest(b'\n'.join(line for line in dump.splitlines()
                                 if not line.startswith((b'\\restrict ', b'\\unrestrict '))))

    def history():
        actual = sql('select version from supabase_migrations.schema_migrations order by version')
        expected = sorted(Path(f).name.split('_')[0] for f in files if f.startswith('migrations/'))
        require(actual.splitlines() == expected, 'migration history')
        require(sql('select not exists(select from auth.users) and not exists(select from public.sessions)'
                    ' and not exists(select from public.record_keeping_sterile_items)') == 't', 'nonempty DB')

    history()
    schema = rehearse(steps, sql, fingerprint)
    history()
    receipt = f'PASS up/down/up {",".join(s[0] for s in steps)} head={head} merge={merge} public={schema}'
    print(receipt)
    with open(env['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as summary:
        print(receipt, file=summary)


if __name__ == '__main__':
    main()
