#!/usr/bin/env python3
"""Collect mechanical review/deploy evidence. A machine pass is not approval."""
import argparse
import json
from pathlib import Path
import re
import sys
import time
import traceback

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))

from seal_support import (Packet, detach_run, fenced, glob_regex, in_scope, load_spec,
                          record_child_exit, run, test_weakening, validate, wait_for_run)


def git(root, *args):
    rc, output, _ = run(['git', *args], root)
    if rc:
        raise RuntimeError(f'git {args[0]}: {output.strip()}')
    return output.strip()


def github_repo(url):
    match = re.search(r'github\.com[:/]([^/]+/[^/]+?)(?:\.git)?/?$', url)
    if not match:
        raise ValueError(f'GitHub origin 아님: {url}')
    return match[1]


def git_config(root, key):
    """git 설정값. 없으면 None."""
    rc, output, _ = run(['git', 'config', '--get', key], root)
    return output.strip() or None if rc == 0 else None


def push_remote(root, branch):
    """git push가 이 가지를 올리는 원격. git과 같은 순서로 고르고 끝은 origin이다."""
    remotes = set(git(root, 'remote').split())
    for key in (f'branch.{branch}.pushRemote', 'remote.pushDefault', f'branch.{branch}.remote'):
        name = git_config(root, key)
        if name in remotes:
            return name
    return 'origin' if 'origin' in remotes else None


def remote_url(root, name, push=False):
    """원격 주소. push면 git push가 쓰는 주소(pushurl, pushInsteadOf 반영)다."""
    return git(root, 'remote', 'get-url', *(['--push'] if push else []), name)


def field(value, *keys):
    """중첩 dict에서 값을 꺼낸다. 중간이 dict가 아니면 None."""
    for key in keys:
        if not isinstance(value, dict):
            return None
        value = value.get(key)
    return value


def ci_repo(root, sha, pushed_to):
    """CI를 읽을 GitHub 저장소를 (저장소, 까닭, 문제)로 돌려준다. 문제가 있으면 저장소는 None이다.

    GitHub는 커밋에 딸린 PR을 커밋이 있는 head 저장소에서 찾아 주므로, 가지가 올라간 푸시 원격의
    저장소에 묻는다(포크에서 상위 저장소로 연 PR도 여기서 나온다). head SHA가 같은 열린 PR을
    우선하고, 없으면 head SHA가 같은 머지된 PR의 대상 저장소를 쓴다. 조회를 끝내지 못하면
    다른 저장소로 넘어가지 않고 문제로 돌려준다.
    """
    repo = None
    for push in (True, False):  # 푸시 주소가 GitHub 주소가 아니면(ssh 별칭 등) 같은 원격의 읽기 주소
        try:
            repo = github_repo(remote_url(root, pushed_to, push))
            break
        except ValueError:
            continue
    if repo is None:
        return None, '', f'CI: 푸시 원격 {pushed_to}이 GitHub 저장소가 아님'
    try:
        rc, output, _ = run(['gh', 'api', f'repos/{repo}/commits/{sha}/pulls'])
    except FileNotFoundError:
        return None, '', 'CI: gh 실행 파일 없음'
    if rc:
        return None, '', f'CI: {repo}의 PR 조회 실패: {output.strip()[:200]}'
    try:
        pulls = json.loads(output)
    except ValueError:
        pulls = None
    if not isinstance(pulls, list) or not all(isinstance(pr, dict) for pr in pulls):
        return None, '', f'CI: {repo}의 PR 조회 응답을 읽을 수 없음'
    selected = None
    for pr in pulls:
        if field(pr, 'head', 'sha') != sha:
            continue
        if pr.get('state') == 'open':
            selected = pr
            break
        merged_at = pr.get('merged_at')
        if selected is None and pr.get('state') == 'closed' and isinstance(merged_at, str) and merged_at:
            selected = pr
    if selected is None:
        return repo, 'PR 없음: 푸시 원격의 저장소', None
    target = field(selected, 'base', 'repo', 'full_name')
    if not isinstance(target, str) or not target:
        return None, '', f"CI: PR #{selected.get('number')}의 대상 저장소를 읽을 수 없음"
    return target, f"PR #{selected.get('number')}의 대상 저장소", None


