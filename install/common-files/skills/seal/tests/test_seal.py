"""Local git fixtures and monkeypatch follow existing skills/*/tests conventions."""
import glob
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import seal
import seal_support


def git(root, *args):
    return subprocess.check_output(['git', '-C', str(root), *args], stderr=subprocess.DEVNULL, text=True).strip()


@pytest.fixture
def repo(tmp_path):
    remote = tmp_path / 'remote.git'
    subprocess.run(['git', 'init', '--bare', str(remote)], check=True, capture_output=True)
    root = tmp_path / 'work'
    root.mkdir()
    git(root, 'init', '-b', 'main')
    git(root, 'config', 'user.email', 'test@example.com')
    git(root, 'config', 'user.name', 'Test')
    (root / 'old.py').write_text('def sample():\n    return 1\n')
    (root / 'registry.txt').write_text('old sample\n')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'base')
    git(root, 'remote', 'add', 'origin', str(remote))
    git(root, 'push', 'origin', 'main')
    git(root, 'checkout', '-b', 'feature')
    (root / 'old.py').write_text('def sample(value=2):\n    return value\n')
    (root / 'new.py').write_text('VALUE = 1\n')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'change')
    git(root, 'push', 'origin', 'feature')
    spec = tmp_path / 'spec.yaml'
    data = dict(unit='test', card='#1', goal='test', repo='local', base='main',
                scope=['old.py'], verify=[dict(name='check', run='true')],
                ci=dict(mode='none', timeout_min=1))
    spec.write_text(yaml.safe_dump(data))
    return root, spec, data


@pytest.fixture
def local_repo(tmp_path):
    root = tmp_path / 'work'
    root.mkdir()
    git(root, 'init', '-b', 'main')
    git(root, 'config', 'user.email', 'test@example.com')
    git(root, 'config', 'user.name', 'Test')
    (root / 'base.txt').write_text('base\n')
    git(root, 'add', 'base.txt')
    git(root, 'commit', '-m', 'base')
    git(root, 'checkout', '-b', 'feature')
    (root / 'feature.txt').write_text('feature\n')
    git(root, 'add', 'feature.txt')
    git(root, 'commit', '-m', 'feature')
    spec = tmp_path / 'spec.yaml'
    data = dict(unit='test', card='#1', goal='test', repo='local', base='main',
                scope=['feature.txt'], verify=[dict(name='check', run='test -f feature.txt')],
                ci=dict(mode='none'))
    return root, spec, data


def invoke(repo, **changes):
    root, spec, data = repo
    data.update(changes)
    spec.write_text(yaml.safe_dump(data))
    return seal.main(['review', '--spec', str(spec), '--spec-sha256',
                      hashlib.sha256(spec.read_bytes()).hexdigest(), '--worktree', str(root)])


def invoke_inner(repo, **changes):
    """분리하지 않고 이 프로세스에서 봉인 본문을 돈다. seal 모듈을 바꿔 끼우는 시험용."""
    root, spec, data = repo
    data.update(changes)
    spec.write_text(yaml.safe_dump(data))
    return seal.main(['review', '--spec', str(spec), '--spec-sha256',
                      hashlib.sha256(spec.read_bytes()).hexdigest(), '--worktree', str(root),
                      '--detached-child'])


@pytest.mark.parametrize('case,expected', [('clean', 0), ('dirty', 1), ('verify', 1), ('hash', 2)])
def test_review_verdicts(repo, case, expected):
    root, spec, data = repo
    if case == 'dirty':
        (root / 'leftover').write_text('x')
    if case == 'verify':
        data['verify'][0]['run'] = 'exit 7'
    if case == 'hash':
        result = seal.main(['review', '--spec', str(spec), '--spec-sha256', '0'*64, '--worktree', str(root)])
    else:
        result = invoke(repo)
    assert result == expected
    packet = (spec.parent / 'review-packet.md').read_text()
    assert ['기계 통과', '미통과', '확인 미완료'][expected] in packet.splitlines()[0]


def test_review_without_origin_compares_local_base(local_repo):
    _, spec, _ = local_repo
    result = invoke(local_repo)
    packet = (spec.parent / 'review-packet.md').read_text()
    assert result == 0, packet
    assert '푸시 여부: 원격 없음' in packet
    listing = packet.split('\n## 변경 목차\n', 1)[1].split('\n## ', 1)[0]
    assert 'A\tfeature.txt' in listing
    assert 'base.txt' not in listing


def test_review_without_origin_reports_github_ci_incomplete(local_repo):
    _, spec, _ = local_repo
    assert invoke(local_repo, ci=dict(mode='github', timeout_min=1)) == 2
    packet = (spec.parent / 'review-packet.md').read_text()
    assert '원격 없음: ci.mode는 none이어야 함' in packet
    assert 'A\tfeature.txt' in packet


def test_deploy_without_origin_checks_local_checkout(local_repo):
    root, spec, data = local_repo
    data['deploy'] = dict(post_check=[dict(name='local file', run='test -f feature.txt')])
    spec.write_text(yaml.safe_dump(data))
    assert seal.main(['deploy', '--spec', str(spec), '--spec-sha256',
                      hashlib.sha256(spec.read_bytes()).hexdigest(), '--merged-commit',
                      git(root, 'rev-parse', 'HEAD'), '--checkout', str(root)]) == 0


def test_marks_and_history(repo):
    assert invoke(repo) == 0
    packet = (repo[1].parent / 'review-packet.md').read_text()
    assert '\n## 담당이 볼 것\n' in packet
    for mark in ('표시 1', '표시 2', '표시 4'):
        assert mark in packet
    assert 'registry.txt' in packet
    assert invoke(repo) == 0
    assert list((repo[1].parent / 'history').glob('*/review-packet.md'))
    assert '직전 봉인 대비 새 표시: 없음' in (repo[1].parent / 'review-packet.md').read_text()



