"""봉인 분리 실행 검증. 실제 봉인은 자식 프로세스가 돌고 run-<mode>.json/out으로 잇는다."""
import hashlib
import json
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import seal
import seal_support

SEAL = Path(__file__).resolve().parents[1] / 'scripts' / 'seal.py'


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
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'base')
    git(root, 'remote', 'add', 'origin', str(remote))
    git(root, 'push', 'origin', 'main')
    git(root, 'checkout', '-b', 'feature')
    (root / 'old.py').write_text('def sample(value=2):\n    return value\n')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'change')
    git(root, 'push', 'origin', 'feature')
    spec = tmp_path / 'spec.yaml'
    data = dict(unit='test-detach', card='#1', goal='test', repo='local', base='main',
                scope=['old.py'], verify=[dict(name='짧은 검증', run='true')],
                ci=dict(mode='none', timeout_min=1))
    spec.write_text(yaml.safe_dump(data))
    return root, spec, data


def review(spec, root, wait_sec):
    return seal.main(['review', '--spec', str(spec), '--spec-sha256',
                      hashlib.sha256(spec.read_bytes()).hexdigest(),
                      '--worktree', str(root), '--wait-sec', str(wait_sec)])


def wait(spec, mode='review', wait_sec=540):
    return seal.main(['wait', '--spec', str(spec), '--mode', mode, '--wait-sec', str(wait_sec)])


def read_run(spec, mode='review'):
    return json.loads((spec.parent / f'run-{mode}.json').read_text())


def slow(repo, seconds=4):
    root, spec, data = repo
    data['verify'][0]['run'] = f'sleep {seconds}'
    spec.write_text(yaml.safe_dump(data))
    return root, spec, data


def test_running_hint_ends_with_guidance_and_wait_command(tmp_path, capsys):
    spec = tmp_path / 'spec.yaml'
    seal_support.print_running_hint(SEAL, spec, 'review')
    assert capsys.readouterr().out.splitlines()[-2:] == [
        'CI와 검증 명령은 봉인이 기다린다. 따로 조회하지 말고 아래 줄을 --wait-sec 없이 그대로 다시 부른다',
        f'python3 {SEAL} wait --spec {spec.resolve()} --mode review',
    ]


def test_slow_review_returns_3_then_wait_finishes(repo):
    root, spec, _ = slow(repo)
    assert review(spec, root, 1) == 3
    record = read_run(spec)
    assert record['exit_code'] is None
    assert record['pid'] > 0
    assert wait(spec) == 0
    assert read_run(spec)['exit_code'] == 0
    packet = (spec.parent / 'review-packet.md').read_text()
    assert packet.splitlines()[0] == '기계 통과'
    assert '기계 통과' in (spec.parent / 'run-review.out').read_text()


def test_parent_killed_child_finishes_and_wait_receives(repo):
    root, spec, _ = slow(repo)
    command = [sys.executable, str(SEAL), 'review', '--spec', str(spec), '--spec-sha256',
               hashlib.sha256(spec.read_bytes()).hexdigest(), '--worktree', str(root), '--wait-sec', '60']
    parent = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    record_path = spec.parent / 'run-review.json'
    deadline = time.monotonic() + 20
    while not record_path.exists() and time.monotonic() < deadline:
        time.sleep(0.05)
    assert record_path.exists()
    parent.send_signal(signal.SIGTERM)
    parent.wait(timeout=20)
    assert parent.returncode != 0
    assert wait(spec, wait_sec=60) == 0
    assert (spec.parent / 'review-packet.md').exists()


def test_running_review_is_reused(repo):
    root, spec, _ = slow(repo)
    assert review(spec, root, 1) == 3
    first = read_run(spec)
    assert review(spec, root, 1) == 3
    second = read_run(spec)
    assert second['pid'] == first['pid']
    assert second['started_at'] == first['started_at']
    assert not (spec.parent / 'history').exists()
    assert wait(spec) == 0
    assert (spec.parent / 'review-packet.md').exists()


def test_wait_dead_run_without_result_is_2(repo, capsys):
    root, spec, _ = repo
    dead = subprocess.Popen([sys.executable, '-c', 'pass'])
    dead.wait()
    (spec.parent / 'run-review.json').write_text(json.dumps(
        dict(pid=dead.pid, started_at='t', args=[], exit_code=None)))
    assert wait(spec, wait_sec=1) == 2
    assert '결과 없이 사라짐' in capsys.readouterr().out


def test_wait_without_run_record_is_2(repo, capsys):
    root, spec, _ = repo
    assert wait(spec, wait_sec=1) == 2
    assert '런 기록이 없음' in capsys.readouterr().out


def test_deploy_detaches_and_wait_completes(repo):
    root, spec, data = repo
    sha = git(root, 'rev-parse', 'HEAD')
    data['deploy'] = dict(post_check=[dict(name='health', run='true')])
    spec.write_text(yaml.safe_dump(data))
    assert seal.main(['deploy', '--spec', str(spec), '--spec-sha256',
                      hashlib.sha256(spec.read_bytes()).hexdigest(),
                      '--merged-commit', sha, '--wait-sec', '0']) == 3
    assert wait(spec, mode='deploy', wait_sec=60) == 0
    assert read_run(spec, 'deploy')['exit_code'] == 0
    assert (spec.parent / 'deploy-packet.md').exists()