def ci(packet, root, config, repo=None, why='원격 origin'):
    """repo는 PR과 CI가 도는 GitHub 저장소다. 없으면 origin의 저장소를 쓴다."""
    if config['mode'] == 'none':
        packet.add('CI', 'CI 없음(기준본)')
        return
    repo = repo or github_repo(remote_url(root, 'origin'))
    start = time.monotonic()
    evidence = []

    def add_ci_section():
        packet.log('ci.log', '\n'.join(evidence), limit=1000000)
        lines = evidence[-1].splitlines() if evidence else []
        head = []
        if len(evidence) >= 2 or len(lines) > 80:
            head.append(f'조회 {len(evidence)}회 (전체 이력 logs/ci.log)')
            if 'logs/ci.log' not in packet.truncated:
                packet.truncated.append('logs/ci.log')
        body = lines[:80]
        if len(lines) > 80:
            body.append('잘림: 전문 logs/ci.log')
        packet.add('CI', f'CI 저장소: {repo} ({why})\n\n' + fenced('\n'.join(head + body)))

    try:
        while True:
            responses = []
            for suffix in ('check-runs?per_page=100', 'status?per_page=100'):
                rc, output, _ = run(['gh', 'api', f'repos/{repo}/commits/{packet.target}/{suffix}'])
                packet.log(f'ci-response-{len(responses)}.log', output, limit=1000000)
                if rc:
                    packet.incomplete.append('CI: gh 조회 실패')
                    add_ci_section()
                    return
                responses.append(json.loads(output))
            checks, status = responses
            rows = checks.get('check_runs', [])
            statuses = status.get('statuses', [])
            evidence.append(json.dumps({'sha': status.get('sha'),
                'check_runs': [{k: row.get(k) for k in ('name', 'head_sha', 'status', 'conclusion', 'details_url')} for row in rows],
                'statuses': statuses}, ensure_ascii=False, indent=2))
            if any(r.get('head_sha') != packet.target for r in rows) or status.get('sha') != packet.target:
                packet.incomplete.append('CI: head_sha가 대상 커밋과 다름')
                break
            if checks.get('total_count', 0) > len(rows) or status.get('total_count', 0) > len(statuses):
                packet.incomplete.append('CI: 응답 페이지에 전체 검사가 없음')
                break
            failed = [r for r in rows if r.get('conclusion') in ('failure', 'cancelled', 'timed_out', 'action_required')]
            failed_status = [r for r in statuses if r.get('state') in ('error', 'failure')]
            done = all(r.get('status') == 'completed' for r in rows) and all(r.get('state') != 'pending' for r in statuses)
            if (rows or statuses) and done:
                for row in failed + failed_status:
                    packet.fail.append('CI 실패: ' + row.get('name', row.get('context', '?')))
                    match = re.search(r'/actions/runs/(\d+)', row.get('details_url', row.get('target_url', '')) or '')
                    if match:
                        rc, logs, _ = run(['gh', 'run', 'view', match[1], '-R', repo, '--log-failed'])
                        packet.log(f'ci-failed-{match[1]}.log', logs)
                        packet.add('CI 실패 로그 ' + match[1], fenced('\n'.join(logs.splitlines()[-80:])))
                        if rc:
                            packet.incomplete.append('CI 실패 로그 조회 실패')
                if not failed and not failed_status and any(r.get('conclusion') not in ('success', 'neutral', 'skipped') for r in rows):
                    packet.incomplete.append('CI: 결론 불명')
                break
            elapsed = time.monotonic() - start
            if not rows and not statuses and elapsed >= 300:
                packet.incomplete.append('CI: 5분 동안 검사 없음')
                break
            if elapsed >= config['timeout_min'] * 60:
                packet.incomplete.append('CI: 기다림 한도 초과')
                break
            time.sleep(min(30, config['timeout_min'] * 60 - elapsed))
    except FileNotFoundError:
        # gh 실행 파일이 없으면 CI만 확인 미완료로 두고 나머지 꾸러미는 그대로 만든다.
        packet.incomplete.append('CI: gh 실행 파일 없음')
    add_ci_section()