def test_new_names_are_not_marked(repo):
    root, spec, _ = repo
    (root / 'extra.py').write_text('def old():\n    return 0\n')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'extra')
    git(root, 'push', 'origin', 'feature')
    assert invoke(repo) == 0
    marks = json.loads((spec.parent / 'review-state.json').read_text())['marks']
    assert not any(item.startswith('old:') for item in marks.get('2', []))
    assert any(item.startswith('sample:') for item in marks.get('2', []))


@pytest.mark.parametrize('path,before,after,expected', [
    ('tests/sample.test.ts',
     "test('a', () => expect(1));\nit('b', () => expect(2));\ndescribe.each([1])('c', () => {});\n",
     None, 'test -3, expect -2'),
    ('tests/test_sample.py', 'def test_one():\n    assert first\n    assert second\n',
     'def test_one():\n    assert first\n', 'assert -1'),
    ('tests/sample.test.ts', "test('a', () => {});\n",
     "test('a', () => {});\ntest('b', () => expect(1));\n", None),
    ('tests/sample.test.ts', "test('a', () => expect(1));\n",
     "it('b', () => expect(2));\n", None),
    ('src/sample.ts', "test('a', () => expect(1));\n", '', None),
])
def test_review_marks_test_reductions(repo, path, before, after, expected):
    root, spec, _ = repo
    git(root, 'checkout', 'main')
    file = root / path
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(before)
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'existing tests')
    git(root, 'push', 'origin', 'main')
    git(root, 'checkout', 'feature')
    git(root, 'merge', 'main', '--no-edit')
    if after is None:
        file.unlink()
    else:
        file.write_text(after)
    git(root, 'add', '-A')
    git(root, 'commit', '-m', 'change tests')
    git(root, 'push', 'origin', 'feature')
    assert invoke(repo) == 0
    packet = (spec.parent / 'review-packet.md').read_text()
    if expected:
        assert f'눈으로 볼 것 표시 5: 시험 약화' in packet
        assert f'시험 약화: {path} {expected}' in packet
    else:
        assert '눈으로 볼 것 표시 5' not in packet


@pytest.mark.parametrize('marker,label', [
    ('test.skip(', '.skip'), ('test.only(', '.only'), ('test.todo(', '.todo'),
    ('expect.soft(', 'expect.soft'), ('pytest.mark.skip', 'pytest.mark.skip'),
    ('pytest.mark.xfail', 'pytest.mark.xfail'), ('unittest.skip', 'unittest.skip'),
])
def test_review_marks_new_test_suppression(repo, marker, label):
    root, spec, _ = repo
    path = 'tests/test_new.py' if marker.startswith(('pytest', 'unittest')) else 'tests/new.test.ts'
    file = root / path
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(marker + "'example')\n")
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'add disabled test')
    git(root, 'push', 'origin', 'feature')
    assert invoke(repo) == 0
    packet = (spec.parent / 'review-packet.md').read_text()
    assert '눈으로 볼 것 표시 5: 시험 약화' in packet
    assert f'시험 약화: {path}' in packet
    assert f'{label} +1' in packet


@pytest.mark.parametrize('change,code', [
    ({}, 0),
    ({'ci': {'mode': 'none'}}, 0),
    ({'ci': {'mode': 'github'}}, 1),
    ({'ci': {'mode': 'github', 'timeout_min': 1}}, 0),
    ({'ci': {'mode': 'none', 'timeout_min': 0}}, 1),
    ({'ci': {'mode': 'none', 'timeout_min': None}}, 1),
    ({'ci': {'mode': 'github', 'timeout_min': 'bad'}}, 1),
    ({'ci': {'mode': 'bad', 'timeout_min': 1}}, 1),
    ({'verify': [{'name': 'x'}]}, 1),
])
def test_spec(repo, change, code):
    repo[2].update(change)
    repo[1].write_text(yaml.safe_dump(repo[2]))
    assert seal.main(['spec', '--spec', str(repo[1])]) == code


def test_spec_rejects_served_commit(repo, capsys):
    _, spec, data = repo
    data['deploy'] = dict(served_commit='echo ' + 'a' * 40)
    spec.write_text(yaml.safe_dump(data))
    assert seal.main(['spec', '--spec', str(spec)]) == 1
    assert '틀린 키: deploy.served_commit' in capsys.readouterr().out


def test_example_spec_is_valid(capsys):
    example = Path(__file__).resolve().parents[1] / 'example-spec.yaml'
    assert seal.main(['spec', '--spec', str(example)]) == 0
    assert capsys.readouterr().out.startswith('sha256 ')


@pytest.mark.parametrize('heavy,run,timeout,expected', [
    (True, 'echo heavy-ran', None, 0), (True, 'exit 7', None, 1), (True, 'sleep 5', 1, 1), ('yes', 'true', None, 1),
])
def test_heavy_command_runs_as_is(repo, heavy, run, timeout, expected):
    root, spec, data = repo
    data['verify'] = [dict(name='heavy check', run=run, heavy=heavy)]
    if timeout is not None:
        data['verify'][0]['timeout_sec'] = timeout
    assert invoke(repo) == expected
    if heavy is not True:
        assert not (spec.parent / 'review-packet.md').exists()
        return
    text = (spec.parent / 'review-packet.md').read_text(encoding='utf-8')
    assert f'명령: {run}' in text
    if timeout is not None:
        # A heavy step that runs past timeout_sec is not passed, like any other verify step.
        assert text.splitlines()[0] == '미통과'
        assert 'heavy check: 종료 코드 124' in text
    if expected == 0:
        assert 'heavy-ran' in (spec.parent / 'logs' / 'verify-1.log').read_text(encoding='utf-8')