def declared(line):
    patterns = [r'^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|interface|type|enum|const|let|var)\s+(\w+)',
                r'^\s*(?:async\s+)?def\s+(\w+)', r'^\s*func\s+(?:\([^)]*\)\s*)?(\w+)']
    names = []
    for pattern in patterns:
        m = re.match(pattern, line)
        if m:
            # Plain JS variable declarations are only in scope when exported.
            if re.match(r'^\s*(const|let|var)\s', line):
                continue
            names.append(m[1])
    m = re.match(r'^\s*export\s*\{([^}]+)\}', line)
    if m:
        names.extend(re.findall(r'\b\w+\b', m[1].replace(' as ', ' ')))
    return {n for n in names if len(n) >= 3}


def is_test(path):
    return bool(re.search(r'(^|/)(test|tests|__tests__)/|(^|/)test_|\.test\.|\.spec\.|_test\.', path))


def machine_search(packet, root, base, files):
    names = set()
    changed_lines = set()
    # Zero-context coordinates identify actual changed lines, not function context.
    # Only names whose old declaration changed or disappeared can have stale callers.
    for status, path in files:
        diff = git(root, 'diff', '--no-renames', '--unified=0', base, 'HEAD', '--', path)
        if is_test(path) and (weakening := test_weakening(diff)):
            packet.mark('5', f'{path} {weakening}')
        old = new = 0
        for line in diff.splitlines():
            hunk = re.match(r'@@ -(\d+)(?:,\d+)? \+(\d+)', line)
            if hunk:
                old, new = map(int, hunk.groups())
            elif line.startswith(('+++', '---')):
                continue
            elif line.startswith('+'):
                # A name declared only on added lines is new, so other hits are homonyms.
                changed_lines.add((path, new))
                new += 1
            elif line.startswith('-'):
                names.update(declared(line[1:]))
                old += 1
            elif line.startswith(' '):
                old += 1
                new += 1
    output = []
    if len(names) > 30:
        packet.truncated.append('기계 검색 이름: 30개 상한')
    for name in sorted(names)[:30]:
        rc, matches, _ = run(['git', 'grep', '-n', '-w', '-e', name, 'HEAD'], root)
        if rc not in (0, 1):
            packet.incomplete.append(f'기계 검색 실패: {name}')
        outside = []
        for line in matches.splitlines():
            m = re.match(r'HEAD:(.*?):(\d+):', line)
            if m and (m[1], int(m[2])) not in changed_lines:
                outside.append(line)
        if outside:
            packet.mark('2', name + ': ' + '; '.join(line.split(':', 3)[0] + ':' + line.split(':', 3)[1] + ':' + line.split(':', 3)[2] for line in outside[:50]))
        if len(outside) > 50:
            packet.truncated.append(f'사용처 {name}: 50줄 상한')
        output.append(f'### 이름 {name}\n\n' + fenced('\n'.join(outside[:50]) or '없음'))
    sibling_index = 0
    for status, path in files:
        if status != 'A' or is_test(path):
            continue
        packet.mark('1', path)
        folder = str(Path(path).parent)
        siblings = git(root, 'ls-tree', '-r', '--name-only', base, '--', folder).splitlines()
        siblings = [p for p in siblings if str(Path(p).parent) == folder][:10]
        output.append(f'### 새 파일 {path}')
        for sibling in siblings:
            rc, matches, _ = run(['git', 'grep', '-n', '-F', '-e', Path(sibling).stem, 'HEAD'], root)
            sibling_index += 1
            output.append(f'이웃 {sibling}\n\n' + fenced(packet.log(f'sibling-{sibling_index}.log', matches, limit=60)))
            registered = sorted(set(m[1] for m in re.finditer(r'^HEAD:(.*?):\d+:', matches, re.M)))
            for file in registered:
                content = git(root, 'show', f'HEAD:{file}')
                output.append(f'{file}: 새 파일 이름 {Path(path).stem} {"있음" if Path(path).stem in content else "없음"}\n')
    packet.add('기계 검색', '\n'.join(output) or '해당 없음')