def test_header_uses_local_time_with_offset(repo):
    assert invoke(repo) == 0
    text = (repo[1].parent / 'review-packet.md').read_text(encoding='utf-8')
    line = next(line for line in text.splitlines() if line.startswith('지역 시각: '))
    assert re.fullmatch(r'지역 시각: \d{4}-\d\d-\d\dT[\d:.]+[+-]\d\d:\d\d', line), line
    assert any(line.startswith('실행 호스트: ') for line in text.splitlines())


def test_bad_yaml(tmp_path):
    path = tmp_path / 'bad.yaml'
    path.write_text('[:')
    assert seal.main(['spec', '--spec', str(path)]) == 2

@pytest.mark.parametrize('case,expected', [('success', 0), ('failure', 1), ('wrong-head', 2), ('gh-error', 2), ('empty', 2)])
def test_github_ci(repo, monkeypatch, case, expected):
    original = seal.run
    sha = git(repo[0], 'rev-parse', 'HEAD')
    def fake(args, *rest, **kwargs):
        if args[0] != 'gh':
            return original(args, *rest, **kwargs)
        if case == 'gh-error':
            return 1, 'authentication failed', 0
        if 'check-runs' in args[2]:
            rows = [] if case == 'empty' else [dict(name='test', head_sha='b'*40 if case == 'wrong-head' else sha,
                        status='completed', conclusion=case, details_url='https://github.com/o/r/actions/runs/123')]
            return 0, json.dumps({'check_runs': rows}), 0
        if args[1] == 'run':
            return 0, 'failed test output', 0
        return 0, json.dumps(dict(sha=sha, statuses=[])), 0
    original_git = seal.git
    monkeypatch.setattr(seal, 'git', lambda root, *args: 'https://github.com/o/r.git' if args == ('remote', 'get-url', 'origin') else original_git(root, *args))
    monkeypatch.setattr(seal, 'run', fake)
    clock = iter([0, 301])
    monkeypatch.setattr(seal.time, 'monotonic', lambda: next(clock))
    # run() in the support module uses the same time module; avoid clock mocking
    # for git by returning the already known fixture data through captured calls.
    packet = seal.Packet(repo[1], 'review', 'x', 'x')
    packet.target = sha
    seal.ci(packet, repo[0], dict(mode='github', timeout_min=1))
    assert packet.write() == expected


def test_review_without_gh_keeps_packet(repo, monkeypatch):
    original = seal.run

    def fake(args, *rest, **kwargs):
        if args[0] == 'gh':
            raise FileNotFoundError(2, 'No such file or directory', 'gh')
        return original(args, *rest, **kwargs)

    original_git = seal.git
    monkeypatch.setattr(seal, 'git', lambda root, *args: 'https://github.com/o/r.git' if args == ('remote', 'get-url', 'origin') else original_git(root, *args))
    monkeypatch.setattr(seal, 'run', fake)
    assert invoke_inner(repo, ci=dict(mode='github', timeout_min=1)) == 2
    text = ''.join(p.read_text(encoding='utf-8') for p in sorted(repo[1].parent.glob('review-packet*.md')))
    assert text.splitlines()[0] == '확인 미완료'
    assert 'CI: gh 실행 파일 없음' in text
    for title in ('## CI', '## 변경 목차', '## 변경분 old.py', '## 기계 검색'):
        assert title in text


def test_github_ci_multiple_polls_keep_last_snapshot(repo, monkeypatch):
    original = seal.run
    sha = git(repo[0], 'rev-parse', 'HEAD')
    polls = []

    def fake(args, *rest, **kwargs):
        if args[0] != 'gh':
            return original(args, *rest, **kwargs)
        if 'check-runs' in args[2]:
            polls.append(args)
            completed = len(polls) > 1
            rows = [dict(name=f'test-{i}', head_sha=sha,
                         status='completed' if completed else 'in_progress',
                         conclusion='success' if completed else None,
                         details_url='') for i in range(100)]
            return 0, json.dumps({'total_count': len(rows), 'check_runs': rows}), 0
        return 0, json.dumps(dict(sha=sha, statuses=[])), 0

    original_git = seal.git
    monkeypatch.setattr(seal, 'git', lambda root, *args: 'https://github.com/o/r.git' if args == ('remote', 'get-url', 'origin') else original_git(root, *args))
    monkeypatch.setattr(seal, 'run', fake)
    monkeypatch.setattr(seal.time, 'sleep', lambda seconds: None)
    clock = iter([0, 0, 0, 61])
    monkeypatch.setattr(seal.time, 'monotonic', lambda: next(clock))
    packet = seal.Packet(repo[1], 'review', 'x', 'x')
    packet.target = sha
    seal.ci(packet, repo[0], dict(mode='github', timeout_min=1))
    assert packet.write() == 0
    log = (repo[1].parent / 'logs/ci.log').read_text(encoding='utf-8')
    assert log.count('"check_runs"') == 2
    assert '"in_progress"' in log and '"completed"' in log
    text = (repo[1].parent / 'review-packet.md').read_text(encoding='utf-8')
    assert '조회 2회 (전체 이력 logs/ci.log)' in text
    assert '잘림: 전문 logs/ci.log' in text
    assert '"in_progress"' not in text
    assert '"completed"' in text
    assert 'test-99' not in text
    assert 'test-99' in log



@pytest.mark.parametrize('case,expected', [('ok', 0), ('fail', 1), ('absent', 2)])
def test_deploy(repo, case, expected):
    root, spec, data = repo
    sha = git(root, 'rev-parse', 'HEAD')
    if case != 'absent':
        data['deploy'] = dict(post_check=[dict(name='health', run='false' if case == 'fail' else 'true')])
    spec.write_text(yaml.safe_dump(data))
    assert seal.main(['deploy', '--spec', str(spec), '--spec-sha256', hashlib.sha256(spec.read_bytes()).hexdigest(), '--merged-commit', sha]) == expected
    packet = (spec.parent / 'deploy-packet.md').read_text()
    assert '변경분' not in packet


def test_deploy_packet_omits_push_line(repo):
    root, spec, data = repo
    sha = git(root, 'rev-parse', 'HEAD')
    data['deploy'] = dict(post_check=[dict(name='health', run='true')])
    spec.write_text(yaml.safe_dump(data))
    assert seal.main(['deploy', '--spec', str(spec), '--spec-sha256',
                      hashlib.sha256(spec.read_bytes()).hexdigest(), '--merged-commit', sha]) == 0
    deploy_packet = (spec.parent / 'deploy-packet.md').read_text()
    assert '푸시 여부' not in deploy_packet
    del repo[2]['deploy']
    assert invoke(repo) == 0
    review_packet = (spec.parent / 'review-packet.md').read_text()
    assert '푸시 여부: 예' in review_packet


def test_image_and_pagination(repo):
    import struct
    from seal_support import image_size
    # Valid tiny PNG from a standard fixture, Pillow is optional in production.
    import base64
    path = repo[0] / 'tiny.png'
    path.write_bytes(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='))
    assert image_size(path) == (1, 1)
    packet = seal.Packet(repo[1], 'review', 'x', 'x')
    packet.images(['*.png'], repo[0])
    packet.add('다음 절', 'x'*100)
    assert packet.write(200) == 0
    assert packet.marks['3']
    assert (repo[1].parent / 'review-packet-2.md').exists()


def test_new_items_on_reseal(repo):
    assert invoke(repo) == 0
    root, spec, data = repo
    (root / 'second.py').write_text('VALUE = 2\n')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'another new file')
    git(root, 'push', 'origin', 'feature')
    assert invoke(repo) == 0
    packet = (spec.parent / 'review-packet.md').read_text()
    assert '직전 봉인 대비 새 표시: 없음' not in packet
    assert '1: second.py' in json.loads((spec.parent / 'logs/new-marks.json').read_text())


def test_large_source_is_bounded(repo):
    packet = seal.Packet(repo[1], 'review', 'x', 'x')
    packet.mark('2', 'name: ' + 'location' * 10000)
    packet.add('기계 검색', 'a' * 180000)
    assert packet.write(40000) == 0
    result = (repo[1].parent / 'review-packet.md').read_text()
    assert len(result) <= 40000
    assert '잘림: 전문 logs/section-0.log' in result
    assert len((repo[1].parent / 'logs/section-0.log').read_text()) > 180000


def test_diff_inline_caps_keep_full_logs(repo):
    root, spec, _ = repo
    (root / 'big.py').write_text('\n'.join(f'VALUE_{i} = {i}' for i in range(400)) + '\n')
    (root / 'test_big.py').write_text('\n'.join(f'def test_{i}():\n    assert {i} == {i}' for i in range(120)) + '\n')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'large diffs')
    git(root, 'push', 'origin', 'feature')
    assert invoke(repo) == 0
    pages = ''.join(p.read_text(encoding='utf-8') for p in sorted(spec.parent.glob('review-packet*.md')))
    assert '변경분 big.py: ' in pages
    assert '변경분 test_big.py: ' in pages
    assert pages.count('잘림: 전체') >= 2
    assert 'VALUE_399 = 399' not in pages
    assert 'assert 119 == 119' not in pages
    logs = [p.read_text(encoding='utf-8') for p in (spec.parent / 'logs').glob('diff-*.log')]
    assert any('VALUE_399 = 399' in content for content in logs)
    assert any('assert 119 == 119' in content for content in logs)


def test_function_context_overflow_falls_back_to_plain_context(repo):
    root, spec, _ = repo
    git(root, 'checkout', 'main')
    css = root / 'blocks.css'
    css.write_text('\n'.join(f'.row-{i} {{ margin: {i}px; }}' for i in range(1000)) + '\n')
    git(root, 'add', 'blocks.css')
    git(root, 'commit', '-m', 'base css')
    git(root, 'push', 'origin', 'main')
    git(root, 'checkout', 'feature')
    git(root, 'rebase', 'main')
    lines = css.read_text(encoding='utf-8').splitlines()
    lines[500:503] = ['.row-500 { margin: 500px; } /* changed-a */',
                      '.row-501 { margin: 501px; } /* changed-b */',
                      '.row-502 { margin: 502px; } /* changed-c */']
    css.write_text('\n'.join(lines) + '\n')
    git(root, 'add', 'blocks.css')
    git(root, 'commit', '-m', 'tweak css')
    git(root, 'push', '-f', 'origin', 'feature')
    assert invoke(repo) == 0
    packet = (spec.parent / 'review-packet.md').read_text(encoding='utf-8')
    section = packet.split('## 변경분 blocks.css', 1)[1].split('\n## ', 1)[0]
    for marker in ('changed-a', 'changed-b', 'changed-c'):
        assert marker in section
    assert '@@ -1,' not in section
    logs = {p.name: p.read_text(encoding='utf-8')
            for p in (spec.parent / 'logs').glob('diff-*.log')}
    function_logs = [text for name, text in logs.items() if not name.endswith('-plain.log')]
    assert any('.row-0 {' in text and 'changed-a' in text for text in function_logs)
    assert any(name.endswith('-plain.log') for name in logs)


def test_default_page_cap_is_20000(repo):
    packet = seal.Packet(repo[1], 'review', 'x', 'x')
    for i in range(5):
        packet.add(f'절 {i}', 'a' * 6000)
    assert packet.write() == 0
    first = (repo[1].parent / 'review-packet.md').read_text(encoding='utf-8')
    assert len(first) <= 20000
    assert (repo[1].parent / 'review-packet-2.md').exists()


def test_review_cli_default_page_cap_is_20000(repo, monkeypatch):
    captured = {}
    monkeypatch.setattr(seal, 'review', lambda packet, s, root: None)

    def write(packet, max_chars=20000):
        captured['max_chars'] = max_chars
        return 0

    monkeypatch.setattr(seal.Packet, 'write', write)
    assert invoke_inner(repo) == 0
    assert captured['max_chars'] == 20000