def review(packet, s, root):
    packet.target = git(root, 'rev-parse', 'HEAD')
    packet.branch = git(root, 'branch', '--show-current')
    dirty = git(root, 'status', '--porcelain')
    residue = [l for l in dirty.splitlines() if not l.startswith('?? .local/')]
    if residue:
        packet.fail.append('커밋 안 된 잔여물: ' + '\n'.join(residue))
    pushed_to = push_remote(root, packet.branch)
    remote_rc = 0 if pushed_to else 1
    # 기준 가지는 origin에서 가져온다. origin이 없으면 푸시 원격을 쓴다.
    base_remote = 'origin' if git_config(root, 'remote.origin.url') else pushed_to
    if remote_rc == 0:
        # 원격 이름을 넘기면 git이 읽기 주소를 쓰므로, 푸시 주소를 따로 풀어 묻는다.
        remote = git(root, 'ls-remote', remote_url(root, pushed_to, push=True), f'refs/heads/{packet.branch}')
        pattern = r'([0-9a-f]{40})\t' + re.escape(f'refs/heads/{packet.branch}')
        match = next((m for line in remote.splitlines() if (m := re.fullmatch(pattern, line))), None)
        if match or not remote:
            packet.pushed = ('예' if match and match.group(1) == packet.target else '아니오') + f' (원격 {pushed_to})'
        else:
            packet.incomplete.append(f'원격 가지 조회 결과를 읽을 수 없음: {remote[:200]}')
        if packet.pushed.startswith('아니오'):
            packet.fail.append(f'푸시 안 됨(원격 {pushed_to}). 다른 원격에 올렸으면 '
                               f'git config branch.{packet.branch}.pushRemote <원격>')
        git(root, 'fetch', base_remote, s['base'])
        base_ref = 'FETCH_HEAD'
    else:
        packet.pushed = '원격 없음'
        base_ref = f"refs/heads/{s['base']}"
    base = git(root, 'merge-base', 'HEAD', base_ref)
    listing = git(root, 'diff', '--no-renames', '--name-status', base, 'HEAD')
    files = [tuple(line.split('\t', 1)) for line in listing.splitlines() if line]
    packet.commands(s['verify'], root)
    if remote_rc != 0 and s['ci']['mode'] == 'github':
        packet.incomplete.append('원격 없음: ci.mode는 none이어야 함')
    elif s['ci']['mode'] == 'github':
        repo, why, problem = ci_repo(root, packet.target, pushed_to)
        if problem:
            # 어느 저장소의 CI를 볼지 정하지 못했으면 아무 저장소의 검사도 읽지 않는다.
            packet.incomplete.append(problem)
            packet.add('CI', f'CI 저장소를 정하지 못해 조회하지 않음: {problem}')
        else:
            ci(packet, root, s['ci'], repo, why)
    else:
        ci(packet, root, s['ci'])
    packet.add('변경 목차', fenced(listing + '\n' + git(root, 'diff', '--stat', base, 'HEAD')))
    for _, path in files:
        diff = git(root, 'diff', '--no-renames', '--function-context', base, 'HEAD', '--', path)
        lines = diff.splitlines()
        number = len(packet.sections)
        packet.log(f'diff-{number}.log', diff, limit=1000000)
        limit, shown = (150, 80) if is_test(path) else (300, 120)
        if len(lines) > limit:
            packet.truncated.append(f'변경분 {path}: 함수 문맥 {len(lines)}줄')
            plain = git(root, 'diff', '--no-renames', '-U3', base, 'HEAD', '--', path)
            packet.log(f'diff-{number}-plain.log', plain, limit=1000000)
            plain_lines = plain.splitlines()
            if len(plain_lines) > limit:
                packet.truncated.append(f'변경분 {path}: {len(plain_lines)}줄')
                plain = '\n'.join(plain_lines[:shown]) + f'\n잘림: 전체 {len(plain_lines)}줄, logs/diff-{number}-plain.log'
            diff = (f'함수 문맥 diff가 {len(lines)}줄이라 일반 문맥으로 싣는다, '
                    f'함수 문맥 전문: logs/diff-{number}.log\n' + plain)
        packet.add(f'변경분 {path}', fenced(diff))
    machine_search(packet, root, base, files)
    outside = [p for _, p in files if not any(in_scope(p, pattern) for pattern in s['scope'])]
    if outside:
        for path in outside:
            packet.mark('4', path)
    for path in s.get('also_read', []):
        content = (Path(root) / path).read_text()
        packet.add(f'함께 볼 파일 {path}', fenced(packet.log(f'also-read-{len(packet.sections)}.log', content, 150)))
    packet.images(s.get('artifacts', []), root)