GLOB_CASES = [
    ('skills/seal/**', ['skills/seal/seal.py', 'skills/seal/x/y.md'],
     ['skills/seal', 'skills/sealx/a.py']),
    ('**/*.py', ['a.py', 'a/b.py', '.hidden/b.py'], ['a/b.txt', 'b.pyc']),
    ('a/*.md', ['a/b.md', 'a/.hidden.md'], ['a/b/c.md', 'b/b.md']),
    ('a/?.txt', ['a/b.txt'], ['a/ab.txt', 'a/.txt']),
    ('.hidden/**', ['.hidden/a', '.hidden/'], ['.hidden', 'v.hidden/a']),
    ('[ab]/x', ['a/x', 'b/x'], ['c/x', '[ab]/x']),
]


def test_glob_regex_matches_paths():
    for pattern, inside, outside in GLOB_CASES:
        regex = re.compile(seal.glob_regex(pattern))
        for path in inside:
            assert regex.match(path), (pattern, path)
        for path in outside:
            assert not regex.match(path), (pattern, path)


@pytest.mark.parametrize(('path', 'pattern', 'expected'), [
    ('docs/guide/agents-and-tools.md', '*agents-and-tools.md', True),
    ('docs/architecture.md', '*architecture.md', True),
    ('agents-and-tools.md', '*agents-and-tools.md', True),
    ('docs/guide/other.md', '*agents-and-tools.md', False),
])
def test_in_scope_matches_basename_at_any_depth(path, pattern, expected):
    assert seal.in_scope(path, pattern) is expected


@pytest.mark.skipif(not hasattr(glob, 'translate'), reason='glob.translate는 3.13부터')
def test_glob_regex_same_as_glob_translate():
    for pattern, inside, outside in GLOB_CASES:
        expected = glob.translate(pattern, recursive=True, include_hidden=True)
        for path in inside + outside:
            assert seal.in_scope(path, pattern) == (re.match(expected, path) is not None), (pattern, path)


def test_svg_is_converted_to_png(repo):
    pytest.importorskip('fitz')
    root, spec, _ = repo
    svg = root / 'state.svg'
    svg.write_text('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20">'
                   '<rect width="40" height="20" fill="#ff0000"/></svg>')
    packet = seal.Packet(spec, 'review', 'x', 'x')
    packet.images(['*.svg'], root)
    assert packet.write() == 0
    pngs = sorted((spec.parent / 'logs' / 'artifacts').glob('*.png'))
    assert len(pngs) == 1
    assert packet.marks['3'] == [str(pngs[0])]
    text = (spec.parent / 'review-packet.md').read_text()
    row = next(line for line in text.splitlines() if str(svg) in line)
    assert str(pngs[0]) in row
    assert re.search(r'\| \d+ \| \d+ \| \d+\.\d{3} \| \d+ \|$', row), row
    assert 'SVG를 PNG로 바꾸지 못함' not in text


def test_svg_conversion_failure_does_not_block(repo, monkeypatch):
    root, spec, _ = repo
    svg = root / 'state.svg'
    svg.write_text('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')

    def fail(path, dest):
        raise RuntimeError('pymupdf 없음')

    monkeypatch.setattr(seal_support, 'svg_to_png', fail)
    packet = seal.Packet(spec, 'review', 'x', 'x')
    packet.images(['*.svg'], root)
    assert packet.incomplete == []
    assert packet.write() == 0
    text = (spec.parent / 'review-packet.md').read_text()
    assert (f'{svg} (SVG를 PNG로 바꾸지 못함: pymupdf 없음. '
            'PNG로 바꿔 걸거나 pymupdf를 설치하세요)') in text
    assert packet.marks['3'] == [str(svg)]


def test_non_raster_image_message(repo):
    root, spec, _ = repo
    bad = root / 'registry.txt'
    packet = seal.Packet(spec, 'review', 'x', 'x')
    packet.images(['*.txt'], root)
    assert packet.write() == 2
    text = (spec.parent / 'review-packet.md').read_text()
    assert f'그림 {bad}: PNG, JPEG, SVG만 받습니다 (' in text


@pytest.mark.parametrize('case,expected', [('warning', 0), ('unreadable', 2), ('empty', 1)])
def test_review_remote_branch_output(repo, monkeypatch, case, expected):
    root, spec, _ = repo
    target = git(root, 'rev-parse', 'HEAD')
    original = seal.git

    def fake(root, *args):
        if args[0] == 'ls-remote':
            return {'warning': f'warning: helper\n{target}\trefs/heads/feature',
                    'unreadable': 'fatal: credential helper failed', 'empty': ''}[case]
        return original(root, *args)

    monkeypatch.setattr(seal, 'git', fake)
    assert invoke_inner(repo) == expected
    text = (spec.parent / 'review-packet.md').read_text()
    if case == 'warning':
        assert '푸시 여부: 예' in text
    elif case == 'unreadable':
        assert '원격 가지 조회 결과를 읽을 수 없음: fatal: credential helper failed' in text
        assert '푸시 안 됨' not in text
    else:
        assert '푸시 안 됨' in text


def test_deploy_checkout_head_unrelated(repo):
    root, spec, data = repo
    base = git(root, 'rev-parse', 'main')
    git(root, 'checkout', '-b', 'other', base)
    (root / 'other.py').write_text('VALUE = 4\n')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'other')
    other = git(root, 'rev-parse', 'HEAD')
    git(root, 'checkout', 'feature')
    data['deploy'] = dict(post_check=[dict(name='health', run='true')])
    spec.write_text(yaml.safe_dump(data))
    assert seal.main(['deploy', '--spec', str(spec), '--spec-sha256',
                      hashlib.sha256(spec.read_bytes()).hexdigest(), '--merged-commit', other,
                      '--checkout', str(root)]) == 2
    text = (spec.parent / 'deploy-packet.md').read_text()
    assert '체크아웃 대상이 다름' in text


def test_deploy_missing_checkout_reason(repo, tmp_path):
    root, spec, data = repo
    sha = git(root, 'rev-parse', 'HEAD')
    nested = tmp_path / 'a' / 'b' / 'c' / 'd'
    nested.mkdir(parents=True)
    spec2 = nested / 'spec.yaml'
    data.pop('deploy', None)
    spec2.write_text(yaml.safe_dump(data))
    assert seal.main(['deploy', '--spec', str(spec2), '--spec-sha256',
                      hashlib.sha256(spec2.read_bytes()).hexdigest(), '--merged-commit', sha]) == 2
    text = (nested / 'deploy-packet.md').read_text()
    missing = tmp_path / '.projects' / 'local'
    assert f'- 체크아웃 경로: {missing}' in text
    assert f'배포 확인 수단 없음: 기본 체크아웃 {missing} 없음' in text


def test_uppercase_svg_suffix_is_converted(repo):
    pytest.importorskip('fitz')
    root, spec, _ = repo
    svg = root / 'STATE.SVG'
    svg.write_text('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="5"/>')
    packet = seal.Packet(spec, 'review', 'x', 'x')
    packet.images(['*.SVG'], root)
    assert packet.write() == 0
    assert len(list((spec.parent / 'logs' / 'artifacts').glob('*.png'))) == 1
    assert packet.marks['3'] and packet.marks['3'][0].endswith('.png')


@pytest.fixture
def merge_checkout(tmp_path):
    """bare 원격과 그것을 clone한 기본 체크아웃(<tmp>/.projects/local)을 만든다."""
    remote = tmp_path / 'remote.git'
    subprocess.run(['git', 'init', '--bare', '--quiet', str(remote)],
                   check=True, capture_output=True)
    seed = tmp_path / 'seed'
    seed.mkdir()
    git(seed, 'init', '-b', 'main')
    git(seed, 'config', 'user.email', 'test@example.com')
    git(seed, 'config', 'user.name', 'Test')
    (seed / 'a.py').write_text('VALUE = 1\n')
    git(seed, 'add', '.')
    git(seed, 'commit', '-m', 'base')
    git(seed, 'remote', 'add', 'origin', str(remote))
    git(seed, 'push', 'origin', 'main')
    git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main')
    checkout = tmp_path / '.projects' / 'local'
    checkout.parent.mkdir(parents=True)
    subprocess.run(['git', 'clone', '--quiet', str(remote), str(checkout)], check=True)
    git(checkout, 'config', 'user.email', 'test@example.com')
    git(checkout, 'config', 'user.name', 'Test')
    nested = tmp_path / 'w' / 'x' / 'y' / 'z'
    nested.mkdir(parents=True)
    spec = nested / 'spec.yaml'
    data = dict(unit='test', card='#1', goal='test', repo='local', base='main',
                scope=['a.py'], verify=[dict(name='check', run='true')],
                ci=dict(mode='none', timeout_min=1))
    spec.write_text(yaml.safe_dump(data))
    return dict(tmp=tmp_path, seed=seed, checkout=checkout, spec=spec, data=data)


def deploy_merge(spec, merged):
    return seal.main(['deploy', '--spec', str(spec), '--spec-sha256',
                      hashlib.sha256(spec.read_bytes()).hexdigest(),
                      '--merged-commit', merged])


def test_deploy_merge_pull_pass(merge_checkout):
    m = merge_checkout
    merged = git(m['checkout'], 'rev-parse', 'HEAD')
    assert deploy_merge(m['spec'], merged) == 0
    text = (m['spec'].parent / 'deploy-packet.md').read_text()
    assert '## 머지와 기본 체크아웃' in text
    assert f'- 체크아웃 경로: {m["checkout"]}' in text
    assert '- fetch 종료 코드: 0' in text
    assert f'- origin/main SHA: {merged}' in text
    assert '- 가지: main' in text
    assert f'- HEAD SHA: {merged}' in text
    assert '- origin/main에 머지 커밋 포함(종료 코드): 0' in text
    assert '- HEAD에 머지 커밋 포함(종료 코드): 0' in text
    assert '브랜치: main' in text
    assert '배포 확인 수단 없음' not in text


def test_deploy_merge_not_on_remote(merge_checkout):
    m = merge_checkout
    (m['checkout'] / 'b.py').write_text('VALUE = 2\n')
    git(m['checkout'], 'add', '.')
    git(m['checkout'], 'commit', '-m', 'not pushed')
    merged = git(m['checkout'], 'rev-parse', 'HEAD')
    assert deploy_merge(m['spec'], merged) == 1
    text = (m['spec'].parent / 'deploy-packet.md').read_text()
    assert '원격 main에 머지 커밋 없음' in text


def test_deploy_merge_needs_pull(merge_checkout):
    m = merge_checkout
    (m['seed'] / 'b.py').write_text('VALUE = 2\n')
    git(m['seed'], 'add', '.')
    git(m['seed'], 'commit', '-m', 'later')
    git(m['seed'], 'push', 'origin', 'main')
    merged = git(m['seed'], 'rev-parse', 'HEAD')
    head = git(m['checkout'], 'rev-parse', 'HEAD')
    assert deploy_merge(m['spec'], merged) == 1
    text = (m['spec'].parent / 'deploy-packet.md').read_text()
    assert f'기본 체크아웃이 머지 커밋을 포함하지 않음(pull 필요): HEAD {head}' in text
    assert f'고치기: git -C {m["checkout"]} pull --ff-only 뒤 다시 봉인' in text


def test_deploy_merge_other_branch(merge_checkout):
    m = merge_checkout
    merged = git(m['checkout'], 'rev-parse', 'HEAD')
    git(m['checkout'], 'checkout', '-b', 'feature')
    assert deploy_merge(m['spec'], merged) == 1
    text = (m['spec'].parent / 'deploy-packet.md').read_text()
    assert '기본 체크아웃 가지가 main가 아님: feature' in text
    assert '고치기:' not in text