def checkout_for(spec_path, repo):
    """기준본 위치에서 <워크스페이스>/.projects/<repo>를 정한다. 경로 꼴이 다르면 None."""
    path = Path(spec_path).resolve()
    if len(path.parents) < 5:
        return None
    return path.parents[4] / '.projects' / repo


def merge_and_pull(packet, s, merged, probe):
    """deploy 절도 --checkout도 없을 때 기본 체크아웃에서 머지와 pull을 확인한다."""
    base = s['base']
    keys = ['체크아웃 경로', 'fetch 종료 코드', f'origin/{base} SHA', '가지', 'HEAD SHA',
            f'origin/{base}에 머지 커밋 포함(종료 코드)', 'HEAD에 머지 커밋 포함(종료 코드)']
    facts = dict.fromkeys(keys, '미확인')
    facts['체크아웃 경로'] = '정할 수 없음' if probe is None else str(probe)

    def report():
        packet.add('머지와 기본 체크아웃', '\n'.join(f'- {key}: {facts[key]}' for key in keys))

    if probe is None:
        packet.incomplete.append('배포 확인 수단 없음: 기본 체크아웃 정할 수 없음')
        report()
        return
    if not probe.is_dir():
        packet.incomplete.append(f'배포 확인 수단 없음: 기본 체크아웃 {probe} 없음')
        report()
        return
    rc, output, _ = run(['git', 'fetch', '--quiet', 'origin'], str(probe))
    facts['fetch 종료 코드'] = rc
    if rc:
        packet.incomplete.append(f'기본 체크아웃 fetch 실패(종료 코드 {rc}): {output.strip()[:200]}')
        report()
        return
    origin_rc, origin_sha, _ = run(['git', 'rev-parse', f'origin/{base}'], str(probe))
    facts[f'origin/{base} SHA'] = origin_sha.strip() if origin_rc == 0 else '없음'
    remote_rc, _, _ = run(['git', 'merge-base', '--is-ancestor', merged, f'origin/{base}'], str(probe))
    facts[f'origin/{base}에 머지 커밋 포함(종료 코드)'] = remote_rc
    if remote_rc:
        packet.fail.append(f'원격 {base}에 머지 커밋 없음')
    branch = git(probe, 'branch', '--show-current')
    packet.branch = branch
    facts['가지'] = branch
    if branch != base:
        packet.fail.append(f'기본 체크아웃 가지가 {base}가 아님: {branch}')
    head = git(probe, 'rev-parse', 'HEAD')
    facts['HEAD SHA'] = head
    head_rc, _, _ = run(['git', 'merge-base', '--is-ancestor', merged, 'HEAD'], str(probe))
    facts['HEAD에 머지 커밋 포함(종료 코드)'] = head_rc
    if head_rc:
        hint = ''
        if remote_rc == 0 and branch == base:
            hint = f'. 고치기: git -C {probe} pull --ff-only 뒤 다시 봉인'
        packet.fail.append(f'기본 체크아웃이 머지 커밋을 포함하지 않음(pull 필요): HEAD {head}{hint}')
    report()


def deploy(packet, s, merged, checkout):
    packet.target = merged
    root = checkout or str(packet.directory)
    if checkout and git(root, 'rev-parse', 'HEAD') != merged:
        rc, _, _ = run(['git', 'merge-base', '--is-ancestor', merged, 'HEAD'], root)
        if rc:
            packet.incomplete.append('체크아웃 대상이 다름')
    d = s.get('deploy', {})
    if not d and not checkout:
        merge_and_pull(packet, s, merged, checkout_for(packet.path, s['repo']))
    packet.commands(d.get('post_check', []), root, 'post-check')
    packet.images(d.get('artifacts', []), root)