def test_deploy_merge_checkout_missing(merge_checkout):
    m = merge_checkout
    merged = git(m['checkout'], 'rev-parse', 'HEAD')
    other = m['tmp'] / 'other' / 'w' / 'x' / 'y' / 'z'
    other.mkdir(parents=True)
    spec = other / 'spec.yaml'
    spec.write_text(yaml.safe_dump(m['data']))
    assert deploy_merge(spec, merged) == 2
    text = (other / 'deploy-packet.md').read_text()
    missing = m['tmp'] / 'other' / '.projects' / 'local'
    assert f'배포 확인 수단 없음: 기본 체크아웃 {missing} 없음' in text


def test_review_ignores_untracked_top_local_residue(repo):
    root, spec, _ = repo
    (root / '.local').mkdir()
    (root / '.local' / 'a.png').write_bytes(b'x')
    assert invoke(repo) == 0
    text = (spec.parent / 'review-packet.md').read_text(encoding='utf-8')
    assert '커밋 안 된 잔여물' not in text


def test_review_reports_other_untracked_residue(repo):
    root, spec, _ = repo
    (root / 'b.txt').write_text('x')
    assert invoke(repo) == 1
    text = (spec.parent / 'review-packet.md').read_text(encoding='utf-8')
    assert '커밋 안 된 잔여물: ?? b.txt' in text


@pytest.fixture
def fork_repo(repo, tmp_path):
    """origin은 PR 대상 저장소, fork는 개인 포크. 가지는 fork에만 올린다."""
    root, spec, data = repo
    fork = tmp_path / 'fork.git'
    subprocess.run(['git', 'init', '--bare', str(fork)], check=True, capture_output=True)
    git(root, 'remote', 'add', 'fork', str(fork))
    git(root, 'push', 'origin', '--delete', 'feature')
    git(root, 'push', '-u', 'fork', 'feature')
    return root, spec, data


def test_review_fork_branch_checks_tracking_remote(fork_repo):
    root, spec, _ = fork_repo
    assert git(root, 'config', 'branch.feature.remote') == 'fork'
    assert invoke(fork_repo) == 0
    text = (spec.parent / 'review-packet.md').read_text()
    assert '푸시 여부: 예 (원격 fork)' in text


def test_review_single_origin_reports_origin(repo):
    assert invoke(repo) == 0
    assert '푸시 여부: 예 (원격 origin)' in (repo[1].parent / 'review-packet.md').read_text()


def test_review_push_remote_overrides_tracking(fork_repo):
    root, spec, _ = fork_repo
    git(root, 'config', 'branch.feature.remote', 'origin')
    git(root, 'config', 'branch.feature.pushRemote', 'fork')
    assert invoke(fork_repo) == 0
    assert '푸시 여부: 예 (원격 fork)' in (spec.parent / 'review-packet.md').read_text()


def test_review_fork_branch_behind_head_fails(fork_repo):
    root, spec, _ = fork_repo
    (root / 'old.py').write_text('def sample(value=3):\n    return value\n')
    git(root, 'commit', '-am', 'not pushed yet')
    assert invoke(fork_repo) == 1
    text = (spec.parent / 'review-packet.md').read_text()
    assert '푸시 여부: 아니오 (원격 fork)' in text
    assert '푸시 안 됨(원격 fork)' in text


def test_review_untracked_fork_push_names_remote(fork_repo):
    root, spec, _ = fork_repo
    git(root, 'config', '--unset', 'branch.feature.remote')
    git(root, 'config', '--unset', 'branch.feature.merge')
    assert invoke(fork_repo) == 1
    text = (spec.parent / 'review-packet.md').read_text()
    assert '푸시 안 됨(원격 origin)' in text
    assert 'git config branch.feature.pushRemote <원격>' in text


def test_review_checks_push_url_not_fetch_url(repo, tmp_path):
    """origin 하나에 pushurl만 포크를 가리키면 가지는 포크에만 있다."""
    root, spec, _ = repo
    upstream = git(root, 'remote', 'get-url', 'origin')
    fork = tmp_path / 'push-only.git'
    subprocess.run(['git', 'init', '--bare', str(fork)], check=True, capture_output=True)
    git(root, 'push', 'origin', '--delete', 'feature')
    git(root, 'config', 'remote.origin.pushurl', str(fork))
    git(root, 'push', 'origin', 'feature')
    assert git(root, 'ls-remote', upstream, 'refs/heads/feature') == ''
    assert invoke(repo) == 0
    assert '푸시 여부: 예 (원격 origin)' in (spec.parent / 'review-packet.md').read_text()


@pytest.mark.parametrize('fixture,pulls,expected,why,pr_kind', [
    pytest.param('repo', {'up/soulstream': 'up/soulstream'}, 'up/soulstream',
                 'PR #7의 대상 저장소', 'open', id='origin-pr'),
    pytest.param('fork_repo', {'me/soulstream': 'up/soulstream'}, 'up/soulstream',
                 'PR #7의 대상 저장소', 'open', id='fork-to-upstream-pr'),
    pytest.param('fork_repo', {'me/soulstream': 'me/soulstream'}, 'me/soulstream',
                 'PR #7의 대상 저장소', 'open', id='pr-inside-fork'),
    pytest.param('fork_repo', {}, 'me/soulstream',
                 'PR 없음: 푸시 원격의 저장소', 'open', id='fork-no-pr'),
    pytest.param('repo', {}, 'up/soulstream',
                 'PR 없음: 푸시 원격의 저장소', 'open', id='origin-no-pr'),
    pytest.param('fork_repo', {'me/soulstream': 'up/soulstream'}, 'up/soulstream',
                 'PR #3046의 대상 저장소', 'merged', id='merged-exact-head'),
    pytest.param('fork_repo', {'me/soulstream': 'up/soulstream'}, 'me/soulstream',
                 'PR 없음: 푸시 원격의 저장소', 'merged-other-head', id='merged-other-head'),
    pytest.param('fork_repo', {'me/soulstream': 'up/soulstream'}, 'me/soulstream',
                 'PR 없음: 푸시 원격의 저장소', 'closed', id='closed-unmerged'),
    pytest.param('fork_repo', {'me/soulstream': 'up/soulstream'}, 'me/soulstream',
                 'PR #7의 대상 저장소', 'open-and-merged', id='open-before-merged'),
])
def test_review_ci_queries_pr_target_repo(fixture, pulls, expected, why, pr_kind, request, monkeypatch):
    target = request.getfixturevalue(fixture)
    root = target[0]
    sha = git(root, 'rev-parse', 'HEAD')
    urls = {'origin': 'https://github.com/up/soulstream.git', 'fork': 'https://github.com/me/soulstream.git'}
    original_git, original_run = seal.git, seal.run
    queried = []

    def fake_git(root, *args):
        if args[:2] == ('remote', 'get-url'):
            return urls[args[-1]]
        if args[0] == 'ls-remote':
            return f'{sha}\trefs/heads/feature'
        return original_git(root, *args)

    def fake_run(args, *rest, **kwargs):
        if args[0] != 'gh':
            return original_run(args, *rest, **kwargs)
        path = args[2]
        if path.endswith('/pulls'):
            repo = path.split('/commits/')[0].removeprefix('repos/')
            if repo not in pulls:
                return 0, '[]', 0
            merged = pr_kind in ('merged', 'merged-other-head', 'open-and-merged')
            pr_head = '3ccf32d62d11608a04d721948e413971a250c55d' if pr_kind == 'merged-other-head' else sha
            prs = [dict(
                number=7 if pr_kind == 'open' else 3046,
                state='open' if pr_kind == 'open' else 'closed',
                merged_at='2026-12-23T13:35:00Z' if merged else None,
                head=dict(sha=pr_head),
                base=dict(repo=dict(full_name=pulls[repo])),
            )]
            if pr_kind == 'open-and-merged':
                prs.append(dict(number=7, state='open', head=dict(sha=sha),
                                base=dict(repo=dict(full_name=repo))))
            return 0, json.dumps(prs), 0
        queried.append(path)
        if 'check-runs' in path:
            return 0, json.dumps({'check_runs': [dict(name='test', head_sha=sha, status='completed',
                                                       conclusion='success', details_url='')]}), 0
        return 0, json.dumps(dict(sha=sha, statuses=[])), 0

    monkeypatch.setattr(seal, 'git', fake_git)
    monkeypatch.setattr(seal, 'run', fake_run)
    assert invoke_inner(target, ci=dict(mode='github', timeout_min=1)) == 0
    assert queried and all(q.startswith(f'repos/{expected}/commits/{sha}/') for q in queried)
    assert f'CI 저장소: {expected} ({why})' in (target[1].parent / 'review-packet.md').read_text()


# PR 조회를 끝내지 못하면 포크의 검사가 초록이어도 CI를 읽지 않고 확인 미완료로 둔다.
UNRESOLVED_CASES = {
    'pulls-403': ((1, 'gh: Resource not accessible (HTTP 403)'), 'CI: me/soulstream의 PR 조회 실패'),
    'malformed-json': ((0, 'not json'), 'CI: me/soulstream의 PR 조회 응답을 읽을 수 없음'),
    'malformed-entry': ((0, '[null]'), 'CI: me/soulstream의 PR 조회 응답을 읽을 수 없음'),
    'pr-without-base': ((0, None), 'CI: PR #7의 대상 저장소를 읽을 수 없음'),
    'non-github-push': ((0, '[]'), 'CI: 푸시 원격 fork이 GitHub 저장소가 아님'),
}


@pytest.mark.parametrize('case', list(UNRESOLVED_CASES))
def test_review_ci_unresolved_pr_lookup_is_incomplete(case, fork_repo, monkeypatch):
    root, spec, _ = fork_repo
    sha = git(root, 'rev-parse', 'HEAD')
    (rc, body), reason = UNRESOLVED_CASES[case]
    if body is None:
        body = json.dumps([dict(number=7, state='open', head=dict(sha=sha), base=dict())])
    fork_url = 'git@example.com:me/soulstream.git' if case == 'non-github-push' else 'https://github.com/me/soulstream.git'
    urls = {'origin': 'https://github.com/up/soulstream.git', 'fork': fork_url}
    original_git, original_run = seal.git, seal.run
    ci_calls = []

    def fake_git(root, *args):
        if args[:2] == ('remote', 'get-url'):
            return urls[args[-1]]
        if args[0] == 'ls-remote':
            return f'{sha}\trefs/heads/feature'
        return original_git(root, *args)

    def fake_run(args, *rest, **kwargs):
        if args[0] != 'gh':
            return original_run(args, *rest, **kwargs)
        path = args[2]
        if path.endswith('/pulls'):
            return (rc, body, 0) if path.startswith('repos/me/') else (0, '[]', 0)
        ci_calls.append(path)  # 포크의 검사는 성공으로 답한다.
        if 'check-runs' in path:
            return 0, json.dumps({'check_runs': [dict(name='test', head_sha=sha, status='completed',
                                                       conclusion='success', details_url='')]}), 0
        return 0, json.dumps(dict(sha=sha, statuses=[])), 0

    monkeypatch.setattr(seal, 'git', fake_git)
    monkeypatch.setattr(seal, 'run', fake_run)
    assert invoke_inner(fork_repo, ci=dict(mode='github', timeout_min=1)) == 2
    assert ci_calls == []
    text = (spec.parent / 'review-packet.md').read_text()
    assert text.splitlines()[0] == '확인 미완료'
    assert reason in text