def _child_command(mode, args):
    """분리할 자식 명령. 자식에는 절대 경로 인자를 넘긴다."""
    command = [sys.executable, str(Path(__file__).resolve()), mode,
               '--spec', str(Path(args.spec).resolve()),
               '--spec-sha256', args.spec_sha256]
    if mode == 'review':
        command += ['--worktree', str(Path(args.worktree).resolve()),
                    '--max-page-chars', str(args.max_page_chars)]
    else:
        command += ['--merged-commit', args.merged_commit]
        if args.checkout:
            command += ['--checkout', str(Path(args.checkout).resolve())]
    command.append('--detached-child')
    return command


def _detach(mode, args):
    """실제 봉인을 새 세션의 자식에게 맡기고 --wait-sec까지 기다린다."""
    return detach_run(str(Path(__file__).resolve()), mode, args.spec,
                      _child_command(mode, args), args.wait_sec)


def _child(mode, args):
    """분리한 자식. 실제 봉인을 돌리고 run-<mode>.json에 종료 코드를 남긴다."""
    code = 2
    try:
        code = _seal(mode, args)
    except Exception:
        traceback.print_exc()
        code = 2
    finally:
        record_child_exit(args.spec, mode, code)
    return code


def _seal(mode, args):
    packet = None
    try:
        s, digest = load_spec(args.spec)
        errors = validate(s)
        if errors:
            print('틀린 키: ' + ', '.join(errors))
            return 1
        if not re.fullmatch('[0-9a-fA-F]{64}', args.spec_sha256):
            raise ValueError('spec-sha256: 64자리 hex 필요')
        if mode == 'review' and args.max_page_chars <= 0:
            raise ValueError('max-page-chars: 양수 필요')
        packet = Packet(args.spec, mode, digest, args.spec_sha256.lower())
        if mode == 'review':
            review(packet, s, str(Path(args.worktree).resolve()))
        else:
            deploy(packet, s, args.merged_commit, args.checkout)
    except (OSError, ValueError, RuntimeError, yaml.YAMLError, KeyError) as exc:
        if packet is None:
            print(f'확인 미완료: {exc}')
            return 2
        packet.incomplete.append(str(exc))
    return packet.write(getattr(args, 'max_page_chars', 20000))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    for mode in ('spec', 'review', 'deploy'):
        p = sub.add_parser(mode)
        p.add_argument('--spec', required=True)
        if mode != 'spec':
            p.add_argument('--spec-sha256', required=True)
            p.add_argument('--wait-sec', type=int, default=540,
                           help='자식이 끝나기를 기다릴 초. 넘기면 3으로 돌아와 wait로 잇는다')
            p.add_argument('--detached-child', action='store_true', help=argparse.SUPPRESS)
        if mode == 'review':
            p.add_argument('--worktree', required=True)
            p.add_argument('--max-page-chars', type=int, default=20000)
        if mode == 'deploy':
            p.add_argument('--merged-commit', required=True)
            p.add_argument('--checkout')
    wait = sub.add_parser('wait')
    wait.add_argument('--spec', required=True)
    wait.add_argument('--mode', choices=('review', 'deploy'), default='review')
    wait.add_argument('--wait-sec', type=int, default=540)
    args = parser.parse_args(argv)
    if args.command == 'spec':
        try:
            s, digest = load_spec(args.spec)
            errors = validate(s)
            if errors:
                print('틀린 키: ' + ', '.join(errors))
                return 1
            print(f'sha256 {digest}\nunit: {s["unit"]}\nrepo: {s["repo"]}\nbase: {s["base"]}\nverify: {len(s["verify"])}\nci: {s["ci"]["mode"]}')
            return 0
        except (OSError, ValueError, RuntimeError, yaml.YAMLError, KeyError) as exc:
            print(f'확인 미완료: {exc}')
            return 2
    if args.wait_sec < 0:
        print('확인 미완료: wait-sec: 0 이상 필요')
        return 2
    if args.command == 'wait':
        return wait_for_run(str(Path(__file__).resolve()), args.spec, args.mode, args.wait_sec)
    if args.detached_child:
        return _child(args.command, args)
    return _detach(args.command, args)


if __name__ == '__main__':
    sys.exit(main())
